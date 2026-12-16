import crypto from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  makeUser,
  loginAs,
  resetState,
  drainJobs,
  getApp,
  parseSse,
  db,
} from '../helpers/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { setFetcher, getFetcher } from '../../src/modules/kb/crawler.js';
import { stripeSignature } from '../../src/adapters/payments/stripe.js';
import { runFollowups } from '../../src/modules/commerce/jobs.js';
import { mockOutbox } from '../../src/adapters/channels/mock.js';

async function runJobs(rounds = 2) {
  for (let i = 0; i < rounds; i++) {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  }
}
function fakeProviders(handlers) {
  const calls = [];
  setProviderFetch(async (url, init = {}) => {
    const u = String(url);
    let body = init.body ?? null;
    try {
      body = body ? JSON.parse(body) : null;
    } catch {
      body = Object.fromEntries(new URLSearchParams(body));
    }
    calls.push({
      url: u,
      method: init.method ?? 'GET',
      body,
      headers: Object.fromEntries(new Headers(init.headers ?? {})),
    });
    for (const [match, fn] of handlers) if (u.includes(match)) return fn(u, body);
    return new Response(JSON.stringify({ message: 'unexpected call' }), { status: 500 });
  });
  return calls;
}
const ok = (json) =>
  new Response(JSON.stringify(json), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

describe('commerce', () => {
  let owner;
  let a;
  let ws;
  let slug;
  let pub;
  let botId;
  const W = (p) => `/api/w/${ws}${p}`;
  const S = (p) => `/s/${slug}${p}`;

  async function product(body) {
    const r = await a.post(W('/products')).send({ price: 250000, ...body });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.product;
  }
  async function shopCart(items) {
    const cart = (await pub.post(S('/api/cart'))).body;
    for (const it of items) {
      const r = await pub.post(S(`/api/cart/${cart.token}/items`)).send({ qty: 1, ...it });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    return cart.token;
  }
  async function widget() {
    const s = await pub
      .post(`/api/widget/${botId}/session`)
      .send({ visitorId: `shopper-${crypto.randomBytes(5).toString('hex')}` });
    const send = async (text, buttonId) => {
      const r = await pub
        .post(`/api/widget/${botId}/messages`)
        .set('x-widget-token', s.body.token)
        .send(buttonId ? { text, buttonId } : { text });
      return parseSse(r.text).find((e) => e.event === 'done')?.data.message;
    };
    const conv = await db('conversations').where({ public_id: s.body.conversationId }).first();
    return { send, conv, token: s.body.token };
  }

  beforeAll(async () => {
    owner = await makeUser({ name: 'Bisi Shop', plan: 'growth' });
    a = await loginAs(owner);
    ws = owner.ws.public_id;
    slug = owner.ws.slug;
    pub = request(await getApp());
    botId = (await a.post(W('/bots')).send({ name: 'Shop Bot' })).body.bot.id;
    await drainJobs();
  });
  beforeEach(resetState);
  afterEach(() => {
    setProviderFetch(null);
  });

  it('manages products with options, stock and categories', async () => {
    const p = await product({
      name: 'Ankara Wrap Dress',
      category: 'Ready to wear',
      trackStock: true,
      options: [{ name: 'Size', values: ['S', 'M'] }],
      variants: [
        { name: 'S', values: { Size: 'S' }, stock: 2 },
        { name: 'M', values: { Size: 'M' }, price: 480000, stock: 0 },
      ],
      attributes: { Fabric: 'Cotton wax print' },
    });
    expect(p).toMatchObject({
      name: 'Ankara Wrap Dress',
      slug: 'ankara-wrap-dress',
      category: { name: 'Ready to wear' },
      inStock: true,
      stockTotal: 2,
    });
    expect(p.variants.map((v) => [v.name, v.price, v.inStock])).toEqual([
      ['S', 250000, true],
      ['M', 480000, false],
    ]);
    const twin = await product({ name: 'Ankara Wrap Dress' });
    expect(twin.slug).toBe('ankara-wrap-dress-2');
    const updated = await a.put(W(`/products/${p.id}`)).send({
      ...p,
      price: 260000,
      category: undefined,
      categoryId: p.category.id,
      variants: p.variants.map((v) => ({ ...v, price: null, stock: 1 })),
    });
    expect(updated.body.product.variants.every((v) => v.price === 260000 && v.stock === 1)).toBe(
      true,
    );
    const bad = await a.post(W('/products')).send({ name: '', price: -1 });
    expect(bad.status).toBe(422);
    const list = await a.get(W('/products?q=ankara'));
    expect(list.body.total).toBe(2);
    expect(list.body.categories.map((c) => c.name)).toContain('Ready to wear');
    expect((await a.delete(W(`/products/${twin.id}`))).status).toBe(204);
    expect((await a.get(W('/products?q=ankara'))).body.total).toBe(1);

    const agentUser = await makeUser({ name: 'Shop Agent', workspace: false });
    await db('workspace_members').insert({
      workspace_id: owner.ws.id,
      user_id: agentUser.user.id,
      role: 'agent',
    });
    const agent = await loginAs(agentUser);
    expect((await agent.post(W('/products')).send({ name: 'Nope', price: 1 })).status).toBe(403);
    expect((await agent.get(W('/products'))).status).toBe(200);
  });

  it('imports a CSV and a Shopify store, skipping duplicates', async () => {
    const csv = 'Name,Price,Category,Stock\nZobo (50cl),800,Drinks,40\nChapman,1500,Drinks,\n,10,,';
    const preview = await a.post(W('/products/import/csv')).send({ csv });
    expect(preview.body).toMatchObject({ count: 2, errors: [{ row: 4, error: 'Missing name' }] });
    expect(
      await db('products').where({ workspace_id: owner.ws.id, name: 'Chapman' }).first(),
    ).toBeUndefined();
    const done = await a.post(W('/products/import/csv')).send({ csv, commit: true });
    expect(done.body).toMatchObject({ created: 2, skipped: 0 });
    expect(
      (await a.post(W('/products/import/csv')).send({ csv, commit: true })).body,
    ).toMatchObject({ created: 0, skipped: 2 });

    const original = getFetcher();
    setFetcher(async (url) => {
      const u = String(url);
      const res = (status, body) => ({ status, url: u, headers: {}, text: () => body });
      if (u.endsWith('/products.json?limit=250'))
        return res(
          200,
          JSON.stringify({
            products: [
              {
                title: 'Adire Set',
                handle: 'adire-set',
                body_html: '<p>Hand-dyed</p>',
                product_type: 'Sets',
                images: [{ src: 'https://cdn.shop.example/a.jpg' }],
                variants: [
                  { title: 'S', price: '62000.00', sku: 'AD-S' },
                  { title: 'M', price: '64000.00', sku: 'AD-M' },
                ],
              },
            ],
          }),
        );
      return res(404, '');
    });
    try {
      const prev = await a.post(W('/products/import/url')).send({ url: 'https://shop.example' });
      expect(prev.body).toMatchObject({ source: 'shopify', count: 1 });
      const r = await a
        .post(W('/products/import/url'))
        .send({ url: 'https://shop.example', commit: true });
      expect(r.body.created).toBe(1);
      const imported = (await a.get(W('/products?q=Adire'))).body.products[0];
      expect(imported).toMatchObject({
        price: 6200000,
        category: { name: 'Sets' },
        description: 'Hand-dyed',
        images: ['https://cdn.shop.example/a.jpg'],
      });
      expect(imported.variants.map((v) => v.price)).toEqual([6200000, 6400000]);
    } finally {
      setFetcher(original);
    }
  });

  it('checks out from the shop with delivery, a coupon and stock, then pays on the demo gateway', async () => {
    const zone = (
      await a
        .post(W('/delivery-zones'))
        .send({ name: 'Yaba', fee: 150000, freeOver: 2000000, eta: 'Within 60 min' })
    ).body.zone;
    await a
      .post(W('/coupons'))
      .send({ code: 'welcome10', type: 'percent', value: 10, minOrder: 300000 });
    const rice = await product({ name: 'Party Jollof', price: 250000, trackStock: true, stock: 3 });
    const token = await shopCart([{ productId: rice.id, qty: 2 }]);
    const coupon = await pub.post(S(`/api/cart/${token}/coupon`)).send({ code: 'WELCOME10' });
    expect(coupon.body).toMatchObject({
      subtotal: 500000,
      discount: 50000,
      couponCode: 'WELCOME10',
    });
    const quote = await pub.get(S(`/api/cart/${token}?zone=${zone.id}`));
    expect(quote.body).toMatchObject({
      deliveryFee: 150000,
      total: 600000,
      zone: { name: 'Yaba' },
    });
    expect(
      (await pub.post(S(`/api/cart/${token}/coupon`)).send({ code: 'NOPE' })).body.error.code,
    ).toBe('COUPON_INVALID');

    const noZone = await pub.post(S(`/api/cart/${token}/checkout`)).send({
      name: 'Ada Obi',
      phone: '08031112222',
      email: 'ada@mail.example',
      fulfilment: 'delivery',
      address: '1 Herbert Macaulay Way',
    });
    expect(noZone.body.error.details.fields.zoneId).toBe('Choose a delivery area');
    const out = await pub.post(S(`/api/cart/${token}/checkout`)).send({
      name: 'Ada Obi',
      phone: '08031112222',
      email: 'ada@mail.example',
      fulfilment: 'delivery',
      zoneId: zone.id,
      address: '1 Herbert Macaulay Way',
    });
    expect(out.status).toBe(200);
    expect(out.body.redirect).toMatch(/\/pay\/demo\/ORD-/);
    const order = await db('orders')
      .where({ workspace_id: owner.ws.id })
      .orderBy('id', 'desc')
      .first();
    expect(order).toMatchObject({
      status: 'pending_payment',
      subtotal: 500000,
      discount: 50000,
      delivery_fee: 150000,
      total: 600000,
      customer_phone: '08031112222',
      coupon_code: 'WELCOME10',
    });
    expect((await db('products').where({ public_id: rice.id }).first()).stock).toBe(1); // reserved
    const contact = await db('contacts').where({ id: order.contact_id }).first();
    expect(contact).toMatchObject({ name: 'Ada Obi', phone_e164: '+2348031112222' });
    // The cart can't be checked out twice; stock limits new carts.
    expect(
      (
        await pub
          .post(S(`/api/cart/${token}/checkout`))
          .send({ name: 'Ada Obi', phone: '08031112222', fulfilment: 'pickup' })
      ).body.error.code,
    ).toBe('CART_CLOSED');
    const cart2 = (await pub.post(S('/api/cart'))).body.token;
    expect(
      (await pub.post(S(`/api/cart/${cart2}/items`)).send({ productId: rice.id, qty: 2 })).body
        .error.code,
    ).toBe('OUT_OF_STOCK');

    const ref = out.body.redirect.split('/').pop();
    expect((await pub.get(`/pay/demo/${ref}`)).status).toBe(200);
    const paid = await pub.post(`/pay/demo/${ref}`).type('form').send({ action: 'pay' });
    expect(paid.headers.location).toBe(`http://localhost:3000/o/${order.token}?paid=1`);
    const fresh = await db('orders').where({ id: order.id }).first();
    expect(fresh).toMatchObject({ status: 'paid', payment_status: 'paid' });
    expect(
      await db('jobs')
        .where({ name: 'mail.send' })
        .whereRaw("JSON_EXTRACT(payload, '$.template') = 'order_receipt'")
        .first(),
    ).toBeTruthy();
    const notes = await db('notifications')
      .where({ workspace_id: owner.ws.id, user_id: owner.user.id })
      .whereIn('type', ['order_new', 'order_paid']);
    expect(notes.map((n) => n.type).sort()).toEqual(['order_new', 'order_paid']);
    expect((await db('contacts').where({ id: order.contact_id }).first()).lifecycle).toBe(
      'customer',
    );
    const page = await pub.get(`/o/${order.token}?paid=1`);
    expect(page.text).toContain(`Order #${order.number}`);
    expect(page.text).toContain('Payment received');
    const pdf = await pub.get(`/o/${order.token}/receipt.pdf`);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.body.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('moves orders through statuses, tells the customer and puts stock back on cancel', async () => {
    const tee = await product({ name: 'Logo Tee', price: 800000, trackStock: true, stock: 5 });
    const { conv } = await widget();
    const created = await a.post(W('/orders')).send({
      items: [{ productId: tee.id, qty: 2 }],
      customer: { name: 'Kemi', phone: '08035556666' },
      fulfilment: 'pickup',
      conversationId: conv.public_id,
      sendPaymentLink: true,
    });
    expect(created.status).toBe(201);
    const o = created.body.order;
    expect(o).toMatchObject({
      status: 'pending_payment',
      total: 1600000,
      next: ['paid', 'processing', 'cancelled'],
    });
    expect(created.body.payment.checkoutUrl).toMatch(/\/pay\/demo\//);
    const msgs = () => db('messages').where({ conversation_id: conv.id }).orderBy('id');
    expect((await msgs()).at(-1).body).toMatch(/Pay securely here/);
    const bad = await a.post(W(`/orders/${o.id}/status`)).send({ status: 'completed' });
    expect(bad.body.error.code).toBe('BAD_STATUS');
    await a.post(W(`/orders/${o.id}/status`)).send({ status: 'paid', note: 'Paid by transfer' });
    await a.post(W(`/orders/${o.id}/status`)).send({ status: 'ready' });
    expect((await msgs()).at(-1).body).toMatch(/ready for pickup/);
    const done = await a.post(W(`/orders/${o.id}/status`)).send({ status: 'completed' });
    expect(done.body.order).toMatchObject({ status: 'completed', paymentStatus: 'paid' });
    expect(done.body.order.events.map((e) => e.type)).toEqual(
      expect.arrayContaining(['created', 'status', 'notified']),
    );
    expect((await a.get(W(`/orders/${o.id}/receipt.pdf`))).headers['content-type']).toBe(
      'application/pdf',
    );

    const second = (
      await a
        .post(W('/orders'))
        .send({ items: [{ productId: tee.id, qty: 3 }], customer: { name: 'Bola' } })
    ).body.order;
    expect((await db('products').where({ public_id: tee.id }).first()).stock).toBe(0);
    await a
      .post(W(`/orders/${second.id}/status`))
      .send({ status: 'cancelled', note: 'Out of that colour' });
    expect((await db('products').where({ public_id: tee.id }).first()).stock).toBe(3);
    const list = await a.get(W('/orders?status=cancelled'));
    expect(list.body.orders.map((x) => x.id)).toContain(second.id);
    const search = await a.get(W(`/orders?q=%23${o.number}`));
    expect(search.body.orders[0].id).toBe(o.id);
  });

  it('takes Paystack payments: verified webhook, re-check with the API, duplicates ignored, wrong amounts refused', async () => {
    const calls = fakeProviders([
      ['/balance', () => ok({ status: true, data: [] })],
      [
        '/transaction/initialize',
        (u, body) =>
          ok({
            status: true,
            data: {
              authorization_url: `https://checkout.paystack.com/${body.reference}`,
              access_code: 'ac_1',
            },
          }),
      ],
      [
        '/transaction/verify/',
        (u) =>
          ok({
            status: true,
            data: {
              status: 'success',
              amount: u.includes('WRONG') ? 1 : Number(u.match(/amt(\d+)/)?.[1] ?? 0),
              currency: 'NGN',
            },
          }),
      ],
    ]);
    const bad = await a.put(W('/payments/accounts/paystack')).send({ secretKey: 'pk_live_nope' });
    expect(bad.status).toBe(422);
    const acct = await a
      .put(W('/payments/accounts/paystack'))
      .send({ secretKey: 'sk_test_1234567890abcdef' });
    expect(acct.body.account).toMatchObject({
      provider: 'paystack',
      testMode: true,
      isDefault: true,
      webhook: { url: expect.stringMatching(/\/webhooks\/payments\/paystack\//) },
    });
    expect(
      String(
        (await db('payment_accounts').where({ public_id: acct.body.account.id }).first())
          .credentials_enc,
      ),
    ).not.toContain('sk_test');

    const item = await product({ name: 'Egusi', price: 450000 });
    const token = await shopCart([{ productId: item.id }]);
    const out = await pub
      .post(S(`/api/cart/${token}/checkout`))
      .send({ name: 'Emeka', phone: '08037778888', fulfilment: 'pickup' });
    expect(out.body.redirect).toMatch(/^https:\/\/checkout\.paystack\.com\/ORD-/);
    const init = calls.find((c) => c.url.endsWith('/transaction/initialize'));
    expect(init.body).toMatchObject({
      amount: 450000,
      currency: 'NGN',
      email: expect.stringMatching(/^pay-customer\.ord-[a-z0-9]+@[a-z0-9.-]+\.[a-z]{2,}$/),
    });
    expect(init.headers.authorization).toBe('Bearer sk_test_1234567890abcdef');
    const payment = await db('payments').orderBy('id', 'desc').first();
    // Make the verify mock return this payment's amount.
    await db('payments')
      .where({ id: payment.id })
      .update({ reference: `${payment.reference}amt450000` });
    const ref = `${payment.reference}amt450000`;
    const body = JSON.stringify({
      event: 'charge.success',
      data: { id: 555, reference: ref, amount: 450000, currency: 'NGN', status: 'success' },
    });
    const url = `/webhooks/payments/paystack/${acct.body.account.id}`;
    expect(
      (
        await pub
          .post(url)
          .set('content-type', 'application/json')
          .set('x-paystack-signature', 'bad')
          .send(body)
      ).status,
    ).toBe(401);
    const sig = crypto.createHmac('sha512', 'sk_test_1234567890abcdef').update(body).digest('hex');
    expect(
      (
        await pub
          .post(url)
          .set('content-type', 'application/json')
          .set('x-paystack-signature', sig)
          .send(body)
      ).status,
    ).toBe(200);
    expect(
      (
        await pub
          .post(url)
          .set('content-type', 'application/json')
          .set('x-paystack-signature', sig)
          .send(body)
      ).status,
    ).toBe(200);
    expect(
      // Scoped to this account: other test files also record Paystack events in the shared DB.
      await db('payment_events')
        .where({ provider: 'paystack', account_id: acct.body.account.id })
        .count({ n: '*' })
        .first(),
    ).toEqual({ n: 1 });
    expect((await db('orders').where({ id: payment.order_id }).first()).payment_status).toBe(
      'paid',
    );
    expect(calls.filter((c) => c.url.includes('/transaction/verify/')).length).toBe(1);

    // A webhook claiming success for an amount the API doesn't confirm is refused.
    const t2 = await shopCart([{ productId: item.id }]);
    await pub
      .post(S(`/api/cart/${t2}/checkout`))
      .send({ name: 'Emeka', phone: '08037778888', fulfilment: 'pickup' });
    const p2 = await db('payments').orderBy('id', 'desc').first();
    await db('payments')
      .where({ id: p2.id })
      .update({ reference: `${p2.reference}WRONG` });
    const body2 = JSON.stringify({
      event: 'charge.success',
      data: { id: 556, reference: `${p2.reference}WRONG`, amount: 450000, currency: 'NGN' },
    });
    await pub
      .post(url)
      .set('content-type', 'application/json')
      .set(
        'x-paystack-signature',
        crypto.createHmac('sha512', 'sk_test_1234567890abcdef').update(body2).digest('hex'),
      )
      .send(body2);
    expect((await db('payments').where({ id: p2.id }).first()).status).toBe('failed');
    expect((await db('orders').where({ id: p2.order_id }).first()).payment_status).toBe('unpaid');
    expect((await a.delete(W('/payments/accounts/paystack'))).status).toBe(204);
  });

  it('marks an order paid when the customer returns, even if the webhook never arrives', async () => {
    let gatewaySays = 'abandoned';
    const calls = fakeProviders([
      ['/balance', () => ok({ status: true, data: [] })],
      [
        '/transaction/initialize',
        (u, body) =>
          ok({
            status: true,
            data: { authorization_url: `https://checkout.paystack.com/${body.reference}` },
          }),
      ],
      [
        '/transaction/verify/',
        () => ok({ status: true, data: { status: gatewaySays, amount: 300000, currency: 'NGN' } }),
      ],
    ]);
    await a.put(W('/payments/accounts/paystack')).send({ secretKey: 'sk_test_1234567890abcdef' });
    const item = await product({ name: 'Jollof tray', price: 300000 });

    // Pay now on the order page redirects to Paystack, and the CSP lets that form redirect through.
    const token = await shopCart([{ productId: item.id }]);
    await pub
      .post(S(`/api/cart/${token}/checkout`))
      .send({ name: 'Ada', phone: '08037770000', fulfilment: 'pickup' });
    const payment = await db('payments').orderBy('id', 'desc').first();
    const order = await db('orders').where({ id: payment.order_id }).first();
    const page = await pub.get(`/o/${order.token}`);
    expect(page.headers['content-security-policy']).toMatch(
      /form-action 'self' https:\/\/checkout\.paystack\.com/,
    );
    const pay = await pub.post(`/o/${order.token}/pay`);
    expect(pay.status).toBe(303);
    expect(pay.headers.location).toMatch(/^https:\/\/checkout\.paystack\.com\//);

    // Not paid yet at Paystack: the order stays unpaid.
    expect((await db('orders').where({ id: order.id }).first()).payment_status).toBe('unpaid');

    // The customer pays and comes back (no webhook): the order page confirms with Paystack.
    gatewaySays = 'success';
    const back = await pub.get(`/o/${order.token}?trxref=${payment.reference}`);
    expect(back.status).toBe(200);
    expect((await db('orders').where({ id: order.id }).first()).payment_status).toBe('paid');
    expect((await db('payments').where({ id: payment.id }).first()).status).toBe('succeeded');

    // The background job catches payments whose customer never came back.
    const t2 = await shopCart([{ productId: item.id }]);
    await pub
      .post(S(`/api/cart/${t2}/checkout`))
      .send({ name: 'Ada', phone: '08037770000', fulfilment: 'pickup' });
    const p2 = await db('payments').orderBy('id', 'desc').first();
    await db('payments')
      .where({ id: p2.id })
      .update({ created_at: new Date(Date.now() - 10 * 60_000) });
    const { getHandler } = await import('../../src/jobs/registry.js');
    await getHandler('payments.reconcile')({});
    expect((await db('orders').where({ id: p2.order_id }).first()).payment_status).toBe('paid');
    expect(calls.some((c) => c.url.includes(`/transaction/verify/${p2.reference}`))).toBe(true);
    expect((await a.delete(W('/payments/accounts/paystack'))).status).toBe(204);
  });

  it('connects Stripe and creates its webhook automatically', async () => {
    const calls = fakeProviders([
      ['/balance', () => ok({ object: 'balance' })],
      ['/webhook_endpoints', () => ok({ id: 'we_1', secret: 'whsec_test_secret' })],
      [
        '/checkout/sessions/cs_9',
        () => ok({ id: 'cs_9', payment_status: 'paid', amount_total: 120000, currency: 'ngn' }),
      ],
      [
        '/checkout/sessions',
        (u, body) =>
          ok({ id: 'cs_9', url: `https://checkout.stripe.com/c/${body.client_reference_id}` }),
      ],
    ]);
    const acct = (
      await a.put(W('/payments/accounts/stripe')).send({ secretKey: 'sk_test_abcdefghijklmnop' })
    ).body.account;
    expect(acct.webhook.automatic).toBe(true);
    const hook = calls.find((c) => c.url.endsWith('/webhook_endpoints'));
    expect(hook.body.url).toBe(`http://localhost:3000/webhooks/payments/stripe/${acct.id}`);
    expect(hook.body['enabled_events[0]']).toBe('checkout.session.completed');
    await a.post(W('/payments/accounts/stripe/default'));
    const item = await product({ name: 'Puff-puff', price: 120000 });
    const token = await shopCart([{ productId: item.id }]);
    const out = await pub.post(S(`/api/cart/${token}/checkout`)).send({
      name: 'Uche',
      phone: '08039990000',
      email: 'uche@mail.example',
      fulfilment: 'pickup',
    });
    expect(out.body.redirect).toMatch(/^https:\/\/checkout\.stripe\.com\/c\/ORD-/);
    const session = calls.find((c) => c.url.endsWith('/checkout/sessions') && c.method === 'POST');
    expect(session.body).toMatchObject({
      mode: 'payment',
      'line_items[0][price_data][currency]': 'ngn',
      'line_items[0][price_data][unit_amount]': '120000',
      customer_email: 'uche@mail.example',
    });
    const payment = await db('payments').orderBy('id', 'desc').first();
    const raw = JSON.stringify({
      id: 'evt_s1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_9',
          client_reference_id: payment.reference,
          payment_status: 'paid',
          amount_total: 120000,
          currency: 'ngn',
        },
      },
    });
    const t = Math.floor(Date.now() / 1000);
    const url = `/webhooks/payments/stripe/${acct.id}`;
    expect(
      (
        await pub
          .post(url)
          .set('content-type', 'application/json')
          .set('stripe-signature', `t=${t},v1=00`)
          .send(raw)
      ).status,
    ).toBe(401);
    expect(
      (
        await pub
          .post(url)
          .set('content-type', 'application/json')
          .set('stripe-signature', `t=${t},v1=${stripeSignature('whsec_test_secret', raw, t)}`)
          .send(raw)
      ).status,
    ).toBe(200);
    expect((await db('orders').where({ id: payment.order_id }).first()).status).toBe('paid');
    await a.delete(W('/payments/accounts/stripe'));
    expect(
      calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/webhook_endpoints/we_1')),
    ).toBe(true);
  });

  it('sells in chat: product cards, add to cart, checkout link, order status, restock alerts and follow-ups', async () => {
    const jollof = await product({
      name: 'Smoky Jollof Rice',
      description: 'Firewood jollof with plantain',
      price: 250000,
    });
    const soup = await product({
      name: 'Catfish Pepper Soup',
      price: 550000,
      trackStock: true,
      stock: 0,
    });
    const { send, conv } = await widget();

    const answer = await send('How much is your jollof rice?');
    expect(answer.from).toBe('bot');
    expect(answer.cards.map((c) => c.name)).toContain('Smoky Jollof Rice');
    const inquiries = await db('product_inquiries')
      .where({ conversation_id: conv.id })
      .count({ n: '*' })
      .first();
    expect(Number(inquiries.n)).toBeGreaterThanOrEqual(1);

    const added = await send('Add Smoky Jollof Rice', `shop:add:${jollof.id}`);
    expect(added.text).toMatch(/Added Smoky Jollof Rice to your cart/);
    expect(added.buttons.map((b) => b.id)).toEqual(['shop:checkout', 'shop:cart']);
    const checkout = await send('Checkout', 'shop:checkout');
    expect(checkout.link.url).toMatch(new RegExp(`/s/${slug}/checkout/[\\w-]+$`));
    expect(checkout.text).toContain('1 × Smoky Jollof Rice');

    const sold = await send('Notify me about Catfish Pepper Soup', `shop:notify:${soup.id}`);
    expect(sold.text).toMatch(/as soon as Catfish Pepper Soup is back/);
    await a.post(W(`/products/${soup.id}/stock`)).send({ stock: 5 });
    await runJobs(1);
    const msgs = await db('messages').where({ conversation_id: conv.id }).orderBy('id');
    expect(msgs.at(-1).body).toMatch(/Catfish Pepper Soup is back in stock/);
    expect(
      (await db('restock_requests').where({ conversation_id: conv.id }).first()).notified_at,
    ).toBeTruthy();

    // Where is my order?
    const order = (
      await a.post(W('/orders')).send({
        items: [{ productId: jollof.id, qty: 1 }],
        customer: { name: 'Chat Buyer' },
        conversationId: conv.public_id,
      })
    ).body.order;
    const wismo = await send('Where is my order?');
    expect(wismo.text).toContain(`Order #${order.number}: Waiting for payment`);
    expect(wismo.link.url).toMatch(/\/o\//);

    // A cart left behind gets one polite follow-up after the configured hours.
    const { send: send2, conv: conv2 } = await widget();
    await send2('Add it', `shop:add:${jollof.id}`);
    await db('carts')
      .where({ conversation_id: conv2.id })
      .update({ last_activity_at: new Date(Date.now() - 5 * 3600_000) });
    await db('conversations')
      .where({ id: conv2.id })
      .update({ last_message_at: new Date(Date.now() - 5 * 3600_000) });
    expect(await runFollowups()).toBeGreaterThanOrEqual(1);
    const last = await db('messages')
      .where({ conversation_id: conv2.id })
      .orderBy('id', 'desc')
      .first();
    expect(last.body).toMatch(/Still thinking about Smoky Jollof Rice/);
    expect(await runFollowups()).toBe(0); // only once
  });

  it('shows products as cards with Add to cart / Buy now on WhatsApp and knows new products at once (D-133)', async () => {
    const suya = await product({
      name: 'Beef Suya Platter',
      description: 'Spicy grilled beef with onions',
      price: 400000,
      images: [{ url: 'https://cdn.example/suya.jpg' }],
    });
    // Live facts: the AI sees the price the moment the product exists, before any re-index.
    const { liveProductContext } = await import('../../src/modules/commerce/chat.js');
    const wsRow = await db('workspaces').where({ public_id: ws }).first();
    const live = await liveProductContext({ workspace: wsRow, text: 'beef suya platter?' });
    expect(live[0].text).toMatch(/Beef Suya Platter: ₦4,000/);

    // WhatsApp (demo): the answer, then one card per product with a photo and two buttons.
    const ch = (
      await a.post(W('/channels/connect')).send({ provider: 'demo', type: 'whatsapp', botId })
    ).body.channel;
    const before = mockOutbox.length;
    await a
      .post(W(`/channels/${ch.id}/simulate`))
      .send({ from: '08030000444', text: 'Beef suya platter?' });
    await runJobs(3);
    const sent = mockOutbox.slice(before);
    const card = sent.find((m) => m.card);
    expect(card, JSON.stringify(sent)).toBeTruthy();
    expect(card.text).toMatch(/\*Beef Suya Platter\*\n₦4,000/);
    // The photo goes through our JPEG converter (D-137), never the raw upload.
    expect(card.media.url).toMatch(
      new RegExp(`/pc/${suya.id}\\.[0-9a-f]{10}\\.[0-9a-f]{20}\\.jpg$`),
    );
    expect(card.buttons.map((b) => b.title)).toEqual(['Add to cart', 'Buy now']);
    // The answer itself carries no numbered list on a card channel.
    expect(sent.find((m) => !m.card).text).not.toMatch(/1\. Beef Suya Platter/);

    // Buy now: added and straight to checkout.
    const { send } = await widget();
    const bought = await send('Buy now', `shop:buy:${suya.id}`);
    expect(bought.link.url).toMatch(new RegExp(`/s/${slug}/checkout/`));
    expect(bought.text).toContain('1 × Beef Suya Platter');

    // Delivery shapes per provider.
    const { waPayload, messengerCard } = await import('../../src/adapters/channels/meta.js');
    const wa = waPayload({
      to: '+234803',
      text: '*Suya*\n₦4,000',
      media: { url: 'https://x/s.jpg', mime: 'image/jpeg' },
      buttons: [{ id: 'shop:add:1', title: 'Add to cart' }],
    });
    expect(wa.interactive.header).toEqual({ type: 'image', image: { link: 'https://x/s.jpg' } });
    const fb = messengerCard({
      text: '*Suya*\n₦4,000',
      media: { url: 'https://x/s.jpg' },
      buttons: [{ id: 'shop:add:1', title: 'Add to cart' }],
    });
    expect(fb.attachment.payload.elements[0]).toMatchObject({
      title: 'Suya',
      subtitle: '₦4,000',
      image_url: 'https://x/s.jpg',
      buttons: [{ type: 'postback', title: 'Add to cart', payload: 'shop:add:1' }],
    });
    const { cardCapable } = await import('../../src/modules/messaging/outbound.js');
    expect(cardCapable({ type: 'whatsapp', provider: 'twilio' })).toBe(false);
    expect(cardCapable({ type: 'telegram', provider: 'telegram' })).toBe(true);
  });

  it('answers "what products do you have?" with the catalogue and keeps cards arriving when a provider refuses them (D-137)', async () => {
    const sharp = (await import('sharp')).default;
    const { localDriver } = await import('../../src/adapters/storage/index.js');
    const { setChannelDriverFactory } = await import('../../src/adapters/channels/index.js');
    const { mockChannelDriver } = await import('../../src/adapters/channels/mock.js');
    const { processEvent } = await import('../../src/modules/messaging/inbound.js');
    const { liveProductContext } = await import('../../src/modules/commerce/chat.js');
    const phone = await product({ name: 'Pixel Phone Case', price: 900000 });
    // A PNG upload: cards serve it as a small JPEG at a signed /pc/ link.
    const key = `tests/pc-${crypto.randomBytes(4).toString('hex')}.png`;
    const png = await sharp({
      create: { width: 1600, height: 1200, channels: 4, background: '#3366ff' },
    })
      .png()
      .toBuffer();
    await localDriver().put(key, png);
    await db('products')
      .where({ public_id: phone.id })
      .update({ images: JSON.stringify([{ storageKey: key }]) });

    // Generic question: no product named, the AI still gets the catalogue.
    const wsRow = await db('workspaces').where({ public_id: ws }).first();
    const live = await liveProductContext({ workspace: wsRow, text: 'What product do you have?' });
    expect(live[0].key).toBe('live:catalogue');
    expect(live[0].text).toMatch(/Pixel Phone Case: ₦9,000/);

    const ch = (
      await a.post(W('/channels/connect')).send({ provider: 'demo', type: 'whatsapp', botId })
    ).body.channel;
    // A provider that refuses photos (like WhatsApp with a WebP or an unreachable link).
    const base = mockChannelDriver('whatsapp');
    setChannelDriverFactory(() => ({
      ...base,
      async send(msg) {
        if (msg.media) throw new Error('(#131053) Media upload error');
        return base.send(msg);
      },
    }));
    try {
      const before = mockOutbox.length;
      await a
        .post(W(`/channels/${ch.id}/simulate`))
        .send({ from: '08030000555', text: 'What product do you have?' });
      await runJobs(3);
      const sent = mockOutbox.slice(before);
      const cards = sent.filter((m) => m.card);
      expect(cards.length, JSON.stringify(sent)).toBeGreaterThan(0);
      expect(cards.every((c) => !c.media)).toBe(true);
      expect(cards.every((c) => /^\*.+\*\n₦/.test(c.text))).toBe(true);
    } finally {
      setChannelDriverFactory(null);
    }

    // Cards are stored, so the inbox shows them with ticks.
    const conv = await db('conversations')
      .where({ channel_id: (await db('channels').where({ public_id: ch.id }).first()).id })
      .orderBy('id', 'desc')
      .first();
    const rows = await db('messages').where({ conversation_id: conv.id, sender: 'bot' });
    const pl = (r) => (typeof r.payload === 'string' ? JSON.parse(r.payload) : (r.payload ?? {}));
    const stored = rows.filter((r) => pl(r).productCard);
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.every((r) => r.status === 'sent')).toBe(true);

    // A card accepted, then reported failed by the provider, goes out again without the photo.
    const pixelRow = stored[0];
    const cardName = pl(pixelRow).productCard.text.split('\n')[0];
    await db('messages')
      .where({ id: pixelRow.id })
      .update({
        external_id: 'wamid.cardfail',
        payload: JSON.stringify({
          productCard: { ...pl(pixelRow).productCard, step: 0 },
        }),
      });
    const before2 = mockOutbox.length;
    await processEvent({
      channel_id: conv.channel_id,
      payload: JSON.stringify({ kind: 'status', externalId: 'wamid.cardfail', status: 'failed' }),
    });
    await runJobs(2);
    const resent = mockOutbox.slice(before2).find((m) => m.text.includes(cardName));
    expect(resent).toBeTruthy();
    expect(resent.media).toBeFalsy();
    expect(resent.buttons.length).toBeGreaterThan(0);
    expect((await db('messages').where({ id: pixelRow.id }).first()).status).toBe('sent');

    // The card photo: a signed JPEG, ≤ 1024 px; a forged link is a 404.
    const { cardImagePath } = await import('../../src/modules/commerce/card-image.js');
    const path = cardImagePath({ id: phone.id, imageRefs: [{ storageKey: key }] });
    const img = await pub.get(path).buffer(true);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/jpeg');
    const meta = await sharp(img.body).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBeLessThanOrEqual(800);
    // Rendered once and kept on disk, so the provider's fetch doesn't wait for a conversion.
    const { warmProduct } = await import('../../src/modules/commerce/card-image.js');
    const row = await db('products').where({ public_id: phone.id }).first('id');
    await warmProduct(row.id);
    const v = path.split('.')[1];
    expect(await localDriver().get(`card-images/${phone.id}-${v}.jpg`)).toBeTruthy();
    expect(
      (await pub.get(path.replace(/\.([0-9a-f]{20})\.jpg$/, '.00000000000000000000.jpg'))).status,
    ).toBe(404);
  });
});
