/** Admin → Billing: revenue, plans editor, coupons, invoices, payouts, credits, gateway tests. */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { formatMoney } from '../../lib/money.js';
import { requirePlatform } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { audit } from '../../lib/audit.js';
import { billingDriver, configuredGateways, GATEWAYS } from '../../adapters/billing/index.js';
import { monthKey } from './limits.js';
import { planPrice, serializeInvoice, subscriptionFor, periodEnd } from './service.js';
import { serializePayout, processPayout, releaseCommissions } from '../referrals/service.js';

const DAY = 86400_000;
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const minor = z.number().int().min(0).max(1e12);
const priceSchema = z.object({ monthly: minor, yearly: minor });
const LIMIT_KEYS = [
  'bots',
  'seats',
  'ai_messages',
  'kb_pages',
  'kb_files',
  'channels',
  'phone_numbers',
  'voice_minutes',
  'image_credits',
  'monitors',
  'scan_interval_min',
  'email_domains',
  'client_workspaces',
];
const planSchema = z.object({
  name: z.string().trim().min(2).max(64),
  tagline: z.string().trim().max(255).nullish(),
  prices: z.object({ NGN: priceSchema, USD: priceSchema }),
  limits: z.partialRecord(z.enum(LIMIT_KEYS), z.number().int().min(0).max(1e9).nullable()),
  highlights: z.array(z.string().trim().min(1).max(80)).max(8).default([]),
  trialDays: z.number().int().min(0).max(90).default(0),
  isPublic: z.boolean().default(true),
});

export async function mrr() {
  const subs = await db('subscriptions as s')
    .join('plans as p', 'p.id', 's.plan_id')
    .whereIn('s.status', ['active', 'past_due'])
    .select('s.interval', 's.currency', 's.workspace_id', 'p.prices');
  const out = {};
  for (const s of subs) {
    const m =
      s.interval === 'yearly'
        ? planPrice(s, 'yearly', s.currency) / 12
        : planPrice(s, 'monthly', s.currency);
    out[s.currency] = (out[s.currency] ?? 0) + Math.round(m);
  }
  return out;
}

export function registerAdminBillingRoutes(r) {
  r.get('/billing/overview', requirePlatform('admin.billing.read'), async (req, res) => {
    const since = new Date(Date.now() - 30 * DAY);
    const [m, statuses, payments, canceled, failed, gateways] = await Promise.all([
      mrr(),
      db('subscriptions').groupBy('status').select('status').count({ n: '*' }),
      db('billing_payments')
        .where({ status: 'succeeded' })
        .where('paid_at', '>=', since)
        .groupBy('gateway', 'currency')
        .select('gateway', 'currency')
        .sum({ total: 'amount' })
        .count({ n: '*' }),
      db('subscriptions').where('canceled_at', '>=', since).count({ n: '*' }).first(),
      db('invoices').where({ status: 'open' }).where('attempts', '>', 0).count({ n: '*' }).first(),
      configuredGateways(),
    ]);
    const count = Object.fromEntries(statuses.map((s) => [s.status, Number(s.n)]));
    const paying = (count.active ?? 0) + (count.past_due ?? 0);
    // Revenue by month for the last 6 months (paid invoices).
    const months = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date();
      d.setUTCDate(1);
      d.setUTCMonth(d.getUTCMonth() - i);
      months.push(monthKey(d));
    }
    const paid = await db('invoices')
      .where({ status: 'paid' })
      .where('paid_at', '>=', new Date(`${months[0]}-01T00:00:00Z`))
      .select('paid_at', 'total', 'currency');
    const series = months.map((mk) => ({
      month: mk,
      ...Object.fromEntries(
        ['NGN', 'USD'].map((c) => [
          c,
          paid
            .filter((p) => p.currency === c && new Date(p.paid_at).toISOString().startsWith(mk))
            .reduce((s, p) => s + Number(p.total), 0),
        ]),
      ),
    }));
    // AI cost vs revenue (margin), this month, in USD micro-dollars from metering.
    const aiCost = await db('usage_counters')
      .where({ period: monthKey(), metric: 'global_cost_micros' })
      .sum({ s: 'value' })
      .first();
    res.json({
      mrr: Object.entries(m).map(([c, v]) => ({
        currency: c,
        amount: v,
        label: formatMoney(v, c),
        arr: formatMoney(v * 12, c),
      })),
      subscriptions: {
        paying,
        trialing: count.trialing ?? 0,
        pastDue: count.past_due ?? 0,
        free: count.free ?? 0,
        agencyClients: count.agency ?? 0,
      },
      churn30d: {
        canceled: Number(canceled.n),
        rate: paying
          ? Math.round((Number(canceled.n) / (paying + Number(canceled.n))) * 1000) / 10
          : 0,
      },
      revenue30d: payments.map((p) => ({
        gateway: p.gateway,
        currency: p.currency,
        amount: Number(p.total),
        label: formatMoney(p.total, p.currency),
        payments: Number(p.n),
      })),
      series,
      failedPayments: Number(failed.n),
      aiCostUsd: Math.round(Number(aiCost?.s ?? 0) / 1e4) / 100,
      gateways: GATEWAYS.map((g) => ({ gateway: g, configured: gateways.includes(g) })),
    });
  });

  r.post(
    '/billing/gateways/:gateway/test',
    requirePlatform('admin.settings.write'),
    validate({ params: z.object({ gateway: z.enum(GATEWAYS) }) }),
    async (req, res) => {
      const g = req.valid.params.gateway;
      if (!(await configuredGateways()).includes(g))
        throw new AppError('NOT_CONFIGURED', 'Save the secret key first.', 409);
      try {
        res.json(await (await billingDriver(g)).check());
      } catch (err) {
        throw new AppError('GATEWAY_FAILED', `The gateway said: ${err.message}`, 422);
      }
    },
  );

  // ---------------- plans ----------------
  r.put(
    '/plans/:code',
    requirePlatform('admin.plans.write'),
    validate({
      params: z.object({ code: z.string().regex(/^[a-z0-9_-]{2,32}$/) }),
      body: planSchema,
    }),
    async (req, res) => {
      const p = await db('plans').where({ code: req.valid.params.code }).first();
      if (!p) throw notFound('Plan');
      const b = req.valid.body;
      await db('plans')
        .where({ id: p.id })
        .update({
          name: b.name,
          tagline: b.tagline ?? null,
          prices: JSON.stringify(b.prices),
          limits: JSON.stringify({ ...json(p.limits), ...b.limits }),
          highlights: JSON.stringify(b.highlights),
          trial_days: b.trialDays,
          is_public: b.isPublic,
        });
      await audit(req, 'admin.plan.update', { targetType: 'plan', targetId: p.code });
      res.json({ ok: true });
    },
  );

  // ---------------- coupons ----------------
  const serializeCoupon = (c) => ({
    id: c.public_id,
    code: c.code,
    name: c.name,
    percentOff: c.percent_off,
    amountOff: json(c.amount_off),
    duration: c.duration,
    durationMonths: c.duration_months,
    planCodes: json(c.plan_codes),
    maxRedemptions: c.max_redemptions,
    redemptions: c.redemptions,
    expiresAt: c.expires_at,
    active: Boolean(c.active),
    isRetention: Boolean(c.is_retention),
  });
  r.get('/billing/coupons', requirePlatform('admin.billing.read'), async (req, res) => {
    res.json({ coupons: (await db('billing_coupons').orderBy('id', 'desc')).map(serializeCoupon) });
  });
  const couponSchema = z
    .object({
      code: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z0-9_-]{3,40}$/, 'Letters, numbers, - and _'),
      name: z.string().trim().min(2).max(120),
      percentOff: z.number().int().min(1).max(100).nullish(),
      amountOff: z.object({ NGN: minor, USD: minor }).partial().nullish(),
      duration: z.enum(['once', 'repeating', 'forever']),
      durationMonths: z.number().int().min(1).max(36).nullish(),
      planCodes: z.array(z.string().max(32)).max(10).nullish(),
      maxRedemptions: z.number().int().min(1).max(1e6).nullish(),
      expiresAt: z.iso.datetime({ offset: true }).nullish(),
      isRetention: z.boolean().default(false),
    })
    .refine((c) => c.percentOff || c.amountOff, {
      message: 'Set a percentage or an amount off',
      path: ['percentOff'],
    })
    .refine((c) => c.duration !== 'repeating' || c.durationMonths, {
      message: 'How many months?',
      path: ['durationMonths'],
    });
  r.post(
    '/billing/coupons',
    requirePlatform('admin.billing.write'),
    validate({ body: couponSchema }),
    async (req, res) => {
      const b = req.valid.body;
      if (await db('billing_coupons').where({ code: b.code }).first('id'))
        throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
          details: { fields: { code: 'That code exists' } },
        });
      const publicId = newPublicId();
      await db('billing_coupons').insert({
        public_id: publicId,
        code: b.code,
        name: b.name,
        percent_off: b.percentOff ?? null,
        amount_off: b.amountOff ? JSON.stringify(b.amountOff) : null,
        duration: b.duration,
        duration_months: b.duration === 'repeating' ? b.durationMonths : null,
        plan_codes: b.planCodes?.length ? JSON.stringify(b.planCodes) : null,
        max_redemptions: b.maxRedemptions ?? null,
        expires_at: b.expiresAt ? new Date(b.expiresAt) : null,
        is_retention: b.isRetention,
      });
      await audit(req, 'admin.coupon.create', { targetType: 'coupon', targetId: b.code });
      res.status(201).json({
        coupon: serializeCoupon(await db('billing_coupons').where({ public_id: publicId }).first()),
      });
    },
  );
  r.patch(
    '/billing/coupons/:id',
    requirePlatform('admin.billing.write'),
    validate({
      params: z.object({ id: z.string().length(26) }),
      body: z.object({ active: z.boolean() }),
    }),
    async (req, res) => {
      const n = await db('billing_coupons')
        .where({ public_id: req.valid.params.id })
        .update({ active: req.valid.body.active });
      if (!n) throw notFound('Coupon');
      res.json({ ok: true });
    },
  );

  // ---------------- invoices ----------------
  r.get(
    '/billing/invoices',
    requirePlatform('admin.billing.read'),
    validate({
      query: z.object({
        status: z.enum(['open', 'paid', 'void', 'uncollectible']).optional(),
        page: z.coerce.number().int().min(1).max(1000).default(1),
      }),
    }),
    async (req, res) => {
      const { status, page } = req.valid.query;
      const q = () => {
        const b = db('invoices as i').join('workspaces as w', 'w.id', 'i.workspace_id');
        if (status) b.where('i.status', status);
        return b;
      };
      const [{ n }] = await q().count({ n: '*' });
      const rows = await q()
        .orderBy('i.id', 'desc')
        .limit(50)
        .offset((page - 1) * 50)
        .select('i.*', 'w.name as workspace_name', 'w.public_id as workspace_public_id');
      res.json({
        total: Number(n),
        invoices: rows.map((i) => ({
          ...serializeInvoice(i),
          workspace: { id: i.workspace_public_id, name: i.workspace_name },
          attempts: i.attempts,
          lastError: i.last_error,
        })),
      });
    },
  );

  // ---------------- payouts ----------------
  r.get('/billing/payouts', requirePlatform('admin.billing.read'), async (req, res) => {
    await releaseCommissions();
    const rows = await db('payouts as p')
      .join('users as u', 'u.id', 'p.user_id')
      .orderBy('p.id', 'desc')
      .limit(200)
      .select('p.*', 'u.name as user_name', 'u.email as user_email');
    res.json({
      payouts: rows.map((p) => ({
        ...serializePayout(p, { withDetails: true }),
        user: { name: p.user_name, email: p.user_email },
      })),
    });
  });
  r.post(
    '/billing/payouts/:id/:action',
    requirePlatform('admin.billing.write'),
    validate({
      params: z.object({
        id: z.string().length(26),
        action: z.enum(['approve', 'reject', 'paid']),
      }),
      body: z.object({ note: z.string().trim().max(300).nullish() }).prefault({}),
    }),
    async (req, res) => {
      const p = await db('payouts').where({ public_id: req.valid.params.id }).first();
      if (!p) throw notFound('Payout');
      const fresh = await processPayout(
        p,
        req.valid.params.action,
        req.ctx.user.id,
        req.valid.body.note ?? null,
      );
      await audit(req, `admin.payout.${req.valid.params.action}`, {
        targetType: 'payout',
        targetId: p.public_id,
      });
      res.json({ payout: serializePayout(fresh) });
    },
  );

  // ---------------- credits and comps ----------------
  r.post(
    '/workspaces/:id/credits',
    requirePlatform('admin.billing.write'),
    validate({
      params: z.object({ id: z.string().length(26) }),
      body: z.object({
        metric: z.enum(['ai_messages', 'voice_minutes', 'image_credits']),
        amount: z.number().int().min(1).max(1e7),
        note: z.string().trim().max(200).nullish(),
      }),
    }),
    async (req, res) => {
      const w = await db('workspaces')
        .where({ public_id: req.valid.params.id })
        .first('id', 'public_id');
      if (!w) throw notFound('Workspace');
      const b = req.valid.body;
      await db('credit_grants').insert({
        workspace_id: w.id,
        metric: b.metric,
        amount: b.amount,
        period: monthKey(),
        source: 'admin',
        note: b.note ?? null,
        granted_by: req.ctx.user.id,
      });
      await audit(req, 'admin.credits.grant', {
        targetType: 'workspace',
        targetId: w.public_id,
        meta: b,
      });
      res.status(201).json({ ok: true });
    },
  );
}

/** Admin plan changes (comps) keep the subscription in step with the workspace's plan. */
export async function syncAdminPlanChange(workspaceId) {
  const ws = await db('workspaces').where({ id: workspaceId }).first();
  const sub = await subscriptionFor(ws);
  const plan = await db('plans').where({ id: ws.plan_id }).first();
  const paid = planPrice(plan, 'monthly', sub.currency) > 0;
  const patch = { plan_id: plan.id };
  if (sub.status !== 'agency') {
    if (!paid)
      Object.assign(patch, {
        status: 'free',
        current_period_start: null,
        current_period_end: null,
      });
    else if (['free', 'canceled'].includes(sub.status))
      Object.assign(patch, {
        status: 'active',
        current_period_start: new Date(),
        current_period_end: periodEnd(new Date(), sub.interval),
      });
  }
  await db('subscriptions').where({ id: sub.id }).update(patch);
}
