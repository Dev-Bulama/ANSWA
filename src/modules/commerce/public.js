/**
 * Customer-facing pages (no login): hosted shop /s/:slug, checkout
 * /s/:slug/checkout/:cart, order status /o/:token, demo payment
 * /pay/demo/:reference, booking page /book/:slug and manage booking /b/:token.
 * Small JSON endpoints under each page power its script (public/js/*.js).
 */
import express from 'express';
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { AppError, notFound } from '../../lib/errors.js';
import { formatMoney } from '../../lib/money.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { getSetting } from '../platform/settings.service.js';
import * as catalog from './catalog.js';
import * as cartSvc from './cart.js';
import * as orders from './orders.js';
import { commerceSettings, bookingSettings } from './settings.js';
import {
  paymentByReference,
  settlePayment,
  demoPaymentsAllowed,
  pendingPaymentFor,
  reconcilePayment,
  chargingAccount,
} from '../payments/service.js';
import { transferAvailable } from '../payments/transfer.js';
import { availability } from '../bookings/availability.js';
import * as bookings from '../bookings/service.js';
import { bookingIcs } from '../bookings/ics.js';
import { formatTime, formatDay, formatWhen, todayIn, addDays } from '../bookings/time.js';
import { catalogCsv } from './wa-catalog.js';
import { orderDownloads, sendDownload } from './downloads.js';
import { logoUrl, storeBot } from './storefront.js';
import * as productReviewSvc from './reviews.js';
import { cleanTable, closedText, kitchenOf, kitchenStatus, readyText } from './kitchen.js';

/**
 * Puts `rating` ({ average, count }, D-200) and `view` (what the store cards show, D-202) on hydrated
 * products, from their db rows.
 */
async function withRatings(rows, products) {
  const map = await productReviewSvc.ratingsFor(rows.map((r) => r.id));
  const byPublic = new Map(rows.map((r) => [r.public_id, r]));
  for (const p of products) {
    const row = byPublic.get(p.id);
    p.rating = row ? (map.get(Number(row.id)) ?? null) : null;
    p.view = cardView(p, row);
  }
  return products;
}

/** Price, old price, discount and stock wording for a store card or product page (D-202). */
export function cardView(p, row) {
  const prices = p.variants.length ? p.variants.map((v) => v.price) : [p.price];
  const min = Math.min(...prices);
  const was = p.compareAt && p.compareAt > min ? p.compareAt : null;
  return {
    min,
    priceLabel: `${new Set(prices).size > 1 ? 'from ' : ''}${formatMoney(min, p.currency)}`,
    onRequest: p.action === 'enquire' && !p.price && !p.variants.length,
    was: was ? formatMoney(was, p.currency) : null,
    off: was ? Math.round(((was - min) / was) * 100) : 0,
    save: was ? formatMoney(was - min, p.currency) : null,
    left: p.trackStock && p.stockTotal > 0 && p.stockTotal <= 5 ? p.stockTotal : null,
    created: row?.created_at ? new Date(row.created_at).getTime() : 0,
  };
}

/** Categories that have something on the store (for the header menu on product pages). */
async function storeCategories(ws) {
  const store = commerceSettings(ws).store;
  const rows = await db('product_categories as c')
    .join('products as p', 'p.category_id', 'c.id')
    .where({ 'c.workspace_id': ws.id, 'p.status': 'active' })
    .whereNull('p.deleted_at')
    .modify((q) => store.setupAt && q.whereNotNull('p.store_listed_at'))
    .distinct('c.public_id', 'c.name')
    .orderBy('c.name');
  return rows.map((r) => ({ id: r.public_id, name: r.name }));
}

/** What the store can promise shoppers: delivery, pickup, pay on delivery (D-202). */
function storeFacts(ws) {
  const s = commerceSettings(ws);
  return {
    delivery: Boolean(s.delivery),
    pickup: s.pickup?.enabled ? s.pickup.address || 'Pickup available' : null,
    payOnDelivery: Boolean(s.payOnDelivery),
  };
}

const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));
const byIp = (name, limit, windowSec) =>
  rateLimit({
    name,
    limit,
    windowSec,
    key: (req) => `${req.ip}:${req.params.slug ?? req.params.token ?? ''}`,
  });
const jsonBody = express.json({ limit: '50kb' });
const form = express.urlencoded({ extended: false, limit: '10kb' });

async function workspaceBySlug(slug) {
  if (!/^[a-z0-9-]{2,80}$/.test(String(slug))) return null;
  const ws = await db('workspaces').where({ slug }).whereNull('deleted_at').first();
  if (!ws || ws.status === 'suspended' || parse(ws.settings).system) return null;
  return ws;
}

/**
 * Where "Ask about this" and "Book now" go on store pages (D-199): the business's WhatsApp number
 * (else its chat), and the booking page when it is switched on.
 */
async function storeLinks(ws) {
  const wa = await db('channels')
    .where({ workspace_id: ws.id, type: 'whatsapp', status: 'active' })
    .whereNotNull('address')
    .first('address');
  const b = bookingSettings(ws);
  return {
    base: `${env.APP_URL}/s/${ws.slug}`,
    wa: wa ? String(wa.address).replace(/\D/g, '') || null : null,
    bookUrl: b.enabled && b.pageEnabled ? `/book/${ws.slug}` : null,
  };
}

/**
 * "You may also like" (D-199): up to 4 other products on the store, same category first, in-stock
 * before sold out, newest first. Tokens/airtime are left out (they're not browsed like goods).
 */
export async function relatedProducts(ws, row, limit = 4) {
  const store = commerceSettings(ws).store;
  const base = () =>
    db('products')
      .where({ workspace_id: ws.id, status: 'active' })
      .whereNot('id', row.id)
      .whereNot('kind', 'utility')
      .whereNull('deleted_at')
      .modify((q) => store.setupAt && q.whereNotNull('store_listed_at'))
      .orderBy([
        { column: 'updated_at', order: 'desc' },
        { column: 'id', order: 'desc' },
      ]);
  const same = row.category_id ? await base().where('category_id', row.category_id).limit(12) : [];
  const others =
    same.length < 12
      ? await base()
          .whereNotIn('id', same.map((r) => r.id).concat(0))
          .limit(12)
      : [];
  const products = await withRatings(
    [...same, ...others],
    await catalog.hydrate([...same, ...others]),
  );
  // Stable sort: same category stays ahead; in-stock beats sold out inside each group.
  const sameIds = new Set(same.map((r) => r.public_id));
  return products
    .map((p, i) => ({ p, i }))
    .sort(
      (a, b) =>
        Number(sameIds.has(b.p.id)) - Number(sameIds.has(a.p.id)) ||
        Number(b.p.inStock) - Number(a.p.inStock) ||
        a.i - b.i,
    )
    .slice(0, limit)
    .map((x) => x.p);
}

/** Words typed in the store search, as safe LIKE patterns. */
function searchTerms(q) {
  return String(q ?? '')
    .toLowerCase()
    .replace(/[%_\\]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1)
    .slice(0, 6);
}

export async function brand(ws) {
  const store = commerceSettings(ws).store; // D-198: the store's own name, colour, logo and assistant
  const bot = store.setupAt
    ? await storeBot(ws, store)
    : await db('bots').where({ workspace_id: ws.id }).whereNull('deleted_at').orderBy('id').first();
  const color = (store.setupAt && store.color) || parse(bot?.widget).color || '#4f46e5';
  const branding = await getSetting('branding');
  return {
    color,
    business: (store.setupAt && store.name) || ws.name,
    logo: store.setupAt ? logoUrl(store) : null,
    chatUrl: bot ? `/c/${bot.slug}` : null,
    // The assigned assistant chats right on the store pages (only once the store is set up).
    botKey: store.setupAt && bot ? bot.public_id : null,
    branding,
    currency: ws.currency,
  };
}

/** Which ways to pay this business offers: card/bank app (a gateway) and/or bank transfer (D-114). */
async function payOptions(ws) {
  return {
    gatewayOn: Boolean(await chargingAccount(ws.id)),
    transferOn: transferAvailable(ws),
  };
}

/** JSON error handler for the page APIs. */
const api = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    const status = err instanceof AppError ? err.status : err.name === 'ZodError' ? 422 : 500;
    if (status === 500) req.log?.error?.({ err }, 'store api failed');
    res.status(status).json({
      error: {
        code: err.code ?? (err.name === 'ZodError' ? 'VALIDATION_FAILED' : 'INTERNAL'),
        message:
          status === 500
            ? 'Something went wrong. Please try again.'
            : err.name === 'ZodError'
              ? (err.issues?.[0]?.message ?? 'Check your details')
              : err.message,
        details:
          err.details ??
          (err.name === 'ZodError'
            ? { fields: Object.fromEntries(err.issues.map((i) => [i.path.join('.'), i.message])) }
            : undefined),
      },
    });
  }
};

const cartView = async (ws, cart, opts) => {
  const t = await cartSvc.totals(ws, cart, opts);
  return { token: cart.token, status: cart.status, ...t };
};

const checkoutSchema = z.object({
  name: z.string().trim().min(2, 'Your name, please').max(160),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9 ()-]{7,20}$/, 'A phone number we can reach you on'),
  email: z.union([z.email('Check the email address'), z.literal('')]).optional(),
  fulfilment: z.enum(['delivery', 'pickup', 'table']).default('delivery'),
  table: z.string().trim().max(20).nullish(),
  zoneId: z.string().max(26).nullish(),
  address: z.string().trim().max(500).nullish(),
  note: z.string().trim().max(1000).nullish(),
  payOnDelivery: z.boolean().default(false),
  payWith: z.enum(['checkout', 'transfer']).default('checkout'),
});

/** D-221: the table this guest is ordering from (QR link) and whether the kitchen is closed. */
function kitchenView(ws, tableParam) {
  const k = kitchenOf(ws);
  const st = kitchenStatus(ws);
  return {
    table: k.dineIn.enabled ? cleanTable(tableParam) : null,
    kitchenClosed: st.open ? null : closedText(ws, st),
    readyEta: readyText(ws, 'pickup'),
  };
}

export function registerStorePages(router) {
  // ---------------- WhatsApp / Meta catalogue feed (D-143) ----------------
  router.get('/s/:slug/catalog.csv', async (req, res, next) => {
    try {
      const ws = await workspaceBySlug(req.params.slug);
      if (!ws || !commerceSettings(ws).enabled) return next();
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Cache-Control', 'public, max-age=600');
      res.send(await catalogCsv(ws));
    } catch (err) {
      next(err);
    }
  });

  // ---------------- shop ----------------
  router.get('/s/:slug', async (req, res, next) => {
    const ws = await workspaceBySlug(req.params.slug);
    if (!ws || !commerceSettings(ws).enabled || !commerceSettings(ws).shopEnabled) return next();
    const store = commerceSettings(ws).store;
    if (store.setupAt && store.offline)
      return res.render('pages/shop', {
        ...(await brand(ws)),
        botKey: null,
        title: store.name || ws.name,
        description: null,
        tagline: '',
        about: '',
        closed: true,
        facts: storeFacts(ws),
        q: '',
        links: await storeLinks(ws),
        slug: ws.slug,
        products: [],
        categories: [],
        canonical: `${env.APP_URL}/s/${ws.slug}`,
      });
    const rows = await db('products')
      .where({ workspace_id: ws.id, status: 'active' })
      .whereNull('deleted_at')
      .modify((q) => store.setupAt && q.whereNotNull('store_listed_at'))
      .modify((q) => {
        for (const w of searchTerms(req.query.q))
          q.where((x) =>
            x
              .whereRaw('LOWER(name) LIKE ?', [`%${w}%`])
              .orWhereRaw('LOWER(description) LIKE ?', [`%${w}%`]),
          );
      })
      .orderBy('name')
      .limit(300);
    const products = await withRatings(rows, await catalog.hydrate(rows));
    const categories = [
      ...new Map(
        products.filter((p) => p.category).map((p) => [p.category.id, p.category]),
      ).values(),
    ];
    res.render('pages/shop', {
      ...(await brand(ws)),
      title: store.setupAt
        ? `${store.name || ws.name}${store.tagline ? ` · ${store.tagline}` : ''}`
        : `${ws.name}: shop`,
      description: store.setupAt ? store.about || store.tagline : null,
      tagline: store.setupAt ? store.tagline : '',
      about: store.setupAt ? store.about : '',
      slug: ws.slug,
      products,
      categories,
      ...kitchenView(ws, req.query.table),
      facts: storeFacts(ws),
      q: String(req.query.q ?? '').slice(0, 80),
      links: await storeLinks(ws),
      canonical: `${env.APP_URL}/s/${ws.slug}`,
    });
  });

  // One product's own page (full description, every photo, details): the link to use in ads.
  router.get('/s/:slug/p/:productId', async (req, res, next) => {
    const ws = await workspaceBySlug(req.params.slug);
    if (!ws || !commerceSettings(ws).enabled || !commerceSettings(ws).shopEnabled) return next();
    const store = commerceSettings(ws).store;
    if (store.setupAt && store.offline) return res.redirect(`/s/${ws.slug}`);
    const row = await db('products')
      .where({ workspace_id: ws.id, public_id: String(req.params.productId), status: 'active' })
      .whereNull('deleted_at')
      .modify((q) => store.setupAt && q.whereNotNull('store_listed_at'))
      .first();
    if (!row) return next();
    const [p] = await withRatings([row], await catalog.hydrate([row]));
    res.render('pages/product', {
      ...(await brand(ws)),
      title: `${p.name} · ${store.setupAt ? store.name || ws.name : ws.name}`,
      description: p.description ? p.description.slice(0, 200) : store.tagline || null,
      ogImage: p.images[0]?.startsWith('/')
        ? `${env.APP_URL}${p.images[0]}`
        : (p.images[0] ?? null),
      slug: ws.slug,
      p,
      related: await relatedProducts(ws, row, 8),
      categories: await storeCategories(ws),
      facts: storeFacts(ws),
      reviews: productReviewSvc.reviewSettings(ws).enabled
        ? await productReviewSvc.productReviews(row.id)
        : null,
      links: await storeLinks(ws),
      canonical: `${env.APP_URL}/s/${ws.slug}/p/${p.id}`,
    });
  });

  router.post(
    '/s/:slug/api/cart',
    byIp('shop-cart', 30, 600),
    api(async (req, res) => {
      const ws = await workspaceBySlug(req.params.slug);
      if (!ws) throw notFound('Shop');
      const cart = await cartSvc.createCart(ws.id, { channel: 'shop' });
      res.status(201).json(await cartView(ws, cart));
    }),
  );

  async function shopCart(req) {
    const ws = await workspaceBySlug(req.params.slug);
    if (!ws) throw notFound('Shop');
    const cart = await cartSvc.cartByToken(req.params.token);
    if (cart.workspace_id !== ws.id) throw notFound('Cart');
    return { ws, cart };
  }

  router.get(
    '/s/:slug/api/cart/:token',
    byIp('shop-read', 240, 60),
    api(async (req, res) => {
      const { ws, cart } = await shopCart(req);
      res.json(
        await cartView(ws, cart, {
          // Dine-in (D-221) is priced like pickup: no delivery fee.
          fulfilment: ['pickup', 'table'].includes(req.query.fulfilment) ? 'pickup' : 'delivery',
          zoneId: req.query.zone || null,
        }),
      );
    }),
  );

  router.post(
    '/s/:slug/api/cart/:token/items',
    byIp('shop-write', 120, 60),
    jsonBody,
    api(async (req, res) => {
      const { ws, cart } = await shopCart(req);
      const b = z
        .object({
          productId: z.string().max(26),
          variantId: z.string().max(26).nullish(),
          qty: z.number().int().min(0).max(999),
          add: z.boolean().default(false),
          key: z.string().max(20).nullish(),
          inputs: z
            .object({
              account: z.string().trim().max(40).nullish(),
              meterType: z.enum(['prepaid', 'postpaid']).nullish(),
              amount: z.number().int().min(0).max(1e12).nullish(),
            })
            .nullish(),
        })
        .parse(req.body ?? {});
      res.json(await cartView(ws, await cartSvc.setItem(cart, b)));
    }),
  );

  router.post(
    '/s/:slug/api/cart/:token/coupon',
    byIp('shop-coupon', 20, 600),
    jsonBody,
    api(async (req, res) => {
      const { ws, cart } = await shopCart(req);
      const code = z.object({ code: z.string().trim().max(40) }).parse(req.body ?? {}).code;
      res.json(await cartView(ws, await cartSvc.applyCoupon(cart, code || null)));
    }),
  );

  router.post(
    '/s/:slug/api/cart/:token/checkout',
    byIp('shop-checkout', 10, 600),
    jsonBody,
    api(async (req, res) => {
      const { ws, cart } = await shopCart(req);
      const b = checkoutSchema.parse(req.body ?? {});
      const order = await orders.placeOrder(
        ws,
        cart,
        { ...b, email: b.email || null },
        { channel: cart.channel === 'shop' ? 'shop' : (cart.channel ?? 'shop') },
      );
      if (order.payment_status !== 'unpaid' || Number(order.total) === 0)
        return res.json({ redirect: orders.orderUrl(order) });
      try {
        const payment = await orders.orderPayment(ws, order, { method: b.payWith });
        res.json({ redirect: payment.checkout_url });
      } catch (err) {
        // No gateway: the order still stands; the business will send a payment link.
        if (err.code === 'NO_PAYMENTS') return res.json({ redirect: orders.orderUrl(order) });
        throw err;
      }
    }),
  );

  router.get('/s/:slug/checkout/:token', async (req, res, next) => {
    const ws = await workspaceBySlug(req.params.slug);
    if (!ws) return next();
    const cart = await db('carts')
      .where({ token: String(req.params.token), workspace_id: ws.id })
      .first();
    if (!cart) return next();
    if (cart.status === 'ordered') {
      const o = await db('orders').where({ cart_id: cart.id }).first();
      if (o) return res.redirect(orders.orderUrl(o));
    }
    const s = commerceSettings(ws);
    const zones = await db('delivery_zones')
      .where({ workspace_id: ws.id, active: true })
      .orderBy(['sort', 'name']);
    const contact = cart.contact_id
      ? await db('contacts').where({ id: cart.contact_id }).first('name', 'phone_e164', 'email')
      : null;
    res.render('pages/checkout', {
      ...(await brand(ws)),
      ...kitchenView(ws, req.query.table),
      title: `Checkout · ${ws.name}`,
      slug: ws.slug,
      token: cart.token,
      settings: s,
      zones: zones.map((z_) => ({
        id: z_.public_id,
        name: z_.name,
        fee: formatMoney(z_.fee, ws.currency),
        eta: z_.eta,
        freeOver: z_.free_over != null ? formatMoney(z_.free_over, ws.currency) : null,
      })),
      prefill: {
        name: contact?.name ?? '',
        phone: contact?.phone_e164 ?? '',
        email: contact?.email ?? '',
      },
      demoPayments:
        demoPaymentsAllowed() &&
        !(await db('payment_accounts')
          .where({ workspace_id: ws.id, status: 'active' })
          .first('id')),
      ...(await payOptions(ws)),
    });
  });

  // ---------------- order status ----------------
  // Gateways send the customer back with their own query (Paystack `reference`/`trxref`, Flutterwave
  // `tx_ref`, Stripe `session_id`); our demo gateway and links use `paid=1` (D-159).
  const backFromGateway = (q) =>
    q.paid === '1' ||
    ['reference', 'trxref', 'tx_ref', 'transaction_id', 'session_id'].some((k) => q[k]);

  async function orderByToken(token) {
    const o = await db('orders')
      .where({ token: String(token) })
      .first();
    if (!o) return null;
    return { o, ws: await db('workspaces').where({ id: o.workspace_id }).first() };
  }

  router.get('/o/:token', async (req, res, next) => {
    let found = await orderByToken(req.params.token);
    if (!found) return next();
    // Back from the gateway (or just checking): confirm a pending payment with the gateway now,
    // instead of waiting for its webhook.
    if (found.o.payment_status !== 'paid') {
      const pending = await pendingPaymentFor({ orderId: found.o.id });
      if (pending && (await reconcilePayment(pending)).status === 'succeeded')
        found = await orderByToken(req.params.token);
    }
    const { o, ws } = found;
    const detail = await orders.orderDetail(o);
    const steps =
      o.fulfilment === 'pickup' || o.fulfilment === 'table'
        ? ['paid', 'processing', 'ready', 'completed']
        : o.fulfilment === 'delivery'
          ? ['paid', 'processing', 'out_for_delivery', 'completed']
          : ['paid', 'completed'];
    res.render('pages/order', {
      ...(await brand(ws)),
      title: `Order #${o.number} · ${ws.name}`,
      order: detail,
      steps: steps.map((s) => ({ key: s, label: orders.STATUS_LABEL[s] })),
      reached: steps.indexOf(
        o.status === 'pending_payment'
          ? ''
          : o.status === 'paid' && o.payment_status === 'paid'
            ? 'paid'
            : o.status,
      ),
      canPay:
        o.payment_status === 'unpaid' &&
        !['cancelled', 'refunded'].includes(o.status) &&
        Number(o.total) > 0,
      token: o.token,
      ...(await payOptions(ws)),
      pickup: commerceSettings(ws).pickup,
      justPaid: backFromGateway(req.query),
      downloads: await orderDownloads(o),
      reviewItems: productReviewSvc.canReview(ws, o)
        ? await productReviewSvc.reviewableItems(o)
        : [],
      reviewed:
        req.query.reviewed === '1' ? 'ok' : req.query.reviewed === 'pending' ? 'pending' : null,
      reviewError:
        typeof req.query.reviewError === 'string' ? req.query.reviewError.slice(0, 120) : null,
    });
  });

  // D-200: the buyer rates a product from their order (form post; the order token is the key).
  router.post(
    '/o/:token/review',
    byIp('order-review', 20, 600),
    express.urlencoded({ extended: false, limit: '10kb' }),
    async (req, res, next) => {
      const found = await orderByToken(req.params.token);
      if (!found) return next();
      const back = `/o/${encodeURIComponent(req.params.token)}`;
      try {
        const r = await productReviewSvc.submitReview(found.ws, found.o, req.body ?? {});
        res.redirect(303, `${back}?reviewed=${r.status === 'pending' ? 'pending' : '1'}#review`);
      } catch (err) {
        const msg = err instanceof z.ZodError ? 'Please choose 1 to 5 stars.' : err.message;
        res.redirect(303, `${back}?reviewError=${encodeURIComponent(msg)}#review`);
      }
    },
  );

  // D-197: an eBook / audiobook the buyer paid for.
  router.get(
    '/o/:token/download/:itemId',
    byIp('order-download', 30, 600),
    async (req, res, next) => {
      const found = await orderByToken(req.params.token);
      if (!found || !/^\d+$/.test(req.params.itemId)) return next();
      try {
        await sendDownload(res, found.o, req.params.itemId);
      } catch (err) {
        res
          .status(err.status ?? 500)
          .type('text/plain')
          .send(err.message);
      }
    },
  );

  router.post('/o/:token/pay', byIp('order-pay', 10, 600), async (req, res, next) => {
    const found = await orderByToken(req.params.token);
    if (!found) return next();
    try {
      const method = req.query.method === 'transfer' ? 'transfer' : null;
      const p = await orders.orderPayment(found.ws, found.o, { method });
      res.redirect(303, p.checkout_url);
    } catch (err) {
      res.redirect(303, `${orders.orderUrl(found.o)}?error=${encodeURIComponent(err.message)}`);
    }
  });

  // The receipt image for a delivered airtime/data/token line (the same one sent in the chat, D-148).
  router.get('/o/:token/receipt/:n.jpg', byIp('order-pdf', 30, 600), async (req, res, next) => {
    const found = await orderByToken(req.params.token);
    if (!found) return next();
    const items = await db('order_items').where({ order_id: found.o.id }).orderBy('id');
    const item = items[Number(req.params.n) - 1];
    if (!item || item.fulfil_status !== 'delivered' || !item.details) return next();
    const { receiptImage } = await import('./utility-receipt.js');
    const delivery =
      typeof item.delivery === 'string' ? JSON.parse(item.delivery) : (item.delivery ?? {});
    const jpg = await receiptImage({ ws: found.ws, order: found.o, item, delivery });
    res
      .set('content-type', 'image/jpeg')
      .set(
        'content-disposition',
        `inline; filename="receipt-${found.o.number}-${req.params.n}.jpg"`,
      )
      .set('cache-control', 'private, max-age=300')
      .send(jpg);
  });

  router.get('/o/:token/receipt.pdf', byIp('order-pdf', 30, 600), async (req, res, next) => {
    const found = await orderByToken(req.params.token);
    if (!found) return next();
    const pdf = await orders.receiptPdf(found.ws, found.o);
    res
      .set('content-type', 'application/pdf')
      .set('content-disposition', `inline; filename="order-${found.o.number}.pdf"`)
      .send(pdf);
  });

  // ---------------- demo payment gateway ----------------
  async function demoPayment(reference) {
    const p = await paymentByReference(reference).catch(() => null);
    if (!p || p.provider !== 'demo') return null;
    const ws = await db('workspaces').where({ id: p.workspace_id }).first();
    let back;
    let what;
    if (p.order_id) {
      const o = await db('orders').where({ id: p.order_id }).first();
      back = orders.orderUrl(o);
      what = `Order #${o.number}`;
    } else if (p.document_id) {
      const doc = await db('sales_documents').where({ id: p.document_id }).first();
      const { docUrl, docNumber } = await import('../invoicing/service.js');
      back = docUrl(doc);
      what = `Invoice ${docNumber(doc)}`;
    } else {
      const b = await db('bookings').where({ id: p.booking_id }).first();
      const s = await db('services').where({ id: b.service_id }).first('name');
      back = bookings.manageUrl(b);
      what = `Deposit: ${s.name}`;
    }
    return { p, ws, back, what };
  }

  router.get('/pay/demo/:reference', async (req, res, next) => {
    const d = await demoPayment(req.params.reference);
    if (!d) return next();
    res.render('pages/pay-demo', {
      ...(await brand(d.ws)),
      title: `Pay ${d.ws.name}`,
      amount: formatMoney(d.p.amount, d.p.currency),
      what: d.what,
      reference: d.p.reference,
      status: d.p.status,
      back: d.back,
    });
  });

  router.post('/pay/demo/:reference', byIp('demo-pay', 20, 600), form, async (req, res, next) => {
    const d = await demoPayment(req.params.reference);
    if (!d || !demoPaymentsAllowed()) return next();
    if (d.p.status === 'pending') {
      const ok = req.body?.action === 'pay';
      await settlePayment(
        d.p,
        { status: ok ? 'succeeded' : 'failed', raw: { demo: true } },
        { verified: true },
      );
    }
    res.redirect(
      303,
      `${d.back}${d.back.includes('?') ? '&' : '?'}paid=${req.body?.action === 'pay' ? '1' : '0'}`,
    );
  });

  // ---------------- booking page ----------------
  router.get('/book/:slug', async (req, res, next) => {
    const ws = await workspaceBySlug(req.params.slug);
    if (!ws) return next();
    const s = bookingSettings(ws);
    if (!s.enabled || !s.pageEnabled) return next();
    const services = await db('services')
      .where({ workspace_id: ws.id, status: 'active' })
      .orderBy(['sort', 'name']);
    const staff = await db('staff').where({ workspace_id: ws.id, active: true }).orderBy('name');
    const links = await db('service_staff').whereIn(
      'service_id',
      services.map((x) => x.id).concat(0),
    );
    res.render('pages/book', {
      ...(await brand(ws)),
      title: `Book with ${ws.name}`,
      slug: ws.slug,
      intro: s.intro,
      timezone: ws.timezone || 'UTC',
      services: services.map((x) => ({
        ...bookings.serializeService(x),
        staff: staff
          .filter((m) => links.some((l) => l.service_id === x.id && l.staff_id === m.id))
          .map((m) => ({ id: m.public_id, name: m.name })),
      })),
      preselect: { service: String(req.query.service ?? ''), date: String(req.query.date ?? '') },
      today: todayIn(ws.timezone || 'UTC'),
    });
  });

  router.get(
    '/book/:slug/api/slots',
    byIp('book-slots', 240, 60),
    api(async (req, res) => {
      const ws = await workspaceBySlug(req.params.slug);
      if (!ws) throw notFound('Business');
      const q = z
        .object({
          service: z.string().max(26),
          from: z.iso.date().optional(),
          staff: z.string().max(26).optional(),
          exclude: z.string().max(48).optional(),
        })
        .parse(req.query);
      const service = await db('services')
        .where({ workspace_id: ws.id, public_id: q.service })
        .whereNot('status', 'archived')
        .first();
      if (!service) throw notFound('Service');
      const staff = q.staff
        ? await db('staff').where({ workspace_id: ws.id, public_id: q.staff }).first()
        : null;
      const exclude = q.exclude
        ? await db('bookings').where({ token: q.exclude, workspace_id: ws.id }).first('id')
        : null;
      const tz = ws.timezone || 'UTC';
      const from = q.from && q.from >= todayIn(tz) ? q.from : todayIn(tz);
      const days = await availability(ws, service, {
        from,
        days: 7,
        staffId: staff?.id ?? null,
        excludeBookingId: exclude?.id ?? null,
      });
      res.json({
        timezone: tz,
        from,
        next: addDays(from, 7),
        days: days.map((d) => ({
          date: d.date,
          label: formatDay(d.date),
          slots: d.slots.map((x) => ({
            start: x.start.toISOString(),
            label: formatTime(x.start, tz),
          })),
        })),
      });
    }),
  );

  router.post(
    '/book/:slug/api/book',
    byIp('book-create', 10, 600),
    jsonBody,
    api(async (req, res) => {
      const ws = await workspaceBySlug(req.params.slug);
      if (!ws) throw notFound('Business');
      const b = z
        .object({
          serviceId: z.string().max(26),
          staffId: z.string().max(26).nullish(),
          start: z.iso.datetime(),
          name: z.string().trim().min(2, 'Your name, please').max(160),
          phone: z
            .string()
            .trim()
            .regex(/^\+?[0-9 ()-]{7,20}$/, 'A phone number we can reach you on'),
          email: z.union([z.email('Check the email address'), z.literal('')]).optional(),
          notes: z.string().trim().max(1000).nullish(),
        })
        .parse(req.body ?? {});
      const service = await db('services')
        .where({ workspace_id: ws.id, public_id: b.serviceId, status: 'active' })
        .first();
      if (!service) throw notFound('Service');
      const staff = b.staffId
        ? await db('staff').where({ workspace_id: ws.id, public_id: b.staffId }).first()
        : null;
      const { booking, payment } = await bookings.createBooking(ws, {
        service,
        staffId: staff?.id ?? null,
        start: new Date(b.start),
        customer: { name: b.name, phone: b.phone, email: b.email || null },
        notes: b.notes,
        channel: 'page',
      });
      res.status(201).json({ redirect: payment?.checkout_url ?? bookings.manageUrl(booking) });
    }),
  );

  // ---------------- manage booking ----------------
  async function bookingByToken(token) {
    const b = await db('bookings')
      .where({ token: String(token).replace(/\.ics$/, '') })
      .first();
    if (!b) return null;
    const ws = await db('workspaces').where({ id: b.workspace_id }).first();
    const service = await db('services').where({ id: b.service_id }).first();
    const staff = b.staff_id ? await db('staff').where({ id: b.staff_id }).first() : null;
    return { b, ws, service, staff };
  }

  router.get('/b/:token', async (req, res, next) => {
    let found = await bookingByToken(req.params.token);
    if (!found) return next();
    if (String(req.params.token).endsWith('.ics')) {
      res
        .set('content-type', 'text/calendar; charset=utf-8')
        .set('content-disposition', `attachment; filename="booking.ics"`);
      return res.send(
        bookingIcs({
          booking: found.b,
          service: found.service,
          business: found.ws.name,
          staffName: found.staff?.name,
          manageUrl: bookings.manageUrl(found.b),
          host: new URL(env.APP_URL).host,
        }),
      );
    }
    if (found.b.status === 'pending_deposit') {
      const p = await pendingPaymentFor({ bookingId: found.b.id });
      if (p && (await reconcilePayment(p)).status === 'succeeded')
        found = await bookingByToken(req.params.token);
    }
    const { b, ws, service, staff } = found;
    const s = bookingSettings(ws);
    const tz = ws.timezone || 'UTC';
    const upcoming =
      ['confirmed', 'pending_deposit'].includes(b.status) && new Date(b.starts_at) > new Date();
    const lateLimit = new Date(b.starts_at).getTime() - Date.now() < s.cancelUntilHours * 3600_000;
    const pending =
      b.status === 'pending_deposit'
        ? await db('payments')
            .where({ booking_id: b.id, status: 'pending' })
            .orderBy('id', 'desc')
            .first()
        : null;
    res.render('pages/booking', {
      ...(await brand(ws)),
      title: `${service.name} · ${ws.name}`,
      booking: {
        token: b.token,
        status: b.status,
        statusLabel: bookings.STATUS_LABEL[b.status],
        when: formatWhen(new Date(b.starts_at), tz, 'en-GB'),
        timezone: tz,
        service: service.name,
        serviceId: service.public_id,
        duration: service.duration_min,
        location: service.location,
        staff: staff?.name ?? null,
        name: b.customer_name,
        deposit: Number(b.deposit) ? formatMoney(b.deposit, b.currency) : null,
        depositStatus: b.deposit_status,
        payUrl: pending?.checkout_url ?? null,
        holdUntil: b.hold_expires_at ? formatTime(new Date(b.hold_expires_at), tz) : null,
        cancelReason: b.cancel_reason,
      },
      slug: ws.slug,
      canChange: upcoming && !lateLimit,
      canReschedule: upcoming && !lateLimit && s.allowReschedule && b.status === 'confirmed',
      cancelUntilHours: s.cancelUntilHours,
      justPaid: backFromGateway(req.query),
      error: req.query.error ? String(req.query.error).slice(0, 200) : null,
      today: todayIn(tz),
    });
  });

  router.post('/b/:token/cancel', byIp('book-cancel', 10, 600), form, async (req, res, next) => {
    const found = await bookingByToken(req.params.token);
    if (!found) return next();
    try {
      await bookings.cancelBooking(found.ws, found.b, { by: 'customer' });
      res.redirect(303, bookings.manageUrl(found.b));
    } catch (err) {
      res.redirect(303, `${bookings.manageUrl(found.b)}?error=${encodeURIComponent(err.message)}`);
    }
  });

  router.post(
    '/b/:token/reschedule',
    byIp('book-move', 10, 600),
    jsonBody,
    api(async (req, res) => {
      const found = await bookingByToken(req.params.token);
      if (!found) throw notFound('Booking');
      const { start } = z.object({ start: z.iso.datetime() }).parse(req.body ?? {});
      await bookings.rescheduleBooking(found.ws, found.b, new Date(start), { by: 'customer' });
      res.json({ redirect: bookings.manageUrl(found.b) });
    }),
  );
}
