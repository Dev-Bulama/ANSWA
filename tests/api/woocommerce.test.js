/** D-163: WooCommerce store sync (products + variants, customers, order history, re-sync). */
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db, drainJobs, getApp } from '../helpers/index.js';
import { setStoreFetch } from '../../src/adapters/stores/woocommerce.js';
import {
  signState,
  runSync,
  tickStores,
  productInput,
  minorOf,
} from '../../src/modules/commerce/store-sync.js';

const SITE = 'https://shop.example.org';

function res(status, body, headers = {}) {
  const text = JSON.stringify(body);
  return {
    status,
    headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
    url: null,
    text: () => text,
  };
}

/** A pretend WooCommerce store. `state` holds products, variations, customers and orders. */
function fakeStore(state) {
  const calls = [];
  setStoreFetch(async (url, opts = {}) => {
    const u = new URL(url);
    calls.push({ url: String(url), auth: opts.headers?.authorization ?? null });
    if (u.pathname === '/wp-json/')
      return { ...res(200, {}), url: `${state.final ?? SITE}/wp-json/` };
    const keys =
      opts.headers?.authorization ??
      (u.searchParams.get('consumer_key')
        ? `q:${u.searchParams.get('consumer_key')}:${u.searchParams.get('consumer_secret')}`
        : null);
    if (state.stripAuth && opts.headers?.authorization)
      return res(401, {
        code: 'woocommerce_rest_authentication_error',
        message: 'Consumer key is missing.',
      });
    const good =
      keys === `Basic ${Buffer.from('ck_good:cs_good').toString('base64')}` ||
      keys === 'q:ck_good:cs_good';
    if (!good) return res(401, { code: 'woocommerce_rest_cannot_view', message: 'Sorry' });
    const path = u.pathname.replace('/wp-json/wc/v3/', '');
    const per = Number(u.searchParams.get('per_page') ?? 10);
    const page = Number(u.searchParams.get('page') ?? 1);
    const after = u.searchParams.get('modified_after');
    const v = /^products\/(\d+)\/variations$/.exec(path);
    let rows = v ? (state.variations[v[1]] ?? []) : (state[path] ?? null);
    if (!rows) return res(404, { code: 'rest_no_route' });
    if (after) rows = rows.filter((r) => !r.modified || r.modified > after);
    return res(200, rows.slice((page - 1) * per, page * per), {
      'X-WP-Total': String(rows.length),
      'X-WP-TotalPages': String(Math.max(1, Math.ceil(rows.length / per))),
    });
  });
  return calls;
}

const simple = (id, extra = {}) => ({
  id,
  name: `Product ${id}`,
  type: 'simple',
  status: 'publish',
  sku: `SKU-${id}`,
  price: '1000',
  regular_price: '1000',
  sale_price: '',
  short_description: '<p>Nice &amp; simple</p>',
  manage_stock: false,
  stock_quantity: null,
  stock_status: 'instock',
  categories: [{ id: 1, name: 'General' }],
  images: [{ src: `https://shop.example.org/img/${id}.jpg` }],
  attributes: [],
  permalink: `https://shop.example.org/product/${id}/`,
  ...extra,
});

function storeData() {
  const products = [
    simple(1, {
      name: 'Ankara Dress',
      price: '18500',
      regular_price: '22000',
      sale_price: '18500',
      manage_stock: true,
      stock_quantity: 7,
    }),
    simple(2, {
      name: 'Adire Kaftan',
      type: 'variable',
      price: '25000',
      regular_price: '',
      attributes: [{ name: 'Size', variation: true, options: ['M', 'L'] }],
    }),
    simple(3, { name: 'Sold Out Bag', stock_status: 'outofstock' }),
    simple(4, { name: 'Gift set', type: 'grouped' }),
  ];
  // Enough plain products to need a second page (100 per page).
  for (let i = 10; i < 108; i++) products.push(simple(i));
  return {
    products,
    variations: {
      2: [
        {
          id: 21,
          sku: 'K-M',
          price: '25000',
          manage_stock: true,
          stock_quantity: 3,
          attributes: [{ name: 'Size', option: 'M' }],
        },
        {
          id: 22,
          sku: 'K-L',
          price: '27000',
          manage_stock: true,
          stock_quantity: 0,
          attributes: [{ name: 'Size', option: 'L' }],
        },
      ],
    },
    customers: [
      {
        id: 7,
        email: 'Ngozi@Example.com',
        first_name: 'Ngozi',
        last_name: 'Eze',
        billing: { phone: '08031112233', city: 'Lagos', country: 'NG' },
        is_paying_customer: true,
        date_created_gmt: '2025-01-05T09:00:00',
      },
      { id: 8, email: '', first_name: 'No', last_name: 'Contact', billing: { phone: '' } },
    ],
    orders: [
      {
        id: 900,
        number: 'W900',
        status: 'completed',
        currency: 'NGN',
        date_created_gmt: '2025-03-01T10:00:00',
        date_paid_gmt: '2025-03-01T10:05:00',
        date_completed_gmt: '2025-03-03T12:00:00',
        total: '43500.00',
        discount_total: '0.00',
        shipping_total: '0.00',
        billing: {
          first_name: 'Ngozi',
          last_name: 'Eze',
          email: 'ngozi@example.com',
          phone: '08031112233',
          address_1: '1 Allen Ave',
          city: 'Ikeja',
          country: 'NG',
        },
        customer_note: '',
        payment_method_title: 'Paystack',
        line_items: [
          {
            product_id: 1,
            variation_id: 0,
            name: 'Ankara Dress',
            quantity: 1,
            price: 18500,
            subtotal: '18500.00',
            total: '18500.00',
          },
          {
            product_id: 2,
            variation_id: 21,
            name: 'Adire Kaftan - M',
            quantity: 1,
            price: 25000,
            subtotal: '25000.00',
            total: '25000.00',
          },
        ],
      },
      {
        id: 901,
        number: 'W901',
        status: 'processing',
        currency: 'NGN',
        date_created_gmt: '2025-04-01T10:00:00',
        date_paid_gmt: '2025-04-01T10:01:00',
        total: '2000.00',
        discount_total: '0.00',
        shipping_total: '500.00',
        shipping_lines: [{ id: 1 }],
        billing: {
          first_name: 'Amaka',
          last_name: 'Obi',
          email: '',
          phone: '08094445566',
          city: 'Abuja',
          country: 'NG',
        },
        customer_note: 'Gift wrap',
        line_items: [
          {
            product_id: 10,
            variation_id: 0,
            name: 'Product 10',
            quantity: 2,
            price: 750,
            subtotal: '1500.00',
            total: '1500.00',
          },
        ],
      },
      {
        id: 902,
        number: 'W902',
        status: 'checkout-draft',
        total: '1.00',
        billing: {},
        line_items: [],
      },
    ],
  };
}

describe('WooCommerce store sync', () => {
  let owner;
  let a;
  let pub;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
  const row = () =>
    db('integrations').where({ workspace_id: owner.ws.id, provider: 'woocommerce' }).first();

  beforeAll(async () => {
    owner = await makeUser({ name: 'Woo Shop', plan: 'pro' });
    a = await loginAs(owner);
    pub = request(await getApp());
  });
  afterEach(() => setStoreFetch(null));
  afterAll(() => setStoreFetch(null));

  it('maps prices, sales, stock and variants', () => {
    expect(minorOf('1,500.50')).toBe(150050);
    expect(minorOf('')).toBeNull();
    const m = productInput(simple(1, { price: '800', regular_price: '1000', sale_price: '800' }));
    expect(m.input).toMatchObject({
      price: 80000,
      compareAt: 100000,
      trackStock: false,
      status: 'active',
    });
    expect(m.input.description).toBe('Nice & simple');
    expect(productInput(simple(4, { type: 'grouped' }))).toBeNull();
    const out = productInput(simple(5, { stock_status: 'outofstock' }));
    expect(out.input).toMatchObject({ trackStock: true, stock: 0 });
  });

  it('refuses keys that are wrong or a site without HTTPS', async () => {
    const state = storeData();
    fakeStore(state);
    const bad = await a
      .post(W('/commerce/store/connect'))
      .send({ url: SITE, consumerKey: 'ck_bad', consumerSecret: 'cs_bad' });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('STORE_KEYS_REJECTED');
    const shape = await a
      .post(W('/commerce/store/connect'))
      .send({ url: SITE, consumerKey: 'abc', consumerSecret: 'def' });
    expect(shape.status).toBe(422);
    fakeStore({ ...state, final: 'http://shop.example.org' });
    const http = await a
      .post(W('/commerce/store/connect'))
      .send({ url: 'http://shop.example.org', consumerKey: 'ck_good', consumerSecret: 'cs_good' });
    expect(http.body.error.code).toBe('STORE_NOT_HTTPS');
    // One-click needs this app on HTTPS (tests run on http://localhost).
    const link = await a.post(W('/commerce/store/link')).send({ url: SITE });
    expect(link.body.error.code).toBe('HTTPS_REQUIRED');
  });

  it('copies products, variants, customers and order history without side effects', async () => {
    const state = storeData();
    const calls = fakeStore(state);
    const r = await a
      .post(W('/commerce/store/connect'))
      .send({ url: `${SITE}/wp-admin/`, consumerKey: 'ck_good', consumerSecret: 'cs_good' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ connected: true, url: SITE, syncing: true });
    expect(calls.some((c) => c.auth?.startsWith('Basic '))).toBe(true);
    const integ = await row();
    expect(String(integ.credentials_enc)).not.toContain('cs_good');

    await drainJobs();
    const st = (await a.get(W('/commerce/store'))).body;
    expect(st).toMatchObject({ syncing: false, status: 'connected', lastError: null });
    expect(st.counts).toMatchObject({ products: 101, orders: 2 });

    const products = await db('products').where({
      workspace_id: owner.ws.id,
      external_source: 'woocommerce',
    });
    expect(products).toHaveLength(101); // 3 + 98 plain, grouped skipped
    const dress = products.find((p) => p.name === 'Ankara Dress');
    expect(dress).toMatchObject({ price: 1850000, compare_at: 2200000, stock: 7, track_stock: 1 });
    const kaftan = products.find((p) => p.name === 'Adire Kaftan');
    expect(kaftan.price).toBe(2500000);
    const variants = await db('product_variants').where({ product_id: kaftan.id }).orderBy('sort');
    expect(variants.map((v) => [v.name, v.price, v.stock, v.external_id])).toEqual([
      ['M', 2500000, 3, '21'],
      ['L', 2700000, 0, '22'],
    ]);
    expect(products.find((p) => p.name === 'Sold Out Bag')).toMatchObject({
      track_stock: 1,
      stock: 0,
    });

    const contacts = await db('contacts').where({
      workspace_id: owner.ws.id,
      source: 'woocommerce',
    });
    const ngozi = contacts.find((c) => c.email === 'ngozi@example.com');
    expect(ngozi).toMatchObject({
      name: 'Ngozi Eze',
      lifecycle: 'customer',
      phone_e164: '+2348031112233',
    });
    expect(contacts.find((c) => c.phone_e164 === '+2348094445566')).toBeTruthy();
    const tagged = await db('contact_tags')
      .join('tags', 'tags.id', 'contact_tags.tag_id')
      .where({ 'contact_tags.contact_id': ngozi.id, 'tags.name': 'WooCommerce' });
    expect(tagged).toHaveLength(1);

    const orders = await db('orders')
      .where({ workspace_id: owner.ws.id, channel: 'woocommerce' })
      .orderBy('external_id');
    expect(orders.map((o) => [o.external_ref, o.status, o.payment_status, o.total])).toEqual([
      ['W900', 'completed', 'paid', 4350000],
      ['W901', 'processing', 'paid', 200000],
    ]);
    expect(orders[0].contact_id).toBe(ngozi.id);
    expect(new Date(orders[0].created_at).toISOString()).toBe('2025-03-01T10:00:00.000Z');
    expect(orders[1]).toMatchObject({
      delivery_fee: 50000,
      note: 'Gift wrap',
      fulfilment: 'delivery',
    });
    const items = await db('order_items').where({ order_id: orders[0].id });
    expect(items.map((i) => [i.product_id, Boolean(i.variant_id), i.total])).toEqual([
      [dress.id, false, 1850000],
      [kaftan.id, true, 2500000],
    ]);
    // History: no receipts, alerts, review requests or campaign triggers were queued for it.
    const jobs = await db('jobs')
      .where({ workspace_id: owner.ws.id })
      .whereIn('name', [
        'messaging.send',
        'reviews.send',
        'commerce.utility.fulfil',
        'payments.alert.call',
      ]);
    expect(jobs).toHaveLength(0);

    // The order shows its store number in the dashboard.
    const list = await a.get(W('/orders'));
    expect(list.body.orders.find((o) => o.externalRef === 'W900')).toBeTruthy();
    // …and can be found by the number the customer saw on the store.
    const found = await a.get(W('/orders?q=%23W900'));
    expect(found.body.orders.map((o) => o.externalRef)).toEqual(['W900']);
  });

  it('a re-sync updates instead of copying again, and respects local deletes', async () => {
    const state = storeData();
    fakeStore(state);
    const later = new Date(Date.now() + 60e3).toISOString().slice(0, 19);
    state.products[0] = {
      ...state.products[0],
      price: '17000',
      sale_price: '17000',
      modified: later,
    };
    state.orders[1] = {
      ...state.orders[1],
      status: 'completed',
      date_completed_gmt: '2025-04-03T10:00:00',
      modified: later,
    };
    // The owner deleted a product here: it stays deleted.
    await db('products')
      .where({ workspace_id: owner.ws.id, external_id: '10' })
      .update({ deleted_at: new Date() });
    state.products.find((p) => p.id === 10).modified = later;

    const r = await a.post(W('/commerce/store/sync')).send({});
    expect(r.body.syncing).toBe(true);
    await drainJobs();
    const count = await db('products')
      .where({ workspace_id: owner.ws.id, external_source: 'woocommerce' })
      .count({ n: '*' });
    expect(Number(count[0].n)).toBe(101);
    const dress = await db('products')
      .where({ workspace_id: owner.ws.id, external_id: '1' })
      .first();
    expect(dress.price).toBe(1700000);
    expect(
      (await db('products').where({ workspace_id: owner.ws.id, external_id: '10' }).first())
        .deleted_at,
    ).not.toBeNull();
    const o = await db('orders').where({ workspace_id: owner.ws.id, external_id: '901' });
    expect(o).toHaveLength(1);
    expect(o[0].status).toBe('completed');
    const ev = await db('order_events').where({ order_id: o[0].id, type: 'status' }).first();
    expect(ev.detail).toContain('completed');
  });

  it('falls back to query-string keys when the host strips the Authorization header', async () => {
    const state = { ...storeData(), stripAuth: true };
    const calls = fakeStore(state);
    await db('integrations').where({ workspace_id: owner.ws.id, provider: 'woocommerce' }).delete();
    const r = await a
      .post(W('/commerce/store/connect'))
      .send({ url: SITE, consumerKey: 'ck_good', consumerSecret: 'cs_good' });
    expect(r.status).toBe(200);
    expect(calls.some((c) => c.url.includes('consumer_key=ck_good'))).toBe(true);
    await drainJobs();
    expect((await row()).status).toBe('connected');
  });

  it('one-click connect saves the keys WooCommerce posts back', async () => {
    const state = storeData();
    fakeStore(state);
    const bad = await pub
      .post('/webhooks/woocommerce/callback')
      .send({ user_id: 'nope', consumer_key: 'ck_good', consumer_secret: 'cs_good' });
    expect(bad.status).toBe(400);
    const ok = await pub.post('/webhooks/woocommerce/callback').send({
      key_id: 1,
      user_id: signState({ ws: owner.ws.id, url: SITE }),
      consumer_key: 'ck_good',
      consumer_secret: 'cs_good',
      key_permissions: 'read',
    });
    expect(ok.status).toBe(200);
    const integ = await row();
    const cfg = typeof integ.config === 'string' ? JSON.parse(integ.config) : integ.config;
    expect(cfg.via).toBe('one_click');
    await drainJobs();
    expect((await row()).status).toBe('connected');
  });

  it('a failing store is reported, auto-sync can be turned off, disconnect keeps the data', async () => {
    const state = storeData();
    fakeStore(state);
    delete state.orders; // the orders endpoint disappears (404)
    await a.post(W('/commerce/store/sync')).send({ full: true });
    await drainJobs();
    const st = (await a.get(W('/commerce/store'))).body;
    expect(st.status).toBe('error');
    expect(st.lastError).toMatch(/Permalinks/);

    // The hourly tick retries stores that failed or are due.
    await db('integrations')
      .where({ id: (await row()).id })
      .update({ last_synced_at: new Date(Date.now() - 4 * 3600e3) });
    expect((await tickStores()).queued).toBeGreaterThanOrEqual(1);
    const id = (await row()).id;
    fakeStore(storeData());
    await runSync(id);
    expect((await row()).status).toBe('connected');

    const off = await a.patch(W('/commerce/store')).send({ autoSync: false });
    expect(off.body.autoSync).toBe(false);
    await db('integrations')
      .where({ id })
      .update({ last_synced_at: new Date(Date.now() - 4 * 3600e3) });
    const queuedBefore = await db('jobs')
      .where({ name: 'commerce.store.sync', status: 'pending' })
      .count({ n: '*' });
    await tickStores();
    const queuedAfter = await db('jobs')
      .where({ name: 'commerce.store.sync', status: 'pending' })
      .count({ n: '*' });
    expect(Number(queuedAfter[0].n)).toBe(Number(queuedBefore[0].n));

    const d = await a.delete(W('/commerce/store'));
    expect(d.body.connected).toBe(false);
    expect((await row()).credentials_enc).toBeNull();
    const left = await db('products')
      .where({ workspace_id: owner.ws.id, external_source: 'woocommerce' })
      .count({ n: '*' });
    expect(Number(left[0].n)).toBeGreaterThan(100);
  });

  it('the demo store works in Demo Mode', async () => {
    const other = await makeUser({ name: 'Demo Woo', plan: 'pro' });
    const b = await loginAs(other);
    const r = await b
      .post(`/api/w/${other.ws.public_id}/commerce/store/connect`)
      .send({ demo: true });
    expect(r.body).toMatchObject({ connected: true, demo: true });
    await drainJobs();
    const st = (await b.get(`/api/w/${other.ws.public_id}/commerce/store`)).body;
    expect(st.counts).toMatchObject({ products: 3, orders: 2 });
  });
});
