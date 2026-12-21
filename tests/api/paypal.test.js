/**
 * PayPal as a business's payment gateway (D-177): connect with a REST app (token + automatic webhook),
 * checkout through an Orders v2 approval link, capture on the approved webhook (signature checked
 * with PayPal), and no PayPal for naira.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, getApp, db } from '../helpers/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { paypalValue, parsePaypalEvent } from '../../src/adapters/payments/paypal.js';

const ok = (json, status = 200) =>
  new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });

function fakePaypal(state) {
  const calls = [];
  setProviderFetch(async (url, init = {}) => {
    const u = String(url);
    const body =
      init.body && u.includes('/v1/oauth2/token') ? init.body : JSON.parse(init.body ?? 'null');
    const headers = Object.fromEntries(new Headers(init.headers ?? {}));
    calls.push({ url: u, method: init.method ?? 'GET', body, headers });
    if (u.endsWith('/v1/oauth2/token')) return ok({ access_token: 'A21-test', expires_in: 32000 });
    if (u.endsWith('/v1/notifications/webhooks')) return ok({ id: 'WH-1' }, 201);
    if (u.includes('/v1/notifications/webhooks/WH-1')) return new Response(null, { status: 204 });
    if (u.endsWith('/v1/notifications/verify-webhook-signature'))
      return ok({ verification_status: state.signature });
    if (u.endsWith('/v2/checkout/orders') && init.method === 'POST') {
      state.reference = body.purchase_units[0].custom_id;
      return ok(
        {
          id: 'ORDER-1',
          status: 'PAYER_ACTION_REQUIRED',
          links: [
            { rel: 'self', href: 'https://api-m.sandbox.paypal.com/v2/checkout/orders/ORDER-1' },
            {
              rel: 'payer-action',
              href: 'https://www.sandbox.paypal.com/checkoutnow?token=ORDER-1',
            },
          ],
        },
        200,
      );
    }
    const unit = (extra = {}) => ({
      reference_id: state.reference,
      custom_id: state.reference,
      amount: { currency_code: 'USD', value: '12.00' },
      ...extra,
    });
    if (u.endsWith('/v2/checkout/orders/ORDER-1/capture')) {
      state.captured = true;
      return ok({
        id: 'ORDER-1',
        status: 'COMPLETED',
        purchase_units: [
          unit({
            payments: {
              captures: [
                {
                  id: 'CAP-1',
                  status: 'COMPLETED',
                  amount: { currency_code: 'USD', value: '12.00' },
                },
              ],
            },
          }),
        ],
      });
    }
    if (u.endsWith('/v2/checkout/orders/ORDER-1'))
      return ok({
        id: 'ORDER-1',
        status: state.captured ? 'COMPLETED' : 'APPROVED',
        purchase_units: [unit()],
      });
    return ok({ message: 'unexpected call' }, 500);
  });
  return calls;
}

describe('PayPal (D-177)', () => {
  let owner;
  let a;
  let pub;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
  const S = (p) => `/s/${owner.ws.slug}${p}`;
  const state = { signature: 'SUCCESS' };

  beforeAll(async () => {
    owner = await makeUser({ name: 'Grace Exports', plan: 'growth' });
    await db('workspaces').where({ id: owner.ws.id }).update({ currency: 'USD' });
    a = await loginAs(owner);
    pub = request(await getApp());
  });
  afterEach(() => setProviderFetch(null));
  afterAll(() => setProviderFetch(null));

  it('formats amounts and reads webhook events', () => {
    expect(paypalValue(1200, 'USD')).toBe('12.00');
    expect(paypalValue(150050, 'JPY')).toBe('1501');
    expect(
      parsePaypalEvent({
        id: 'WH-EV-1',
        event_type: 'PAYMENT.CAPTURE.COMPLETED',
        resource: {
          id: 'CAP-1',
          custom_id: 'ORD-X',
          amount: { currency_code: 'USD', value: '12.00' },
          supplementary_data: { related_ids: { order_id: 'ORDER-1' } },
        },
      }),
    ).toEqual([
      {
        eventId: 'WH-EV-1',
        reference: 'ORD-X',
        status: 'succeeded',
        amount: 1200,
        currency: 'USD',
        providerRef: 'ORDER-1',
      },
    ]);
    expect(parsePaypalEvent({ event_type: 'PAYMENT.CAPTURE.REFUNDED', resource: {} })).toEqual([]);
  });

  it('connects, takes a dollar order through PayPal and captures it on the approved webhook', async () => {
    const calls = fakePaypal(state);
    const bad = await a
      .put(W('/payments/accounts/paypal'))
      .send({ clientId: 'x', clientSecret: 'y' });
    expect(bad.status).toBe(422);
    const res = await a.put(W('/payments/accounts/paypal')).send({
      clientId: 'AXy-test-client-id-1234567890',
      clientSecret: 'EL-test-client-secret-1234567890',
      mode: 'sandbox',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const acct = res.body.account;
    expect(acct).toMatchObject({
      provider: 'paypal',
      testMode: true,
      webhook: { automatic: true },
    });
    const tokenCall = calls.find((c) => c.url.endsWith('/v1/oauth2/token'));
    expect(tokenCall.url).toBe('https://api-m.sandbox.paypal.com/v1/oauth2/token');
    expect(tokenCall.body).toBe('grant_type=client_credentials');
    expect(tokenCall.headers.authorization).toMatch(/^Basic /);
    const hook = calls.find((c) => c.url.endsWith('/v1/notifications/webhooks'));
    expect(hook.body.url).toBe(`http://localhost:3000/webhooks/payments/paypal/${acct.id}`);
    expect(hook.body.event_types.map((e) => e.name)).toContain('CHECKOUT.ORDER.APPROVED');

    // A $12 order: the customer is sent to PayPal's approval page.
    const item = (await a.post(W('/products')).send({ name: 'Shea butter jar', price: 1200 })).body
      .product;
    const cart = (await pub.post(S('/api/cart'))).body.token;
    await pub.post(S(`/api/cart/${cart}/items`)).send({ productId: item.id, qty: 1 });
    const out = await pub.post(S(`/api/cart/${cart}/checkout`)).send({
      name: 'Jane',
      phone: '+447700900123',
      email: 'jane@mail.example',
      fulfilment: 'pickup',
    });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body.redirect).toBe('https://www.sandbox.paypal.com/checkoutnow?token=ORDER-1');
    const create = calls.find((c) => c.url.endsWith('/v2/checkout/orders') && c.method === 'POST');
    expect(create.body).toMatchObject({
      intent: 'CAPTURE',
      purchase_units: [{ amount: { currency_code: 'USD', value: '12.00' } }],
      payment_source: { paypal: { experience_context: { user_action: 'PAY_NOW' } } },
    });
    expect(create.body.payment_source.paypal.experience_context.return_url).toMatch(/^http/);
    const payment = await db('payments').orderBy('id', 'desc').first();
    expect(payment).toMatchObject({ provider: 'paypal', provider_ref: 'ORDER-1', currency: 'USD' });
    expect(create.body.purchase_units[0].custom_id).toBe(payment.reference);

    // The buyer approves on PayPal; PayPal tells us. A forged call is refused.
    const event = JSON.stringify({
      id: 'WH-EV-APPROVED',
      event_type: 'CHECKOUT.ORDER.APPROVED',
      resource: {
        id: 'ORDER-1',
        status: 'APPROVED',
        purchase_units: [{ custom_id: payment.reference }],
      },
    });
    const headers = {
      'content-type': 'application/json',
      'paypal-auth-algo': 'SHA256withRSA',
      'paypal-cert-url': 'https://api.sandbox.paypal.com/v1/notifications/certs/CERT-1',
      'paypal-transmission-id': 'tx-1',
      'paypal-transmission-sig': 'sig==',
      'paypal-transmission-time': new Date().toISOString(),
    };
    const url = `/webhooks/payments/paypal/${acct.id}`;
    state.signature = 'FAILURE';
    expect((await pub.post(url).set(headers).send(event)).status).toBe(401);
    state.signature = 'SUCCESS';
    expect((await pub.post(url).set(headers).send(event)).status).toBe(200);
    const check = calls.findLast((c) => c.url.endsWith('/verify-webhook-signature'));
    expect(check.body).toMatchObject({ webhook_id: 'WH-1', transmission_id: 'tx-1' });

    // Approved → we captured the money, then the order is paid.
    const capture = calls.find((c) => c.url.endsWith('/ORDER-1/capture'));
    expect(capture.headers['paypal-request-id']).toBe(`capture-${payment.reference}`);
    expect((await db('payments').where({ id: payment.id }).first()).status).toBe('succeeded');
    expect((await db('orders').where({ id: payment.order_id }).first()).payment_status).toBe(
      'paid',
    );
  });

  it('won’t send naira to PayPal, and removes its webhook on disconnect', async () => {
    const calls = fakePaypal(state);
    await db('workspaces').where({ id: owner.ws.id }).update({ currency: 'NGN' });
    const item = (await a.post(W('/products')).send({ name: 'Ankara tote', price: 900000 })).body
      .product;
    const cart = (await pub.post(S('/api/cart'))).body.token;
    await pub.post(S(`/api/cart/${cart}/items`)).send({ productId: item.id, qty: 1 });
    const out = await pub
      .post(S(`/api/cart/${cart}/checkout`))
      .send({ name: 'Tolu', phone: '08031234567', fulfilment: 'pickup' });
    expect(JSON.stringify(out.body)).toMatch(/doesn’t accept NGN/);
    expect(calls.some((c) => c.url.endsWith('/v2/checkout/orders'))).toBe(false);

    expect((await a.delete(W('/payments/accounts/paypal'))).status).toBe(204);
    expect(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/webhooks/WH-1'))).toBe(true);
    await db('workspaces').where({ id: owner.ws.id }).update({ currency: 'USD' });
  });
});
