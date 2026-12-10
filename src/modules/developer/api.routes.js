/**
 * Public REST API v1 (Phase 11), mounted at /api/v1 outside the session/CSRF stack.
 * Auth: `Authorization: Bearer sk_live_…` (a workspace API key with scopes). 120 requests/minute/key.
 * Responses reuse the dashboard serializers; lists are `{data, page, per, total}`.
 */
import express from 'express';
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { AppError, notFound } from '../../lib/errors.js';
import { scoped } from '../../lib/tenantRepo.js';
import { brandName } from '../platform/settings.service.js';
import { publicContact, listContacts, createContact, findDuplicate } from '../crm/contacts.js';
import { serializeOrder } from '../commerce/orders.js';
import { listProducts } from '../commerce/catalog.js';
import { overview } from '../analytics/service.js';
import { logActivity } from '../crm/activity.js';
import { authenticate } from './keys.js';
import { openApiSpec } from './openapi.js';

const router = express.Router();
router.use(express.json({ limit: '256kb' }));
router.use((req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.set('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});

router.get('/openapi.json', async (req, res) => {
  res.json(openApiSpec({ baseUrl: env.APP_URL, brand: await brandName() }));
});

// Fixed-window limiter per key (in memory; one process on hPanel).
const windows = new Map();
function limited(keyId) {
  const minute = Math.floor(Date.now() / 60000);
  const w = windows.get(keyId);
  if (!w || w.minute !== minute) {
    windows.set(keyId, { minute, n: 1 });
    if (windows.size > 5000) windows.clear();
    return false;
  }
  w.n += 1;
  return w.n > 120;
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

router.use(
  wrap(async (req, res, next) => {
    const h = req.get('authorization') ?? '';
    const secret = h.startsWith('Bearer ') ? h.slice(7).trim() : null;
    const key = await authenticate(secret);
    if (!key)
      throw new AppError(
        'UNAUTHENTICATED',
        'Send a valid API key: Authorization: Bearer sk_live_…',
        401,
      );
    if (limited(key.id)) throw new AppError('RATE_LIMITED', 'Too many requests. Slow down.', 429);
    const workspace = await db('workspaces').where({ id: key.workspace_id }).first();
    if (!workspace || workspace.status !== 'active')
      throw new AppError('WORKSPACE_INACTIVE', 'This workspace is not active.', 403);
    req.api = { key, workspace, repo: scoped(db, workspace.id) };
    next();
  }),
);

const need = (scope) => (req, res, next) =>
  req.api.key.scopes.includes(scope)
    ? next()
    : next(new AppError('FORBIDDEN', `This key needs the ${scope} scope.`, 403));

const pageQ = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  per: z.coerce.number().int().min(1).max(100).default(25),
});
function parse(schema, v) {
  const r = schema.safeParse(v);
  if (!r.success)
    throw new AppError('VALIDATION_FAILED', r.error.issues[0]?.message ?? 'Invalid request', 422, {
      details: {
        fields: Object.fromEntries(r.error.issues.map((i) => [i.path.join('.'), i.message])),
      },
    });
  return r.data;
}
const ID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/, 'Unknown id');

router.get(
  '/me',
  wrap(async (req, res) => {
    const w = req.api.workspace;
    res.json({
      workspace: { id: w.public_id, name: w.name, currency: w.currency, timezone: w.timezone },
      key: { name: req.api.key.name, scopes: req.api.key.scopes },
    });
  }),
);

router.get(
  '/contacts',
  need('contacts:read'),
  wrap(async (req, res) => {
    const q = parse(pageQ.extend({ q: z.string().max(100).optional() }), req.query);
    const r = await listContacts(
      req.api.repo,
      { q: q.q },
      { page: q.page, per: q.per, sort: 'created' },
    );
    res.json({ data: r.contacts, page: r.page, per: r.per, total: r.total });
  }),
);

router.get(
  '/contacts/:id',
  need('contacts:read'),
  wrap(async (req, res) => {
    const id = parse(ID, req.params.id);
    const c = await req.api.repo
      .table('contacts')
      .where({ public_id: id })
      .whereNull('deleted_at')
      .first();
    if (!c) throw notFound('Contact');
    res.json({ data: publicContact(c) });
  }),
);

router.post(
  '/contacts',
  need('contacts:write'),
  wrap(async (req, res) => {
    const body = parse(
      z
        .object({
          name: z.string().trim().max(160).optional(),
          email: z.email().max(191).optional(),
          phone: z.string().trim().max(32).optional(),
          company: z.string().trim().max(160).optional(),
          note: z.string().trim().max(2000).optional(),
        })
        .refine((b) => b.email || b.phone, 'Send an email or a phone number'),
      req.body ?? {},
    );
    const ctx = { repo: req.api.repo, workspace: req.api.workspace, user: null };
    const dupe = await findDuplicate(ctx.repo, { email: body.email?.toLowerCase(), phone: null });
    if (dupe) return res.status(200).json({ data: publicContact(dupe), created: false });
    const c = await createContact(ctx, body, { source: 'api' });
    if (body.note)
      await logActivity({
        workspaceId: ctx.workspace.id,
        contactId: c.id,
        userId: null,
        type: 'note',
        summary: body.note.slice(0, 500),
        data: { body: body.note, via: 'api' },
      });
    res.status(201).json({ data: publicContact(c), created: true });
  }),
);

router.get(
  '/conversations',
  need('conversations:read'),
  wrap(async (req, res) => {
    const q = parse(
      pageQ.extend({ status: z.enum(['open', 'pending', 'snoozed', 'closed']).optional() }),
      req.query,
    );
    const base = req.api.repo.table('conversations').whereNull('conversations.deleted_at');
    if (q.status) base.where('conversations.status', q.status);
    const total = Number((await base.clone().count({ n: '*' }).first()).n);
    const rows = await base
      .leftJoin('channels', 'channels.id', 'conversations.channel_id')
      .leftJoin('contacts', 'contacts.id', 'conversations.contact_id')
      .orderBy('conversations.id', 'desc')
      .limit(q.per)
      .offset((q.page - 1) * q.per)
      .select(
        'conversations.*',
        'channels.type as channel_type',
        'contacts.public_id as contact_public_id',
      );
    res.json({
      data: rows.map((c) => ({
        id: c.public_id,
        status: c.status,
        channel: c.channel_type ?? 'web',
        contactId: c.contact_public_id ?? null,
        handoffReason: c.handoff_reason,
        lastMessageAt: c.last_message_at,
        createdAt: c.created_at,
      })),
      page: q.page,
      per: q.per,
      total,
    });
  }),
);

router.get(
  '/conversations/:id/messages',
  need('conversations:read'),
  wrap(async (req, res) => {
    const id = parse(ID, req.params.id);
    const c = await req.api.repo.table('conversations').where({ public_id: id }).first();
    if (!c) throw notFound('Conversation');
    const rows = await req.api.repo
      .table('messages')
      .where({ conversation_id: c.id })
      .whereNot({ type: 'note' })
      .orderBy('id', 'desc')
      .limit(200);
    res.json({
      data: rows.reverse().map((m) => ({
        id: m.public_id,
        direction: m.direction,
        sender: m.sender,
        type: m.type,
        body: m.body,
        createdAt: m.created_at,
      })),
    });
  }),
);

router.get(
  '/orders',
  need('orders:read'),
  wrap(async (req, res) => {
    const q = parse(
      pageQ.extend({
        status: z.string().max(20).optional(),
        since: z.iso.datetime({ offset: true }).optional(),
      }),
      req.query,
    );
    const base = req.api.repo.table('orders');
    if (q.status) base.where('status', q.status);
    if (q.since) base.where('created_at', '>=', new Date(q.since));
    const total = Number((await base.clone().count({ n: '*' }).first()).n);
    const rows = await base
      .orderBy('id', 'desc')
      .limit(q.per)
      .offset((q.page - 1) * q.per);
    res.json({ data: rows.map((o) => serializeOrder(o)), page: q.page, per: q.per, total });
  }),
);

router.get(
  '/products',
  need('products:read'),
  wrap(async (req, res) => {
    const q = parse(pageQ, req.query);
    const r = await listProducts(req.api.repo, { page: q.page, per: q.per });
    res.json({ data: r.products, page: r.page, per: r.per, total: r.total });
  }),
);

router.get(
  '/bookings',
  need('bookings:read'),
  wrap(async (req, res) => {
    const q = parse(pageQ.extend({ from: z.iso.date().optional() }), req.query);
    const base = req.api.repo.table('bookings');
    if (q.from) base.where('starts_at', '>=', new Date(`${q.from}T00:00:00Z`));
    const total = Number((await base.clone().count({ n: '*' }).first()).n);
    const rows = await base
      .leftJoin('services', 'services.id', 'bookings.service_id')
      .orderBy('bookings.starts_at', 'desc')
      .limit(q.per)
      .offset((q.page - 1) * q.per)
      .select('bookings.*', 'services.name as service_name');
    res.json({
      data: rows.map((b) => ({
        id: b.public_id,
        status: b.status,
        service: b.service_name ?? null,
        startsAt: b.starts_at,
        endsAt: b.ends_at,
        customerName: b.customer_name,
        customerPhone: b.customer_phone,
        customerEmail: b.customer_email,
        price: Number(b.price ?? 0),
        currency: b.currency,
        createdAt: b.created_at,
      })),
      page: q.page,
      per: q.per,
      total,
    });
  }),
);

router.get(
  '/analytics/summary',
  need('analytics:read'),
  wrap(async (req, res) => {
    const q = parse(z.object({ range: z.enum(['7d', '30d', '90d']).default('30d') }), req.query);
    const o = await overview(req.api.workspace, { range: q.range });
    res.json({
      data: { period: o.period, currency: o.currency, revenue: o.revenue, kpis: o.kpis },
    });
  }),
);

router.use((req, res) =>
  res
    .status(404)
    .json({ error: { code: 'NOT_FOUND', message: 'No such endpoint. See /api/v1/openapi.json' } }),
);

export default router;
