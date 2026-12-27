/** D-208: orders box on the business's own website (script + access code, read-only). */
import { beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, agent, db, resetState } from '../helpers/index.js';
import { newPublicId } from '../../src/lib/ids.js';

let owner;
let a;
const W = (x) => `/api/w/${owner.ws.public_id}${x}`;

async function seedOrder(ws, { number, name, phone, utility = true, paid = true }) {
  const [contactId] = await db('contacts').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    name,
    phone_e164: phone,
  });
  const [orderId] = await db('orders').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    number,
    token: `obtest-${number}-${ws.id}`,
    contact_id: contactId,
    channel: 'whatsapp',
    status: paid ? 'paid' : 'pending_payment',
    payment_status: paid ? 'paid' : 'unpaid',
    fulfilment: 'none',
    customer_name: name,
    customer_phone: phone,
    subtotal: 500000,
    total: 500000,
    currency: 'NGN',
    paid_at: paid ? new Date() : null,
  });
  await db('order_items').insert({
    workspace_id: ws.id,
    order_id: orderId,
    name: utility ? 'IKEDC token · Meter number 45123456789' : 'Ankara gown',
    unit_price: 500000,
    qty: 1,
    total: 500000,
    details: utility
      ? JSON.stringify({
          service: 'electricity',
          account: '45123456789',
          accountLabel: 'Meter number',
          amount: 500000,
        })
      : null,
    delivery: utility ? JSON.stringify({ token: '1234-5678-9012', units: '42.1' }) : null,
    fulfil_status: utility ? 'delivered' : null,
  });
}

beforeAll(async () => {
  await resetState();
  owner = await makeUser({ name: 'Box Shop', plan: 'starter' });
  a = await loginAs(owner);
});

describe('orders box', () => {
  it('is locked on the free plan', async () => {
    const free = await makeUser({ name: 'Free Box', plan: 'free' });
    const f = await loginAs(free);
    const base = `/api/w/${free.ws.public_id}/integrations/orders-box`;
    expect((await f.get(base)).body.box.allowed).toBe(false);
    const r = await f.put(base).send({ code: 'secret-123' });
    expect(r.status).toBe(402);
  });

  it('turns on with an access code, unlocks and lists orders and customers', async () => {
    expect((await a.put(W('/integrations/orders-box')).send({ enabled: true })).status).toBe(422);
    const r = await a.put(W('/integrations/orders-box')).send({ code: 'open-sesame' });
    expect(r.status).toBe(200);
    const box = r.body.box;
    expect(box.enabled).toBe(true);
    expect(box.script).toContain(`data-key="${box.key}"`);
    expect(box.script).toContain('/orders-box.js');

    await seedOrder(owner.ws, { number: 901, name: 'Musa Ibrahim', phone: '+2348031110000' });
    await seedOrder(owner.ws, {
      number: 902,
      name: '=cmd Ada',
      phone: '+2347061110000',
      utility: false,
      paid: false,
    });

    const pub = await agent();
    const P = (x) => `/api/orders-box/${box.key}${x}`;
    expect((await pub.get(P('/info'))).body.business).toBe('Box Shop Co');
    expect((await pub.get(P('/orders'))).status).toBe(401);
    expect((await pub.post(P('/unlock')).send({ code: 'wrong-one' })).status).toBe(401);
    const u = await pub.post(P('/unlock')).send({ code: 'open-sesame' });
    expect(u.status).toBe(200);
    const T = { 'x-box-token': u.body.token };

    const orders = await pub.get(P('/orders')).set(T);
    expect(orders.status).toBe(200);
    const musa = orders.body.orders.find((o) => o.number === 901);
    expect(musa.customer.phone).toBe('+2348031110000');
    expect(musa.items[0].utility).toMatchObject({
      account: '45123456789',
      token: '1234-5678-9012',
    });
    expect(musa.items[0].delivery).toBe('Delivered');

    const paid = await pub.get(P('/orders?status=paid')).set(T);
    expect(paid.body.orders.map((o) => o.number)).toEqual([901]);
    const search = await pub.get(P('/orders?q=902')).set(T);
    expect(search.body.orders.map((o) => o.number)).toEqual([902]);

    const customers = await pub.get(P('/customers?buyers=1')).set(T);
    expect(customers.body.customers.map((c) => c.name)).toEqual(['Musa Ibrahim']);
    expect(customers.body.customers[0].orders).toBe(1);
    expect((await pub.get(P('/customers')).set(T)).body.customers.length).toBe(2);

    const sum = await pub.get(P('/summary')).set(T);
    expect(sum.body).toMatchObject({ todayOrders: 1, orders: 2, customers: 2 });

    const csv = await pub.get(P('/orders.csv')).set(T);
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('token 1234-5678-9012');
    expect(csv.text).toContain("'=cmd Ada"); // no Excel formulas

    // Another workspace's box never shows these orders.
    const other = await makeUser({ name: 'Other Box', plan: 'starter' });
    const o = await loginAs(other);
    const ob = (
      await o
        .put(`/api/w/${other.ws.public_id}/integrations/orders-box`)
        .send({ code: 'other-code' })
    ).body.box;
    const ou = await pub.post(`/api/orders-box/${ob.key}/unlock`).send({ code: 'other-code' });
    const theirs = await pub
      .get(`/api/orders-box/${ob.key}/orders`)
      .set({ 'x-box-token': ou.body.token });
    expect(theirs.body.orders).toEqual([]);
    // …and a token from one box doesn't open another.
    expect((await pub.get(`/api/orders-box/${ob.key}/orders`).set(T)).status).toBe(401);
  });

  it('follows the website list, code changes, switch and new key', async () => {
    let box = (await a.get(W('/integrations/orders-box'))).body.box;
    const pub = await agent();
    const P = (x, k = box.key) => `/api/orders-box/${k}${x}`;
    const { token } = (await pub.post(P('/unlock')).send({ code: 'open-sesame' })).body;

    await a.put(W('/integrations/orders-box')).send({ domains: ['https://MyShop.ng/admin'] });
    box = (await a.get(W('/integrations/orders-box'))).body.box;
    expect(box.domains).toEqual(['myshop.ng']);
    expect((await pub.get(P('/info')).set('Origin', 'https://evil.example')).status).toBe(403);
    // The dashboard says where it loaded, and when a website was refused.
    let seen = (await a.get(W('/integrations/orders-box'))).body.box;
    expect(seen).toMatchObject({ seenHost: 'evil.example', seenOk: false });
    const ok = await pub.get(P('/info')).set('Origin', 'https://www.myshop.ng');
    expect(ok.status).toBe(200);
    expect(ok.headers['access-control-allow-origin']).toBe('https://www.myshop.ng');
    seen = (await a.get(W('/integrations/orders-box'))).body.box;
    expect(seen).toMatchObject({ seenHost: 'www.myshop.ng', seenOk: true });

    // A new code signs every browser out.
    await a.put(W('/integrations/orders-box')).send({ code: 'brand-new-code' });
    expect((await pub.get(P('/orders')).set({ 'x-box-token': token })).status).toBe(401);

    // Hosted page works while on.
    const page = await pub.get(`/ob/${box.key}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain(`data-key="${box.key}"`);

    await a.put(W('/integrations/orders-box')).send({ enabled: false });
    expect((await pub.get(P('/info'))).status).toBe(404);
    expect((await pub.get(`/ob/${box.key}`)).status).toBe(404);
    await a.put(W('/integrations/orders-box')).send({ enabled: true });

    const fresh = (await a.post(W('/integrations/orders-box/reset')).send({ newKey: true })).body
      .box;
    expect(fresh.key).not.toBe(box.key);
    expect((await pub.get(P('/info'))).status).toBe(404);
    expect((await pub.get(P('/info', fresh.key))).status).toBe(200);
  });

  it('serves the script', async () => {
    const pub = await agent();
    const r = await pub.get('/orders-box.js');
    expect(r.status).toBe(200);
    expect(r.text).toContain('/api/orders-box/');
  });
});
