import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  verifyPaystackSignature,
  parsePaystackEvent,
} from '../../src/adapters/payments/paystack.js';
import {
  verifyFlutterwaveSignature,
  parseFlutterwaveEvent,
} from '../../src/adapters/payments/flutterwave.js';
import {
  verifyStripeSignature,
  stripeSignature,
  parseStripeEvent,
} from '../../src/adapters/payments/stripe.js';
import {
  parseCatalogCsv,
  productsFromJsonLd,
  mapColumns,
} from '../../src/modules/commerce/import.js';
import { bookingIcs } from '../../src/modules/bookings/ics.js';
import { zonedToUtc, zonedParts, addDays } from '../../src/modules/bookings/time.js';
import { formatMoney, parseMoney } from '../../src/lib/money.js';

describe('payment webhooks', () => {
  it('Paystack: hex HMAC-SHA512 of the raw body with the secret key', () => {
    const raw = Buffer.from(
      JSON.stringify({
        event: 'charge.success',
        data: { id: 9, reference: 'ORD-1', amount: 500000, currency: 'NGN' },
      }),
    );
    const sig = crypto.createHmac('sha512', 'sk_test_abc').update(raw).digest('hex');
    expect(verifyPaystackSignature(raw, sig, 'sk_test_abc')).toBe(true);
    expect(verifyPaystackSignature(raw, sig, 'sk_test_other')).toBe(false);
    expect(verifyPaystackSignature(Buffer.from('{}'), sig, 'sk_test_abc')).toBe(false);
    expect(parsePaystackEvent(JSON.parse(raw))).toEqual([
      {
        eventId: 'charge.success:9',
        reference: 'ORD-1',
        status: 'succeeded',
        amount: 500000,
        currency: 'NGN',
        providerRef: '9',
      },
    ]);
    expect(parsePaystackEvent({ event: 'transfer.success', data: { reference: 'x' } })).toEqual([]);
  });

  it('Flutterwave: verif-hash equals the secret hash, or an HMAC in flutterwave-signature', () => {
    const raw = Buffer.from('{"event":"charge.completed"}');
    expect(verifyFlutterwaveSignature(raw, { 'verif-hash': 'my-hash' }, 'my-hash')).toBe(true);
    expect(verifyFlutterwaveSignature(raw, { 'verif-hash': 'nope' }, 'my-hash')).toBe(false);
    const b64 = crypto.createHmac('sha256', 'my-hash').update(raw).digest('base64');
    expect(verifyFlutterwaveSignature(raw, { 'flutterwave-signature': b64 }, 'my-hash')).toBe(true);
    expect(verifyFlutterwaveSignature(raw, {}, 'my-hash')).toBe(false);
    const ev = parseFlutterwaveEvent({
      event: 'charge.completed',
      data: { id: 77, tx_ref: 'ORD-2', amount: 2500.5, currency: 'NGN', status: 'successful' },
    });
    expect(ev[0]).toMatchObject({
      reference: 'ORD-2',
      status: 'succeeded',
      amount: 250050,
      providerRef: '77',
    });
  });

  it('Stripe: t + v1 HMAC-SHA256 within five minutes; checkout session events', () => {
    const raw = '{"id":"evt_1"}';
    const t = Math.floor(Date.now() / 1000);
    const header = `t=${t},v1=${stripeSignature('whsec_x', raw, t)}`;
    expect(verifyStripeSignature(raw, header, 'whsec_x')).toBe(true);
    expect(verifyStripeSignature(raw, header, 'whsec_y')).toBe(false);
    expect(verifyStripeSignature(raw, header, 'whsec_x', Date.now() + 10 * 60_000)).toBe(false); // replayed later
    expect(
      verifyStripeSignature(
        raw,
        `t=${t},v1=deadbeef,v1=${stripeSignature('whsec_x', raw, t)}`,
        'whsec_x',
      ),
    ).toBe(true); // rotated secrets
    const paid = parseStripeEvent({
      id: 'evt_2',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_1',
          client_reference_id: 'DEP-1',
          payment_status: 'paid',
          amount_total: 5000,
          currency: 'usd',
        },
      },
    });
    expect(paid[0]).toMatchObject({
      eventId: 'evt_2',
      reference: 'DEP-1',
      status: 'succeeded',
      amount: 5000,
      currency: 'USD',
      providerRef: 'cs_1',
    });
    expect(
      parseStripeEvent({
        id: 'e',
        type: 'checkout.session.completed',
        data: { object: { client_reference_id: 'X', payment_status: 'unpaid' } },
      }),
    ).toEqual([]);
    expect(
      parseStripeEvent({
        id: 'e',
        type: 'checkout.session.expired',
        data: { object: { client_reference_id: 'X' } },
      })[0].status,
    ).toBe('expired');
  });
});

describe('catalogue import', () => {
  it('maps common CSV headers and reports bad rows', () => {
    expect(mapColumns(['Title', 'Selling Price', 'Body (HTML)', 'Variant SKU'])).toEqual({
      name: 'Title',
      price: 'Selling Price',
      description: 'Body (HTML)',
      sku: 'Variant SKU',
    });
    const { items, errors } = parseCatalogCsv(
      '﻿Name,Price,Category,Stock,Image\nJollof Rice,"₦2,500",Mains,12,https://img.example/j.jpg\n,100,,,\nZobo,abc,,,\nChapman,1500,Drinks,,',
    );
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      name: 'Jollof Rice',
      price: 250000,
      category: 'Mains',
      trackStock: true,
      stock: 12,
      images: [{ url: 'https://img.example/j.jpg' }],
    });
    expect(items[1]).toMatchObject({ name: 'Chapman', trackStock: false });
    expect(errors).toEqual([
      { row: 3, error: 'Missing name' },
      { row: 4, error: 'Price isn’t a number' },
    ]);
    expect(() => parseCatalogCsv('Item,Qty\nx,1')).toThrow(/Name and a Price/);
  });

  it('reads schema.org Product JSON-LD, including @graph, ItemList and AggregateOffer', () => {
    const html = `<html><head>
      <script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebPage"},{"@type":"Product","name":"Ankara Dress","image":"/img/a.jpg","sku":"AD-1","description":"<p>Bold print</p>","offers":{"@type":"Offer","price":"45000","priceCurrency":"NGN","availability":"https://schema.org/InStock"}}]}</script>
      <script type="application/ld+json">{"@type":"ItemList","itemListElement":[{"@type":"ListItem","item":{"@type":"Product","name":"Gele","offers":{"@type":"AggregateOffer","lowPrice":18000,"priceCurrency":"NGN","availability":"OutOfStock"}}}]}</script>
      <script type="application/ld+json">not json</script></head></html>`;
    const items = productsFromJsonLd(html, 'https://shop.example/collections/all');
    expect(items).toEqual([
      expect.objectContaining({
        name: 'Ankara Dress',
        price: 4500000,
        currency: 'NGN',
        sku: 'AD-1',
        description: 'Bold print',
        images: [{ url: 'https://shop.example/img/a.jpg' }],
        outOfStock: false,
      }),
      expect.objectContaining({ name: 'Gele', price: 1800000, outOfStock: true }),
    ]);
  });
});

describe('bookings helpers', () => {
  it('converts business wall-clock time to UTC across DST', () => {
    expect(zonedToUtc('2026-12-01', '09:00', 'Africa/Lagos').toISOString()).toBe(
      '2026-12-01T08:00:00.000Z',
    );
    expect(zonedToUtc('2026-07-01', '09:00', 'America/New_York').toISOString()).toBe(
      '2026-07-01T13:00:00.000Z',
    );
    expect(zonedToUtc('2026-12-01', '09:00', 'America/New_York').toISOString()).toBe(
      '2026-12-01T14:00:00.000Z',
    );
    expect(zonedParts(new Date('2026-03-08T07:30:00Z'), 'America/New_York')).toMatchObject({
      date: '2026-03-08',
      time: '03:30',
      weekday: 'sun',
    });
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('builds an escaped, folded ICS invite', () => {
    const ics = bookingIcs({
      booking: {
        public_id: '01ABC',
        starts_at: new Date('2026-12-02T09:00:00Z'),
        ends_at: new Date('2026-12-02T10:00:00Z'),
        status: 'confirmed',
        reschedules: 1,
      },
      service: { name: 'Cleaning, check-up; X-rays', location: '12 Main St, Tampa' },
      business: 'Harbor Family Dental',
      staffName: 'Dr. Chen',
      manageUrl: `https://app.example/b/${'x'.repeat(80)}`,
      host: 'app.example',
    });
    expect(ics).toContain('UID:01ABC@app.example');
    expect(ics).toContain('DTSTART:20261202T090000Z');
    expect(ics).toContain('SUMMARY:Cleaning\\, check-up\\; X-rays · Harbor Family Dental');
    expect(ics).toContain('SEQUENCE:1');
    expect(ics.split('\r\n').every((l) => Buffer.byteLength(l) <= 75)).toBe(true);
  });

  it('formats and parses money in minor units', () => {
    expect(formatMoney(250000, 'NGN')).toBe('₦2,500');
    expect(formatMoney(1999, 'USD')).toBe('$19.99');
    expect(parseMoney('₦2,500')).toBe(250000);
    expect(parseMoney('1,250.50')).toBe(125050);
    expect(parseMoney('abc')).toBeNull();
  });
});
