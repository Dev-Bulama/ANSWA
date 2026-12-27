/**
 * The orders box (D-208): a script a business adds to its own website, wherever it can add a chat
 * script (admin "custom code", header scripts, Tag Manager), that shows the orders and customers its
 * assistant brings in. Read-only.
 *
 * The key in the script tag is public, so the box opens only with the business's access code. A
 * correct code gives that browser a signed viewer token (30 days); changing the code, making a new
 * key or "sign out everywhere" bumps `version`, which voids every token.
 */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { hmac, randomToken, safeEqual } from '../../lib/crypto.js';
import { hashPassword, verifyPassword, dummyVerify } from '../../lib/password.js';
import { formatMoney } from '../../lib/money.js';
import { effectiveLimits } from '../billing/limits.js';
import { STATUS_LABEL } from './orders.js';

export const KEY_RE = /^ob_[A-Za-z0-9_-]{16,36}$/;
const TTL_DAYS = 30;
const PAGE = 25;
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const base = () => env.APP_URL.replace(/\/$/, '');
const secret = () => `orders-box:${env.SESSION_SECRET || 'dev-only-secret'}`;
const b64 = (s) => Buffer.from(s).toString('base64url');

const domain = z
  .string()
  .trim()
  .toLowerCase()
  .transform((d) =>
    d
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '')
      .replace(/:\d+$/, ''),
  )
  .pipe(z.string().regex(/^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'Enter a website like mysite.com'));

export const boxSchema = z.object({
  enabled: z.boolean().optional(),
  domains: z.array(domain).max(10).optional(),
  code: z.string().trim().min(6, 'Use at least 6 characters').max(64).optional(),
});

export const FULFIL_LABEL = {
  pending: 'Waiting for payment',
  awaiting: 'Waiting for the team',
  processing: 'Sending',
  delivered: 'Delivered',
  failed: 'Failed',
};

/** Is the box in this workspace's plan? Limit `orders_box`: 0/missing = no, >0 or empty (unlimited) = yes. */
export async function boxAllowed(ws) {
  const { limits } = await effectiveLimits(ws);
  const v = limits.orders_box;
  return v === null || Number(v) > 0;
}

const featureError = () =>
  new AppError('PLAN_FEATURE', 'Showing orders on your website is part of the paid plans.', 402, {
    cta: ['upgrade'],
    details: { limit: 'orders_box' },
  });

export const boxFor = (wsId) => db('orders_boxes').where({ workspace_id: wsId }).first();

export function scriptTag(key) {
  return `<script src="${base()}/orders-box.js" data-key="${key}" async></script>`;
}

export async function boxStatus(ws) {
  const [allowed, box] = await Promise.all([boxAllowed(ws), boxFor(ws.id)]);
  if (!box) return { allowed, created: false, enabled: false, hasCode: false, domains: [] };
  return {
    allowed,
    created: true,
    enabled: Boolean(box.enabled),
    hasCode: Boolean(box.code_hash),
    domains: json(box.domains) ?? [],
    key: box.key,
    script: scriptTag(box.key),
    link: `${base()}/ob/${box.key}`,
    lastOpenedAt: box.last_opened_at,
    seenHost: box.last_seen_host ?? null,
    seenAt: box.last_seen_at ?? null,
    seenOk: box.last_seen_host ? Boolean(box.last_seen_ok) : null,
  };
}

/** Create or change the box. A new access code signs every browser out. */
export async function saveBox(ws, input) {
  if (!(await boxAllowed(ws))) throw featureError();
  const box = await boxFor(ws.id);
  if (!box && !input.code)
    throw new AppError('CODE_REQUIRED', 'Choose an access code first.', 422, {
      details: { field: 'code' },
    });
  const patch = {};
  if (input.enabled !== undefined) patch.enabled = input.enabled;
  if (input.domains) patch.domains = JSON.stringify([...new Set(input.domains)]);
  if (input.code) patch.code_hash = await hashPassword(input.code);
  if (!box) {
    await db('orders_boxes').insert({
      workspace_id: ws.id,
      key: `ob_${randomToken(18)}`,
      enabled: input.enabled ?? true,
      domains: patch.domains ?? '[]',
      code_hash: patch.code_hash,
    });
  } else if (Object.keys(patch).length) {
    if (patch.code_hash) patch.version = box.version + 1;
    await db('orders_boxes').where({ id: box.id }).update(patch);
  }
  return boxStatus(ws);
}

/** New key (old script tags stop working) or just sign everyone out. */
export async function resetBox(ws, { newKey = false } = {}) {
  const box = await boxFor(ws.id);
  if (!box) return boxStatus(ws);
  const patch = { version: box.version + 1 };
  if (newKey) patch.key = `ob_${randomToken(18)}`;
  await db('orders_boxes').where({ id: box.id }).update(patch);
  return boxStatus(ws);
}

// ---------------- public side ----------------

const closed = () => new AppError('BOX_NOT_FOUND', 'This orders box isn’t switched on.', 404);

/** The box behind a public key, only while it's on and in the plan. */
export async function loadBox(key) {
  if (!KEY_RE.test(String(key))) throw closed();
  const box = await db('orders_boxes').where({ key }).first();
  if (!box?.enabled || !box.code_hash) throw closed();
  const workspace = await db('workspaces').where({ id: box.workspace_id }).first();
  if (!workspace || workspace.deleted_at || workspace.status !== 'active') throw closed();
  if (!(await boxAllowed(workspace))) throw closed();
  return { box, workspace };
}

export function signViewer(box, now = Date.now()) {
  const payload = b64(
    JSON.stringify({ b: box.id, v: box.version, e: now + TTL_DAYS * 86_400_000 }),
  );
  return `${payload}.${hmac(secret(), payload, 'sha256', 'base64url')}`;
}

export function viewerOk(box, token, now = Date.now()) {
  const [payload, sig] = String(token || '').split('.');
  if (!payload || !sig || payload.length > 300) return false;
  if (!safeEqual(sig, hmac(secret(), payload, 'sha256', 'base64url'))) return false;
  try {
    const c = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return c.b === box.id && c.v === box.version && c.e > now;
  } catch {
    return false;
  }
}

/** The script reached us from this website (kept at most every few minutes). */
export async function seenOn(box, host, ok = true) {
  const fresh =
    box.last_seen_host === host &&
    Boolean(box.last_seen_ok) === ok &&
    box.last_seen_at &&
    Date.now() - new Date(box.last_seen_at).getTime() < 5 * 60_000;
  if (fresh) return;
  await db('orders_boxes')
    .where({ id: box.id })
    .update({ last_seen_host: host.slice(0, 191), last_seen_at: new Date(), last_seen_ok: ok });
}

export async function unlock(box, code) {
  if (!box.code_hash) {
    await dummyVerify(code);
    return null;
  }
  if (!(await verifyPassword(box.code_hash, code))) return null;
  await db('orders_boxes').where({ id: box.id }).update({ last_opened_at: new Date() });
  return signViewer(box);
}

/** What one order line says in the box: product, or the airtime/data/token details. */
function lineView(i, currency) {
  const d = i.details ? json(i.details) : null;
  const delivery = i.delivery ? json(i.delivery) : null;
  const out = {
    name: String(i.name).split(' · ')[0],
    qty: i.qty,
    total: formatMoney(i.total, currency),
  };
  if (d?.service) {
    out.utility = {
      service: d.service,
      account: d.account ?? null,
      accountLabel: d.accountLabel ?? null,
      plan: d.plan ?? null,
      token: delivery?.token ?? null,
      units: delivery?.units ?? null,
      reference: delivery?.reference ?? null,
    };
    out.delivery = i.fulfil_status ? (FULFIL_LABEL[i.fulfil_status] ?? i.fulfil_status) : null;
    out.deliveryState = i.fulfil_status ?? null;
  }
  return out;
}

const STATUS_FILTERS = {
  paid: (q) => q.where('payment_status', 'paid'),
  unpaid: (q) => q.whereIn('payment_status', ['unpaid', 'failed']),
  completed: (q) => q.where('status', 'completed'),
  cancelled: (q) => q.whereIn('status', ['cancelled', 'refunded']),
};

const like = (s) => `%${String(s).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

function ordersQuery(wsId, { q, status }) {
  const query = db('orders').where('workspace_id', wsId);
  if (status && STATUS_FILTERS[status]) STATUS_FILTERS[status](query);
  if (q) {
    const n = Number(String(q).replace(/^#/, ''));
    query.where((w) => {
      w.where('customer_name', 'like', like(q))
        .orWhere('customer_phone', 'like', like(q))
        .orWhere('customer_email', 'like', like(q));
      if (Number.isInteger(n) && n > 0) w.orWhere('number', n);
    });
  }
  return query;
}

/** Orders for the box, newest first, with their lines. */
export async function boxOrders(wsId, { q = '', status = '', page = 1, limit = PAGE } = {}) {
  const rows = await ordersQuery(wsId, { q, status })
    .orderBy('id', 'desc')
    .limit(limit + 1)
    .offset((page - 1) * limit);
  const more = rows.length > limit;
  const list = rows.slice(0, limit);
  const items = list.length
    ? await db('order_items')
        .whereIn(
          'order_id',
          list.map((o) => o.id),
        )
        .orderBy('id')
    : [];
  return {
    orders: list.map((o) => ({
      number: o.number,
      createdAt: o.created_at,
      customer: { name: o.customer_name, phone: o.customer_phone, email: o.customer_email },
      channel: o.channel,
      status: o.status,
      statusLabel: STATUS_LABEL[o.status] ?? o.status,
      paymentStatus: o.payment_status,
      total: formatMoney(o.total, o.currency),
      items: items.filter((i) => i.order_id === o.id).map((i) => lineView(i, o.currency)),
    })),
    page,
    more,
  };
}

/** Everyone the assistant has met, with what they've bought. `buyers` = paid at least once. */
export async function boxCustomers(wsId, { q = '', buyers = false, page = 1, limit = PAGE } = {}) {
  const spent = db('orders')
    .where({ workspace_id: wsId, payment_status: 'paid' })
    .whereNotNull('contact_id')
    .groupBy('contact_id')
    .select('contact_id')
    .count({ orders: '*' })
    .sum({ spent: 'total' })
    .max({ last_order_at: 'created_at' })
    .as('s');
  const query = db('contacts')
    .leftJoin(spent, 's.contact_id', 'contacts.id')
    .where('contacts.workspace_id', wsId)
    .whereNull('contacts.deleted_at');
  if (buyers) query.whereNotNull('s.contact_id');
  if (q)
    query.where((w) =>
      w
        .where('contacts.name', 'like', like(q))
        .orWhere('contacts.phone_e164', 'like', like(q))
        .orWhere('contacts.email', 'like', like(q)),
    );
  const rows = await query
    .select(
      'contacts.name',
      'contacts.phone_e164',
      'contacts.email',
      'contacts.city',
      'contacts.created_at',
      'contacts.last_seen_at',
      's.orders',
      's.spent',
      's.last_order_at',
    )
    .orderByRaw('COALESCE(s.last_order_at, contacts.last_seen_at, contacts.created_at) DESC')
    .limit(limit + 1)
    .offset((page - 1) * limit);
  const ws = await db('workspaces').where({ id: wsId }).first('currency');
  const currency = ws?.currency || 'NGN';
  return {
    customers: rows.slice(0, limit).map((c) => ({
      name: c.name,
      phone: c.phone_e164,
      email: c.email,
      city: c.city,
      orders: Number(c.orders ?? 0),
      spent: formatMoney(Number(c.spent ?? 0), currency),
      lastOrderAt: c.last_order_at ?? null,
      firstSeenAt: c.created_at,
    })),
    page,
    more: rows.length > limit,
  };
}

/** Today's paid sales, all orders and customers, for the box's header. */
export async function boxSummary(wsId) {
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  const [today, orders, customers, ws] = await Promise.all([
    db('orders')
      .where({ workspace_id: wsId, payment_status: 'paid' })
      .where('paid_at', '>=', start)
      .sum({ t: 'total' })
      .count({ n: '*' })
      .first(),
    db('orders').where({ workspace_id: wsId }).count({ n: '*' }).first(),
    db('contacts').where({ workspace_id: wsId }).whereNull('deleted_at').count({ n: '*' }).first(),
    db('workspaces').where({ id: wsId }).first('name', 'currency'),
  ]);
  return {
    business: ws?.name ?? '',
    todaySales: formatMoney(Number(today?.t ?? 0), ws?.currency || 'NGN'),
    todayOrders: Number(today?.n ?? 0),
    orders: Number(orders.n),
    customers: Number(customers.n),
  };
}

const cell = (v) => {
  const s = v == null ? '' : String(v);
  // Leading = + - @ would run as a formula in Excel.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** Orders as a CSV file (up to 5,000 rows) for Excel. */
export async function boxOrdersCsv(wsId, filters = {}) {
  const { orders } = await boxOrders(wsId, { ...filters, page: 1, limit: 5000 });
  const head = [
    'Order',
    'Date',
    'Customer',
    'Phone',
    'Email',
    'Items',
    'Delivery',
    'Total',
    'Status',
  ];
  const lines = orders.map((o) =>
    [
      `#${o.number}`,
      new Date(o.createdAt).toISOString().replace('T', ' ').slice(0, 16),
      o.customer.name,
      o.customer.phone,
      o.customer.email,
      o.items
        .map((i) =>
          [
            `${i.qty > 1 ? `${i.qty} × ` : ''}${i.name}`,
            i.utility?.account && `${i.utility.accountLabel ?? 'for'} ${i.utility.account}`,
            i.utility?.token && `token ${i.utility.token}`,
          ]
            .filter(Boolean)
            .join(' '),
        )
        .join('; '),
      o.items
        .map((i) => i.delivery)
        .filter(Boolean)
        .join('; '),
      o.total,
      o.statusLabel,
    ]
      .map(cell)
      .join(','),
  );
  return [head.join(','), ...lines].join('\n');
}
