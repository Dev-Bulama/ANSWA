/**
 * Restaurants and food vendors (D-221): kitchen hours, ready times, table QR orders, the kitchen screen,
 * the AI's restaurant rules and live kitchen facts, and the table-reservation template.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, getApp, db } from '../helpers/index.js';
import { buildSystemPrompt } from '../../src/modules/ai/guardrails.js';
import {
  cleanTable,
  kitchenContext,
  kitchenStatus,
  readyText,
} from '../../src/modules/commerce/kitchen.js';

const ALL_DAY = Object.fromEntries(
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [['00:00', '23:59']]]),
);

describe('restaurants and food vendors', () => {
  let owner;
  let a;
  let pub;
  let W;
  let S;
  let jollof;
  beforeAll(async () => {
    owner = await makeUser({ name: 'Mama Put Kitchen', plan: 'growth' });
    await db('workspaces').where({ id: owner.ws.id }).update({ industry: 'restaurant' });
    a = await loginAs(owner);
    pub = request(await getApp());
    W = (p) => `/api/w/${owner.ws.public_id}${p}`;
    S = (p) => `/s/${owner.ws.slug}${p}`;
    const r = await a.post(W('/products')).send({ name: 'Jollof rice and chicken', price: 350000 });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    jollof = r.body.product;
    const s = await a.put(W('/commerce/settings')).send({
      pickup: { enabled: true, address: '5 Allen Avenue' },
      payOnDelivery: true,
    });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
  });

  async function cart() {
    const token = (await pub.post(S('/api/cart'))).body.token;
    await pub.post(S(`/api/cart/${token}/items`)).send({ productId: jollof.id, qty: 2 });
    return token;
  }
  const ws = async () => db('workspaces').where({ id: owner.ws.id }).first();

  it('works out when the kitchen opens, in the business’s timezone', async () => {
    const w = {
      ...(await ws()),
      timezone: 'Africa/Lagos',
      settings: {
        commerce: {
          kitchen: {
            hoursOn: true,
            hours: { mon: [['09:00', '17:00']], wed: [['10:30', '22:00']] },
          },
        },
      },
    };
    // Monday 2027-01-04 07:00 UTC = 08:00 in Lagos.
    expect(kitchenStatus(w, new Date('2027-01-04T07:00:00Z'))).toMatchObject({
      open: false,
      opens: 'today at 9am',
    });
    expect(kitchenStatus(w, new Date('2027-01-04T10:00:00Z'))).toMatchObject({
      open: true,
      until: '5pm',
    });
    expect(kitchenStatus(w, new Date('2027-01-04T17:00:00Z'))).toMatchObject({
      open: false,
      opens: 'Wednesday at 10:30am',
    });
    expect(kitchenStatus({ ...w, settings: {} }).open).toBe(true); // hours off = always open
    expect(cleanTable(' A3<script>')).toBe('A3script');
    expect(cleanTable('')).toBeNull();
  });

  it('refuses shop orders while the kitchen is closed and says when it opens', async () => {
    const s = await a.put(W('/commerce/settings')).send({
      kitchen: { hoursOn: true, hours: {}, closedMessage: '' },
    });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    const page = await pub.get(S(''));
    expect(page.text).toContain('we aren’t taking orders right now');
    const token = await cart();
    const out = await pub
      .post(S(`/api/cart/${token}/checkout`))
      .send({ name: 'Ada Obi', phone: '08031112222', fulfilment: 'pickup' });
    expect(out.status).toBe(422);
    expect(out.body.error.code).toBe('KITCHEN_CLOSED');
    // The team can still take an order by hand.
    const ctx = kitchenContext({ workspace: await ws() });
    expect(ctx.join(' ')).toMatch(/kitchen is CLOSED/);
    await a.put(W('/commerce/settings')).send({ kitchen: { hours: ALL_DAY } });
    expect(kitchenContext({ workspace: await ws() }).join(' ')).toMatch(/kitchen is open/);
  });

  it('takes a dine-in order from a table QR code and tells the guest when food is coming', async () => {
    await a.put(W('/commerce/settings')).send({
      kitchen: { prepMinutes: 25, deliveryMinutes: 20, dineIn: { enabled: true, tables: 3 } },
    });
    const k = await a.get(W('/commerce/kitchen'));
    expect(k.status).toBe(200);
    expect(k.body.tables).toHaveLength(3);
    expect(k.body.tables[1]).toMatchObject({ table: '2' });
    expect(k.body.tables[1].url).toContain(`/s/${owner.ws.slug}?table=2`);
    expect(k.body.tables[1].qr).toMatch(/^data:image\/png;base64,/);
    expect(readyText(await ws(), 'delivery')).toBe('Delivery in about 45 minutes.');

    const shop = await pub.get(S('?table=2'));
    expect(shop.text).toContain('ordering for <b>table 2</b>');
    const token = await cart();
    const page = await pub.get(S(`/checkout/${token}?table=2`));
    expect(page.text).toContain('At my table (table 2)');

    const missing = await pub
      .post(S(`/api/cart/${token}/checkout`))
      .send({ name: 'Ada Obi', phone: '08031112222', fulfilment: 'table' });
    expect(missing.body.error.details.fields.table).toBeTruthy();
    const out = await pub.post(S(`/api/cart/${token}/checkout`)).send({
      name: 'Ada Obi',
      phone: '08031112222',
      fulfilment: 'table',
      table: '2',
      payOnDelivery: true,
    });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    const order = await db('orders')
      .where({ workspace_id: owner.ws.id })
      .orderBy('id', 'desc')
      .first();
    expect(order).toMatchObject({
      fulfilment: 'table',
      table_label: '2',
      delivery_fee: 0,
      status: 'processing',
      payment_status: 'pay_on_delivery',
    });

    // Kitchen screen: the ticket with the table, the items, and "collect" for pay at the table.
    const screen = await a.get(W('/commerce/kitchen/orders'));
    expect(screen.status).toBe(200);
    const ticket = screen.body.orders.find((o) => o.id === order.public_id);
    expect(ticket).toMatchObject({
      table: '2',
      fulfilment: 'table',
      payOnDelivery: true,
      items: [{ name: 'Jollof rice and chicken', qty: 2 }],
    });
    const ready = await a
      .post(W(`/orders/${order.public_id}/status`))
      .send({ status: 'ready', notifyCustomer: false });
    expect(ready.status, JSON.stringify(ready.body)).toBe(200);
    expect(ready.body.order).toMatchObject({ fulfilment: 'table', table: '2' });
    const track = await pub.get(`/o/${order.token}`);
    expect(track.text).toContain('Table 2');
  });

  it('ignores the table when dine-in is off', async () => {
    await a.put(W('/commerce/settings')).send({ kitchen: { dineIn: { enabled: false } } });
    const shop = await pub.get(S('?table=2'));
    expect(shop.text).not.toContain('ordering for <b>table');
    const token = await cart();
    const out = await pub
      .post(S(`/api/cart/${token}/checkout`))
      .send({ name: 'Ada Obi', phone: '08031112222', fulfilment: 'table', table: '2' });
    expect(out.body.error.code).toBe('NO_DINE_IN');
  });

  it('gives the assistant restaurant rules and suggests table reservations', async () => {
    const bot = { name: 'Ada', persona: null, guardrails: null };
    const prompt = buildSystemPrompt({
      promptBase: '',
      workspace: await ws(),
      bot,
      items: [],
      canary: 'x',
    });
    expect(prompt).toMatch(/restaurant or food business/);
    expect(prompt).toMatch(/never promise a dish is safe for an allergy/);
    const sug = await a.post(W('/services/suggest')).send({});
    expect(sug.status, JSON.stringify(sug.body)).toBe(200);
    expect(JSON.stringify(sug.body)).toContain('Table for 2');
  });
});
