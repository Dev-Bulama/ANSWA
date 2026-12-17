/**
 * WooCommerce store sync (D-163): copy a WordPress shop's products (with variants, prices, stock,
 * pictures, categories), customers and order history into the business's catalogue, Orders and
 * Contacts, then keep them up to date.
 *
 * - Connection: an `integrations` row (provider 'woocommerce'; config {url, autoSync, counts, sync},
 *   encrypted {key, secret, queryAuth}). One click: `connectLink()` opens WooCommerce's own Approve
 *   screen, which posts read-only keys to `/webhooks/woocommerce/callback` (`finishCallback`). Or the
 *   owner pastes keys (`connectKeys`). Demo Mode: keys `ck_demo` read a pretend store.
 * - Sync: job `commerce.store.sync` runs in steps (products → customers → orders), saves where it got
 *   to in `config.sync` and re-queues itself before the job time limit, so big stores finish. Later
 *   syncs only ask for products and orders changed since the last one (`modified_after`).
 * - Rows remember their source (`external_source`/`external_id`), so a sync updates, never duplicates.
 *   A product already in the catalogue with the same name is adopted rather than copied.
 * - History is history: imported orders and contacts are written directly and emit no events, so no
 *   receipts, token deliveries, review requests, campaign triggers or "new lead" calls fire for them.
 *   Imported contacts get the "WooCommerce" tag; no marketing consent is assumed.
 * - Job `commerce.stores.tick` (scheduler) queues a sync for stores with auto-sync on every 3 hours.
 */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { scoped } from '../../lib/tenantRepo.js';
import { encrypt, decrypt, hmac, safeEqual } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { normalizePhone } from '../../lib/phone.js';
import { logger } from '../../lib/logger.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { brandName } from '../platform/settings.service.js';
import {
  wooClient,
  resolveStore,
  authorizeUrl,
  isDemoKey,
  DEMO_KEY,
  PER_PAGE,
} from '../../adapters/stores/woocommerce.js';
import { saveProduct } from './catalog.js';
import { newToken } from './cart.js';

export const PROVIDER = 'woocommerce';
export const STORE_TAG = 'WooCommerce';
/** Most rows one sync copies (per kind); a later sync carries on from where this one stopped. */
export const LIMITS = { products: 5000, customers: 20000, orders: 20000 };
const STEPS = ['products', 'customers', 'orders'];
const AUTO_SYNC_HOURS = 3;
/** Stop starting new pages after this long: the job re-queues itself (job time limit is 10 min). */
let stepBudgetMs = 4 * 60e3;
export const setStepBudget = (ms) => {
  stepBudgetMs = ms ?? 4 * 60e3;
};

const demoAllowed = () => env.DEMO_MODE !== 'off';
const json = (v, d = {}) => (v == null ? d : typeof v === 'string' ? JSON.parse(v) : v);
const appUrl = () => env.APP_URL.replace(/\/$/, '');
export const callbackUrl = () => `${appUrl()}/webhooks/woocommerce/callback`;

// ---------------- connection ----------------

const row = (wsId) => db('integrations').where({ workspace_id: wsId, provider: PROVIDER }).first();
const credsOf = (r) => (r?.credentials_enc ? JSON.parse(decrypt(r.credentials_enc)) : null);

export async function storeStatus(wsId) {
  const r = await row(wsId);
  const cfg = json(r?.config);
  const connected = Boolean(r && r.status !== 'disconnected' && r.credentials_enc);
  return {
    connected,
    status: r?.status ?? null,
    url: cfg.url ?? null,
    demo: connected && isDemoKey(credsOf(r)?.key),
    autoSync: cfg.autoSync !== false,
    lastError: r?.last_error ?? null,
    lastSyncedAt: r?.last_synced_at ?? null,
    counts: cfg.counts ?? { products: 0, customers: 0, orders: 0 },
    syncing: Boolean(cfg.sync?.running),
    step: cfg.sync?.running ? cfg.sync.step : null,
    demoAvailable: demoAllowed(),
    callbackHttps: callbackUrl().startsWith('https://'),
  };
}

async function patchConfig(id, fn, extra = {}) {
  const r = await db('integrations').where({ id }).first('config');
  const cfg = fn(json(r?.config));
  await db('integrations')
    .where({ id })
    .update({ config: JSON.stringify(cfg), ...extra });
  return cfg;
}

/** Save (or replace) the store connection and start the first full sync. */
export async function saveConnection(wsId, { url, key, secret, queryAuth = false, via }) {
  const existing = await row(wsId);
  const prev = json(existing?.config);
  const sameStore = prev.url === url;
  const data = {
    status: 'connected',
    last_error: null,
    credentials_enc: encrypt(JSON.stringify({ key, secret, queryAuth })),
    config: JSON.stringify({
      url,
      via,
      autoSync: prev.autoSync ?? true,
      counts: sameStore ? (prev.counts ?? {}) : {},
      sync: { running: true, step: 'products', page: 1, full: true, at: Date.now() },
    }),
  };
  if (!sameStore) data.last_synced_at = null;
  let id = existing?.id;
  if (existing) await db('integrations').where({ id }).update(data);
  else [id] = await db('integrations').insert({ workspace_id: wsId, provider: PROVIDER, ...data });
  await enqueue('commerce.store.sync', { id }, { workspaceId: wsId, timeoutS: 600 });
  return storeStatus(wsId);
}

const keysSchema = z.object({
  url: z.string().trim().min(3).max(300),
  consumerKey: z.string().trim().min(3).max(100),
  consumerSecret: z.string().trim().min(3).max(100),
});

/** Paste-the-keys route: check them against the store first so mistakes show straight away. */
export async function connectKeys(ws, input) {
  if (input.demo) {
    if (!demoAllowed()) throw new AppError('DEMO_OFF', 'The demo store isn’t available.', 422);
    return saveConnection(ws.id, {
      url: 'https://demo-store.example.com',
      key: DEMO_KEY,
      secret: 'cs_demo',
      via: 'demo',
    });
  }
  const k = keysSchema.parse(input);
  if (!/^ck_/.test(k.consumerKey) || !/^cs_/.test(k.consumerSecret))
    throw new AppError(
      'VALIDATION_FAILED',
      'WooCommerce keys start with ck_ (consumer key) and cs_ (consumer secret). Copy both from WooCommerce → Settings → Advanced → REST API.',
      422,
    );
  const url = await resolveStore(k.url);
  const client = wooClient({ url, key: k.consumerKey, secret: k.consumerSecret });
  await client.check();
  return saveConnection(ws.id, {
    url,
    key: k.consumerKey,
    secret: k.consumerSecret,
    queryAuth: client.queryAuth,
    via: 'keys',
  });
}

const secretKey = () => env.SESSION_SECRET || 'dev-secret';
export function signState(payload) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + 60 * 60e3 })).toString(
    'base64url',
  );
  return `${body}.${hmac(secretKey(), body).slice(0, 43)}`;
}
export function readState(state) {
  const [body, sig] = String(state ?? '').split('.');
  if (!body || !sig || !safeEqual(sig, hmac(secretKey(), body).slice(0, 43))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return p.exp > Date.now() ? p : null;
  } catch {
    return null;
  }
}

/** The address of WooCommerce's "Approve" screen for this workspace's store. */
export async function connectLink(ws, siteUrl) {
  if (!callbackUrl().startsWith('https://'))
    throw new AppError(
      'HTTPS_REQUIRED',
      'One-click connect needs this dashboard to run on HTTPS. Paste your WooCommerce keys instead.',
      422,
    );
  const url = await resolveStore(siteUrl);
  return {
    url: authorizeUrl(url, {
      appName: await brandName(),
      state: signState({ ws: ws.id, url }),
      returnUrl: `${appUrl()}/app/w/${ws.public_id}/orders/products?store=connected`,
      callbackUrl: callbackUrl(),
    }),
    store: url,
  };
}

/** WooCommerce posts the new keys here after the owner clicks Approve. */
export async function finishCallback(body) {
  const state = readState(body?.user_id);
  if (!state) throw new AppError('INVALID_STATE', 'This connect link has expired.', 400);
  const key = String(body?.consumer_key ?? '');
  const secret = String(body?.consumer_secret ?? '');
  if (!/^ck_/.test(key) || !/^cs_/.test(secret))
    throw new AppError('VALIDATION_FAILED', 'Missing keys.', 400);
  const ws = await db('workspaces').where({ id: state.ws }).first('id');
  if (!ws) throw new AppError('NOT_FOUND', 'Workspace not found.', 404);
  // No call back to the store here: it is still waiting for this answer. The sync checks the keys.
  await saveConnection(ws.id, { url: state.url, key, secret, via: 'one_click' });
  return { ok: true };
}

export async function setAutoSync(wsId, on) {
  const r = await row(wsId);
  if (!r) throw new AppError('NOT_CONNECTED', 'Connect your store first.', 422);
  await patchConfig(r.id, (c) => ({ ...c, autoSync: Boolean(on) }));
  return storeStatus(wsId);
}

/** Start a sync now (changes since the last one, or everything with `full`). */
export async function syncNow(wsId, { full = false } = {}) {
  const r = await row(wsId);
  if (!r?.credentials_enc || r.status === 'disconnected')
    throw new AppError('NOT_CONNECTED', 'Connect your store first.', 422);
  const cfg = json(r.config);
  const stale = cfg.sync?.running && Date.now() - (cfg.sync.at ?? 0) > 20 * 60e3;
  if (!cfg.sync?.running || stale) {
    await patchConfig(r.id, (c) => ({
      ...c,
      sync: {
        running: true,
        step: 'products',
        page: 1,
        full: full || !r.last_synced_at,
        at: Date.now(),
      },
    }));
    await enqueue('commerce.store.sync', { id: r.id }, { workspaceId: wsId, timeoutS: 600 });
  }
  return storeStatus(wsId);
}

/** Forget the keys. Everything already imported stays. */
export async function disconnectStore(wsId) {
  const r = await row(wsId);
  if (r)
    await db('integrations')
      .where({ id: r.id })
      .update({
        status: 'disconnected',
        credentials_enc: null,
        config: JSON.stringify({ ...json(r.config), sync: null }),
      });
  return storeStatus(wsId);
}

// ---------------- mapping ----------------

const strip = (s) =>
  String(s ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#8217;|&rsquo;/g, '’')
    .replace(/&#8211;|&ndash;/g, '–')
    .replace(/&quot;|&#8220;|&#8221;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
/** "1,500.50" → 150050 (minor units). Empty → null. */
export function minorOf(v) {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? Math.max(0, Math.round(n * 100)) : null;
}
const gmt = (s) => (s ? new Date(/Z$|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`) : null);
const httpUrl = (u) => (/^https?:\/\//.test(String(u ?? '')) ? String(u).slice(0, 1000) : null);
const currencyOf = (c, fallback) => (/^[A-Z]{3}$/.test(String(c ?? '')) ? c : fallback);

/** A WooCommerce product (+ its variations) as a catalogue input. Null when it can't be sold here. */
export function productInput(p, variations = [], fallbackCurrency = 'NGN') {
  if (p.type === 'grouped') return null;
  const name = strip(p.name).slice(0, 200);
  if (!name) return null;
  const optionAttrs = (p.attributes ?? [])
    .filter((a) => a.variation && a.options?.length)
    .slice(0, 3);
  const variants = variations.slice(0, 100).map((v) => {
    const values = Object.fromEntries(
      (v.attributes ?? [])
        .filter((a) => a.option)
        .map((a) => [String(a.name).slice(0, 40), String(a.option).slice(0, 160)]),
    );
    const label = Object.values(values).join(' / ') || `#${v.id}`;
    return {
      externalId: String(v.id),
      name: label.slice(0, 160),
      values,
      sku: v.sku ? String(v.sku).slice(0, 64) : null,
      price: minorOf(v.price) ?? minorOf(v.regular_price),
      stock: v.manage_stock === true ? Math.max(0, Number(v.stock_quantity ?? 0)) : null,
      manages: v.manage_stock === true,
      out: v.stock_status === 'outofstock',
    };
  });
  const prices = variants.map((v) => v.price).filter((x) => x != null);
  const price = variants.length && prices.length ? Math.min(...prices) : (minorOf(p.price) ?? 0);
  const regular = minorOf(p.regular_price);
  const onSale =
    !variants.length && minorOf(p.sale_price) != null && regular != null && regular > price;
  const manages = p.manage_stock === true || variants.some((v) => v.manages || v.out);
  const outSimple = !variants.length && p.stock_status === 'outofstock';
  const trackStock = manages || outSimple;
  const stock = variants.length
    ? null
    : p.manage_stock === true
      ? Math.max(0, Number(p.stock_quantity ?? 0))
      : outSimple
        ? 0
        : 999;
  return {
    externalId: String(p.id),
    input: {
      name,
      description: strip(p.short_description || p.description).slice(0, 5000) || null,
      kind: p.downloadable ? 'digital' : 'physical',
      price,
      compareAt: onSale ? regular : null,
      currency: currencyOf(fallbackCurrency, 'NGN'),
      sku: p.sku ? String(p.sku).slice(0, 64) : null,
      category: p.categories?.[0]?.name ? strip(p.categories[0].name).slice(0, 120) : null,
      trackStock,
      stock: trackStock ? stock : null,
      images: (p.images ?? [])
        .map((i) => httpUrl(i.src))
        .filter(Boolean)
        .slice(0, 10)
        .map((url) => ({ url })),
      options: optionAttrs.map((a) => ({
        name: String(a.name).slice(0, 40),
        values: a.options.map((o) => String(o).slice(0, 160)).slice(0, 100),
      })),
      variants: variants.map((v) => ({
        name: v.name,
        values: v.values,
        sku: v.sku,
        price: v.price,
        // Stock is tracked for the whole product: untracked variants count as plenty.
        stock: trackStock ? (v.manages ? v.stock : v.out ? 0 : 999) : null,
      })),
      status: p.status === 'publish' ? 'active' : 'draft',
      sourceUrl: httpUrl(p.permalink),
    },
    variantIds: variants.map((v) => v.externalId),
  };
}

const ORDER_STATUS = {
  pending: ['pending_payment', 'unpaid'],
  'on-hold': ['pending_payment', 'unpaid'],
  processing: ['processing', 'paid'],
  completed: ['completed', 'paid'],
  cancelled: ['cancelled', 'unpaid'],
  refunded: ['refunded', 'refunded'],
  failed: ['cancelled', 'failed'],
};
export const orderStatus = (s) => ORDER_STATUS[s] ?? null;

// ---------------- writers (no events: this is history) ----------------

async function tagId(wsId) {
  await db.raw('INSERT IGNORE INTO tags (public_id, workspace_id, name, color) VALUES (?,?,?,?)', [
    newPublicId(),
    wsId,
    STORE_TAG,
    'purple',
  ]);
  return (await db('tags').where({ workspace_id: wsId, name: STORE_TAG }).first('id')).id;
}

/** Find or create a contact from store details. Returns the contact id (or null without email/phone). */
export async function upsertStoreContact(ws, d, tag) {
  const email = d.email ? String(d.email).trim().toLowerCase().slice(0, 191) : null;
  const phone = d.phone ? normalizePhone(d.phone, d.country || ws.country || 'NG') : null;
  if (!email && !phone) return null;
  const repo = scoped(db, ws.id);
  let c = email
    ? await repo.table('contacts').where({ email }).whereNull('deleted_at').first()
    : null;
  if (!c && phone)
    c = await repo.table('contacts').where({ phone_e164: phone }).whereNull('deleted_at').first();
  const name = [d.firstName, d.lastName].filter(Boolean).join(' ').trim().slice(0, 200) || null;
  if (c) {
    const patch = {};
    if (!c.name && name) patch.name = name;
    if (!c.email && email) patch.email = email;
    if (!c.phone_e164 && phone) patch.phone_e164 = phone;
    if (!c.city && d.city) patch.city = String(d.city).slice(0, 120);
    if (d.customer && c.lifecycle !== 'customer') patch.lifecycle = 'customer';
    if (Object.keys(patch).length) await repo.table('contacts').where({ id: c.id }).update(patch);
  } else {
    const [id] = await repo.insert('contacts', {
      public_id: newPublicId(),
      name,
      email,
      phone_e164: phone,
      city: d.city ? String(d.city).slice(0, 120) : null,
      country: /^[A-Z]{2}$/.test(String(d.country ?? '')) ? d.country : null,
      lifecycle: d.customer ? 'customer' : 'lead',
      source: PROVIDER,
      created_at: d.since ?? new Date(),
      last_seen_at: d.since ?? new Date(),
    });
    c = { id };
  }
  for (const [type, address] of [
    ['email', email],
    ['sms', phone],
  ])
    if (address)
      await db.raw(
        'INSERT IGNORE INTO contact_channels (workspace_id, contact_id, type, address) VALUES (?,?,?,?)',
        [ws.id, c.id, type, address],
      );
  if (tag)
    await db.raw(
      'INSERT IGNORE INTO contact_tags (workspace_id, contact_id, tag_id) VALUES (?,?,?)',
      [ws.id, c.id, tag],
    );
  return c.id;
}

/** Create or update one product from the store. Returns 'created' | 'updated' | 'skipped'. */
export async function upsertProduct(ws, mapped) {
  if (!mapped) return 'skipped';
  const repo = scoped(db, ws.id);
  let existing = await repo
    .table('products')
    .where({ external_source: PROVIDER, external_id: mapped.externalId })
    .first();
  // Adopt a product with the same name (e.g. imported earlier from the website) instead of copying it.
  if (!existing)
    existing = await repo
      .table('products')
      .whereNull('deleted_at')
      .whereNull('external_id')
      .where({ name: mapped.input.name })
      .first();
  if (existing?.deleted_at) return 'skipped'; // the owner deleted it here: leave it deleted
  const input = { ...mapped.input };
  if (existing) {
    // Keep the owner's own variant ids so carts and orders that point at them stay valid.
    const current = await repo.table('product_variants').where({ product_id: existing.id });
    input.variants = input.variants.map((v, i) => {
      const match = current.find((c) => c.external_id === mapped.variantIds[i]);
      return match ? { ...v, id: match.public_id } : v;
    });
    if (existing.kind === 'utility') return 'skipped';
  }
  const saved = await saveProduct(repo, ws, input, existing ?? null);
  const pid = (await repo.table('products').where({ public_id: saved.id }).first('id')).id;
  await repo
    .table('products')
    .where({ id: pid })
    .update({ external_source: PROVIDER, external_id: mapped.externalId });
  const variants = await repo.table('product_variants').where({ product_id: pid }).orderBy('sort');
  for (const [i, v] of variants.entries())
    if (mapped.variantIds[i])
      await repo
        .table('product_variants')
        .where({ id: v.id })
        .update({ external_source: PROVIDER, external_id: mapped.variantIds[i] });
  return existing ? 'updated' : 'created';
}

/** Create or update one order from the store. Returns 'created' | 'updated' | 'skipped'. */
export async function upsertOrder(ws, o, tag) {
  const st = orderStatus(o.status);
  if (!st) return 'skipped'; // checkout drafts, trash
  const [status, paymentStatus] = st;
  const repo = scoped(db, ws.id);
  const b = o.billing ?? {};
  const createdAt = gmt(o.date_created_gmt) ?? new Date();
  const paidAt = gmt(o.date_paid_gmt) ?? (paymentStatus === 'paid' ? createdAt : null);
  const completedAt = gmt(o.date_completed_gmt);
  const contactId = await upsertStoreContact(
    ws,
    {
      email: b.email,
      phone: b.phone,
      firstName: b.first_name,
      lastName: b.last_name,
      city: b.city,
      country: b.country,
      customer: paymentStatus === 'paid',
      since: createdAt,
    },
    tag,
  );
  const fields = {
    status,
    payment_status: paymentStatus,
    total: minorOf(o.total) ?? 0,
    paid_at: paymentStatus === 'paid' || paymentStatus === 'refunded' ? paidAt : null,
    completed_at: status === 'completed' ? (completedAt ?? paidAt) : null,
    cancelled_at: status === 'cancelled' ? (gmt(o.date_modified_gmt) ?? createdAt) : null,
  };
  const existing = await repo
    .table('orders')
    .where({ external_source: PROVIDER, external_id: String(o.id) })
    .first();
  if (existing) {
    const changed =
      existing.status !== status ||
      existing.payment_status !== paymentStatus ||
      Number(existing.total) !== fields.total;
    if (!changed) return 'skipped';
    await repo.table('orders').where({ id: existing.id }).update(fields);
    if (existing.status !== status)
      await repo.insert('order_events', {
        order_id: existing.id,
        type: 'status',
        detail: `Updated from WooCommerce: ${o.status}`,
      });
    return 'updated';
  }
  const productIds = new Map();
  const lookup = async (table, extId) => {
    if (!extId) return null;
    const k = `${table}:${extId}`;
    if (!productIds.has(k))
      productIds.set(
        k,
        (
          await repo
            .table(table)
            .where({ external_source: PROVIDER, external_id: String(extId) })
            .first('id')
        )?.id ?? null,
      );
    return productIds.get(k);
  };
  const lines = [];
  for (const l of o.line_items ?? []) {
    const qty = Math.max(1, Number(l.quantity ?? 1));
    const total = minorOf(l.total) ?? 0;
    lines.push({
      product_id: await lookup('products', l.product_id),
      variant_id: l.variation_id ? await lookup('product_variants', l.variation_id) : null,
      name: strip(l.name).slice(0, 300) || 'Item',
      unit_price: Math.round(total / qty),
      qty,
      total,
    });
  }
  const subtotal = (o.line_items ?? []).reduce((s, l) => s + (minorOf(l.subtotal) ?? 0), 0);
  const address = [b.address_1, b.address_2, b.city, b.state].filter(Boolean).join(', ');
  const name = [b.first_name, b.last_name].filter(Boolean).join(' ').trim();
  await db.transaction(async (trx) => {
    const [{ n }] = await trx('orders')
      .where({ workspace_id: ws.id })
      .max({ n: 'number' })
      .forUpdate();
    const number = Math.max(1000, Number(n ?? 1000)) + 1;
    const [id] = await trx('orders').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      number,
      token: newToken(),
      contact_id: contactId,
      channel: PROVIDER,
      fulfilment:
        (o.shipping_lines ?? []).length || minorOf(o.shipping_total) ? 'delivery' : 'none',
      customer_name: name ? name.slice(0, 160) : null,
      customer_phone: b.phone ? String(b.phone).slice(0, 32) : null,
      customer_email: b.email ? String(b.email).slice(0, 191) : null,
      address: address ? address.slice(0, 500) : null,
      note: o.customer_note ? strip(o.customer_note).slice(0, 1000) : null,
      subtotal,
      discount: minorOf(o.discount_total) ?? 0,
      delivery_fee: minorOf(o.shipping_total) ?? 0,
      currency: currencyOf(o.currency, ws.currency ?? 'NGN'),
      external_source: PROVIDER,
      external_id: String(o.id),
      external_ref: String(o.number ?? o.id).slice(0, 40),
      created_at: createdAt,
      ...fields,
    });
    for (const l of lines)
      await trx('order_items').insert({ workspace_id: ws.id, order_id: id, ...l });
    await trx('order_events').insert({
      workspace_id: ws.id,
      order_id: id,
      type: 'imported',
      detail: `Imported from WooCommerce (order #${o.number ?? o.id}${o.payment_method_title ? `, ${strip(o.payment_method_title).slice(0, 60)}` : ''})`,
      created_at: createdAt,
    });
  });
  return 'created';
}

// ---------------- the sync job ----------------

async function syncStep(r, ws, client, sync, tag, counts) {
  const since =
    !sync.full && r.last_synced_at ? new Date(r.last_synced_at.getTime() - 3600e3) : null;
  const modified = since ? { modified_after: since.toISOString(), dates_are_gmt: true } : {};
  const fallback = ws.currency ?? 'NGN';
  if (sync.step === 'products') {
    const res = await client.list('products', {
      page: sync.page,
      orderby: 'id',
      order: 'asc',
      ...modified,
    });
    for (const p of res.data) {
      let variations = [];
      if (p.type === 'variable') {
        const v = await client.list(`products/${p.id}/variations`, { per_page: 100 });
        variations = v.data;
      }
      try {
        const out = await upsertProduct(ws, productInput(p, variations, fallback));
        if (out === 'created') counts.products = (counts.products ?? 0) + 1;
      } catch (err) {
        logger.warn({ err: err.message, product: p.id }, 'woocommerce product skipped');
      }
    }
    return { done: sync.page >= res.pages || sync.page * PER_PAGE >= LIMITS.products };
  }
  if (sync.step === 'customers') {
    // The customers list can't filter by date: only the first sync copies everyone; later ones get
    // new buyers from their orders.
    if (!sync.full) return { done: true };
    const res = await client.list('customers', {
      page: sync.page,
      orderby: 'id',
      order: 'asc',
      role: 'all',
    });
    for (const c of res.data) {
      const id = await upsertStoreContact(
        ws,
        {
          email: c.email,
          phone: c.billing?.phone,
          firstName: c.first_name || c.billing?.first_name,
          lastName: c.last_name || c.billing?.last_name,
          city: c.billing?.city,
          country: c.billing?.country,
          customer: Boolean(c.is_paying_customer),
          since: gmt(c.date_created_gmt) ?? undefined,
        },
        tag,
      );
      if (id) counts.customers = (counts.customers ?? 0) + 1;
    }
    return { done: sync.page >= res.pages || sync.page * PER_PAGE >= LIMITS.customers };
  }
  const res = await client.list('orders', {
    page: sync.page,
    orderby: 'id',
    order: 'asc',
    ...modified,
  });
  for (const o of res.data) {
    try {
      const out = await upsertOrder(ws, o, tag);
      if (out === 'created') counts.orders = (counts.orders ?? 0) + 1;
    } catch (err) {
      logger.warn({ err: err.message, order: o.id }, 'woocommerce order skipped');
    }
  }
  return { done: sync.page >= res.pages || sync.page * PER_PAGE >= LIMITS.orders };
}

/** How much of the store is here now (shown on the card): linked products, tagged contacts, orders. */
async function linkedCounts(wsId, tag) {
  const n = async (q) => Number((await q.count({ n: '*' }).first())?.n ?? 0);
  return {
    products: await n(
      db('products')
        .where({ workspace_id: wsId, external_source: PROVIDER })
        .whereNull('deleted_at'),
    ),
    customers: await n(db('contact_tags').where({ workspace_id: wsId, tag_id: tag })),
    orders: await n(db('orders').where({ workspace_id: wsId, external_source: PROVIDER })),
  };
}

/** One run of the sync job: work through pages until the time budget, then re-queue or finish. */
export async function runSync(id) {
  const r = await db('integrations').where({ id, provider: PROVIDER }).first();
  if (!r?.credentials_enc || r.status === 'disconnected') return { skipped: true };
  const cfg = json(r.config);
  const sync = cfg.sync?.running
    ? { ...cfg.sync }
    : { running: true, step: 'products', page: 1, full: !r.last_synced_at };
  const ws = await db('workspaces').where({ id: r.workspace_id }).first();
  const client = wooClient({ ...credsOf(r), url: cfg.url });
  const tag = await tagId(ws.id);
  const counts = { ...(cfg.counts ?? {}) };
  const started = Date.now();
  try {
    for (;;) {
      const { done } = await syncStep(r, ws, client, sync, tag, counts);
      if (done) {
        const next = STEPS[STEPS.indexOf(sync.step) + 1];
        if (!next) {
          Object.assign(counts, await linkedCounts(ws.id, tag));
          await patchConfig(r.id, (c) => ({ ...c, counts, sync: null }), {
            status: 'connected',
            last_error: null,
            last_synced_at: new Date(started),
          });
          return { done: true, counts };
        }
        Object.assign(sync, { step: next, page: 1 });
      } else sync.page += 1;
      sync.at = Date.now();
      await patchConfig(r.id, (c) => ({ ...c, counts, sync }));
      if (Date.now() - started > stepBudgetMs) {
        await enqueue('commerce.store.sync', { id }, { workspaceId: ws.id, timeoutS: 600 });
        return { continued: true, counts };
      }
    }
  } catch (err) {
    await patchConfig(r.id, (c) => ({ ...c, counts, sync: null }), {
      status: 'error',
      last_error: String(err.message).slice(0, 500),
    });
    if (err instanceof AppError) return { error: err.message };
    throw err;
  }
}

/** Queue a sync for every connected store with auto-sync on that hasn't synced lately. */
export async function tickStores() {
  const due = new Date(Date.now() - AUTO_SYNC_HOURS * 3600e3);
  const rows = await db('integrations')
    .where({ provider: PROVIDER })
    .whereIn('status', ['connected', 'error'])
    .whereNotNull('credentials_enc')
    .where((q) => q.whereNull('last_synced_at').orWhere('last_synced_at', '<', due));
  let queued = 0;
  for (const r of rows) {
    const cfg = json(r.config);
    if (cfg.autoSync === false || cfg.sync?.running) continue;
    await syncNow(r.workspace_id);
    queued++;
  }
  return { queued };
}

registerJob('commerce.store.sync', ({ id }) => runSync(id));
registerJob('commerce.stores.tick', () => tickStores());
