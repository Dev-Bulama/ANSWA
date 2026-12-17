/**
 * WooCommerce REST API v3 client (D-163). Docs: woocommerce.github.io/woocommerce-rest-api-docs
 * (source: github.com/woocommerce/woocommerce-rest-api-docs, `wp-api-v3`).
 *
 * - Auth: consumer key + secret as HTTP Basic over HTTPS. Some hosts drop the Authorization header
 *   ("Consumer key is missing"); then the keys go as `consumer_key`/`consumer_secret` query params,
 *   which the docs allow over HTTPS.
 * - Lists are paginated (`per_page` up to 100, `page` from 1); totals are in `X-WP-Total` and
 *   `X-WP-TotalPages`. Products and orders take `modified_after` (ISO 8601) + `dates_are_gmt`.
 * - One-click keys: `/wc-auth/v1/authorize` with app_name, scope, user_id, return_url and an HTTPS
 *   callback_url that receives {key_id, user_id, consumer_key, consumer_secret, key_permissions}.
 *
 * The store URL is the customer's own site, so every request goes through safeFetch (SSRF-safe) and
 * never follows redirects with the keys attached: `resolveStore()` finds the final address first.
 * Tests swap the transport with `setStoreFetch()`; Demo Mode uses `demoStore()` (keys `ck_demo`).
 */
import { safeFetch } from '../../lib/ssrf.js';
import { AppError } from '../../lib/errors.js';

let fetcher = (url, opts) => safeFetch(url, opts);
export const setStoreFetch = (fn) => {
  fetcher = fn ?? ((url, opts) => safeFetch(url, opts));
};

export const PER_PAGE = 100;
export const DEMO_KEY = 'ck_demo';
export const isDemoKey = (key) => key === DEMO_KEY;

const header = (h, k) => {
  const v = h?.[k] ?? h?.[k.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
};

/** Site root from what the owner typed: keeps a sub-folder install, drops /wp-admin, /shop pages… */
export function storeRoot(input) {
  let raw = String(input ?? '').trim();
  if (!raw) throw new AppError('VALIDATION_FAILED', 'Type your website address.', 422);
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new AppError('VALIDATION_FAILED', 'That doesn’t look like a website address.', 422);
  }
  const path = u.pathname.split(/\/(?:wp-admin|wp-json|wp-login\.php|shop|product|cart)\b/)[0];
  return `${u.protocol}//${u.host}${path.replace(/\/+$/, '')}`;
}

/**
 * Follow redirects once without keys (http → https, www, a new domain) and return the store's final
 * root. Throws when the site isn't on HTTPS: WooCommerce keys may only be sent over HTTPS.
 */
export async function resolveStore(input) {
  const root = storeRoot(input);
  let final = root;
  try {
    const res = await fetcher(`${root}/wp-json/`, {
      headers: { accept: 'application/json' },
      timeoutMs: 15_000,
      maxBytes: 64 * 1024,
    });
    if (res.url) final = storeRoot(String(res.url).replace(/\/wp-json\/?.*$/, ''));
  } catch (err) {
    throw new AppError(
      'STORE_UNREACHABLE',
      `We couldn’t reach ${root}. Check the address and that the site is online.`,
      422,
      { details: { reason: err.message } },
    );
  }
  if (!final.startsWith('https://'))
    throw new AppError(
      'STORE_NOT_HTTPS',
      'Your website needs HTTPS (a padlock in the address bar) before WooCommerce can share data safely. Most hosts turn it on for free (look for “SSL” in your hosting panel).',
      422,
    );
  return final;
}

/** The address that opens WooCommerce's own "Approve" screen and sends us read-only keys. */
export function authorizeUrl(root, { appName, state, returnUrl, callbackUrl }) {
  const q = new URLSearchParams({
    app_name: appName,
    scope: 'read',
    user_id: state,
    return_url: returnUrl,
    callback_url: callbackUrl,
  });
  return `${root}/wc-auth/v1/authorize?${q}`;
}

function explain(status, body, root) {
  const code = body?.code ?? '';
  if (status === 401 || status === 403 || /cannot_view|unauthorized|invalid_consumer/i.test(code))
    return new AppError(
      'STORE_KEYS_REJECTED',
      'WooCommerce didn’t accept these keys. Create new ones with Read permission (WooCommerce → Settings → Advanced → REST API) and paste them again, or use “Connect with one click”.',
      422,
    );
  if (status === 404)
    return new AppError(
      'STORE_API_MISSING',
      `We couldn’t find WooCommerce at ${root}. Check that WooCommerce is installed, and in WordPress go to Settings → Permalinks and choose any option except “Plain”, then save.`,
      422,
    );
  return new AppError(
    'STORE_ERROR',
    `Your store answered with an error (${status}${body?.message ? `: ${String(body.message).slice(0, 160)}` : ''}). Try again in a few minutes.`,
    502,
  );
}

/** Client for one store. `creds` = { url, key, secret, queryAuth? }. */
export function wooClient(creds) {
  if (isDemoKey(creds.key)) return demoStore();
  const root = creds.url.replace(/\/+$/, '');
  let queryAuth = Boolean(creds.queryAuth);

  async function call(path, query = {}) {
    const q = new URLSearchParams(
      Object.entries(query)
        .filter(([, v]) => v != null)
        .map(([k, v]) => [k, String(v)]),
    );
    if (queryAuth) {
      q.set('consumer_key', creds.key);
      q.set('consumer_secret', creds.secret);
    }
    const url = `${root}/wp-json/wc/v3/${path}${q.size ? `?${q}` : ''}`;
    const headers = { accept: 'application/json' };
    if (!queryAuth)
      headers.authorization = `Basic ${Buffer.from(`${creds.key}:${creds.secret}`).toString('base64')}`;
    const res = await fetcher(url, {
      headers,
      timeoutMs: 45_000,
      maxBytes: 20 * 1024 * 1024,
      maxRedirects: 0,
    });
    let body = null;
    try {
      body = JSON.parse(res.text());
    } catch {
      // not JSON (a login page, a firewall, a 5xx page)
    }
    if (
      !queryAuth &&
      res.status === 401 &&
      /consumer_key|missing/i.test(`${body?.code} ${body?.message}`)
    ) {
      // The host stripped the Authorization header: send the keys in the query string instead.
      queryAuth = true;
      return call(path, query);
    }
    if (res.status >= 300 || body == null) throw explain(res.status, body, root);
    return {
      data: body,
      total: Number(header(res.headers, 'X-WP-Total') ?? (Array.isArray(body) ? body.length : 1)),
      pages: Number(header(res.headers, 'X-WP-TotalPages') ?? 1),
    };
  }

  return {
    demo: false,
    get queryAuth() {
      return queryAuth;
    },
    /** A cheap call that proves the keys can read the store. */
    async check() {
      const r = await call('products', { per_page: 1 });
      return { products: r.total };
    },
    /** One page of a list: { data, total, pages }. */
    list: (path, query = {}) => call(path, { per_page: PER_PAGE, ...query }),
  };
}

// ---------------- demo store ----------------

const DEMO = {
  products: [
    {
      id: 101,
      name: 'Ankara Midi Dress',
      type: 'simple',
      status: 'publish',
      sku: 'ANK-001',
      price: '18500',
      regular_price: '22000',
      sale_price: '18500',
      short_description: '<p>Hand-finished Ankara midi dress with pockets.</p>',
      manage_stock: true,
      stock_quantity: 12,
      stock_status: 'instock',
      categories: [{ id: 1, name: 'Dresses' }],
      images: [],
      attributes: [],
      permalink: 'https://demo-store.example.com/product/ankara-midi-dress/',
    },
    {
      id: 102,
      name: 'Adire Kaftan',
      type: 'variable',
      status: 'publish',
      sku: 'ADR-KFT',
      price: '25000',
      regular_price: '',
      sale_price: '',
      short_description: '<p>Indigo adire kaftan, unisex fit.</p>',
      manage_stock: false,
      stock_quantity: null,
      stock_status: 'instock',
      categories: [{ id: 2, name: 'Kaftans' }],
      images: [],
      attributes: [{ name: 'Size', variation: true, options: ['M', 'L', 'XL'] }],
      permalink: 'https://demo-store.example.com/product/adire-kaftan/',
    },
    {
      id: 103,
      name: 'Beaded Clutch Bag',
      type: 'simple',
      status: 'publish',
      sku: 'BAG-07',
      price: '9500',
      regular_price: '9500',
      sale_price: '',
      short_description: '<p>Hand-beaded evening clutch.</p>',
      manage_stock: false,
      stock_quantity: null,
      stock_status: 'outofstock',
      categories: [{ id: 3, name: 'Accessories' }],
      images: [],
      attributes: [],
      permalink: 'https://demo-store.example.com/product/beaded-clutch/',
    },
  ],
  variations: {
    102: [
      {
        id: 1021,
        sku: 'ADR-KFT-M',
        price: '25000',
        manage_stock: true,
        stock_quantity: 4,
        attributes: [{ name: 'Size', option: 'M' }],
      },
      {
        id: 1022,
        sku: 'ADR-KFT-L',
        price: '25000',
        manage_stock: true,
        stock_quantity: 6,
        attributes: [{ name: 'Size', option: 'L' }],
      },
      {
        id: 1023,
        sku: 'ADR-KFT-XL',
        price: '27000',
        manage_stock: true,
        stock_quantity: 0,
        attributes: [{ name: 'Size', option: 'XL' }],
      },
    ],
  },
  customers: [
    {
      id: 7,
      email: 'ngozi.demo@example.com',
      first_name: 'Ngozi',
      last_name: 'Eze',
      billing: { phone: '08031112233', city: 'Lagos', country: 'NG' },
      is_paying_customer: true,
    },
    {
      id: 8,
      email: 'tunde.demo@example.com',
      first_name: 'Tunde',
      last_name: 'Bakare',
      billing: { phone: '', city: 'Ibadan', country: 'NG' },
      is_paying_customer: false,
    },
  ],
  orders: [
    {
      id: 5001,
      number: '5001',
      status: 'completed',
      currency: 'NGN',
      date_created_gmt: '2026-10-02T10:15:00',
      date_paid_gmt: '2026-10-02T10:16:00',
      date_completed_gmt: '2026-10-04T09:00:00',
      total: '43500.00',
      discount_total: '0.00',
      shipping_total: '0.00',
      billing: {
        first_name: 'Ngozi',
        last_name: 'Eze',
        email: 'ngozi.demo@example.com',
        phone: '08031112233',
        address_1: '12 Admiralty Way',
        city: 'Lagos',
        country: 'NG',
      },
      customer_note: '',
      payment_method_title: 'Paystack',
      line_items: [
        {
          product_id: 101,
          variation_id: 0,
          name: 'Ankara Midi Dress',
          quantity: 1,
          price: 18500,
          subtotal: '18500.00',
          total: '18500.00',
        },
        {
          product_id: 102,
          variation_id: 1021,
          name: 'Adire Kaftan - M',
          quantity: 1,
          price: 25000,
          subtotal: '25000.00',
          total: '25000.00',
        },
      ],
    },
    {
      id: 5002,
      number: '5002',
      status: 'processing',
      currency: 'NGN',
      date_created_gmt: '2026-11-20T14:40:00',
      date_paid_gmt: '2026-11-20T14:41:00',
      date_completed_gmt: null,
      total: '9500.00',
      discount_total: '0.00',
      shipping_total: '0.00',
      billing: {
        first_name: 'Amaka',
        last_name: 'Obi',
        email: '',
        phone: '08094445566',
        address_1: '',
        city: 'Abuja',
        country: 'NG',
      },
      customer_note: 'Gift wrap please',
      payment_method_title: 'Bank transfer',
      line_items: [
        {
          product_id: 103,
          variation_id: 0,
          name: 'Beaded Clutch Bag',
          quantity: 1,
          price: 9500,
          subtotal: '9500.00',
          total: '9500.00',
        },
      ],
    },
  ],
};

/** A pretend store for Demo Mode: the same calls, fixed data. */
export function demoStore() {
  const page = (rows, { page: p = 1, per_page: per = PER_PAGE } = {}) => ({
    data: rows.slice((p - 1) * per, p * per),
    total: rows.length,
    pages: Math.max(1, Math.ceil(rows.length / per)),
  });
  return {
    demo: true,
    queryAuth: false,
    check: async () => ({ products: DEMO.products.length }),
    list: async (path, query = {}) => {
      const m = /^products\/(\d+)\/variations$/.exec(path);
      if (m) return page(DEMO.variations[m[1]] ?? [], query);
      return page(DEMO[path] ?? [], query);
    },
  };
}
