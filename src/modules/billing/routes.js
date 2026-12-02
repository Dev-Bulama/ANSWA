/** Dashboard API: the workspace's plan, invoices, payment methods, add-ons and cancellation. */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { notFound } from '../../lib/errors.js';
import { requirePermission } from '../../middleware/tenant.js';
import { validate } from '../../middleware/validate.js';
import { audit } from '../../lib/audit.js';
import * as svc from './service.js';
import { invoicePdf } from './pdf.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const change = z.object({
  planCode: z.string().trim().min(1).max(32),
  interval: z.enum(['monthly', 'yearly']).default('monthly'),
  coupon: z.string().trim().max(40).nullish(),
  useSavedCard: z.boolean().default(false),
});

export function registerBillingRoutes(r) {
  r.get('/billing', requirePermission('settings.manage'), async (req, res) => {
    res.json(await svc.overview(req.ctx.workspace));
  });
  r.get('/billing/plans', requirePermission('settings.manage'), async (req, res) => {
    const ws = req.ctx.workspace;
    const sub = await svc.subscriptionFor(ws);
    const currency = ['active', 'past_due'].includes(sub.status)
      ? sub.currency
      : svc.billingCurrency(ws);
    const plan = await db('plans').where({ id: sub.plan_id }).first('code');
    res.json({
      plans: await svc.publicPlans(currency),
      currency,
      current: { code: plan.code, interval: sub.interval, status: sub.status },
    });
  });
  r.post(
    '/billing/quote',
    requirePermission('settings.manage'),
    validate({ params: WS, body: change }),
    async (req, res) => {
      const b = req.valid.body;
      res.json({
        quote: await svc.quote(req.ctx.workspace, {
          planCode: b.planCode,
          interval: b.interval,
          couponCode: b.coupon,
        }),
      });
    },
  );
  r.post(
    '/billing/change',
    requirePermission('billing.manage'),
    validate({ params: WS, body: change }),
    async (req, res) => {
      const b = req.valid.body;
      const out = await svc.changePlan(req.ctx.workspace, req.ctx.user, {
        planCode: b.planCode,
        interval: b.interval,
        couponCode: b.coupon,
        useSavedCard: b.useSavedCard,
      });
      await audit(req, 'billing.change', {
        targetType: 'workspace',
        targetId: req.ctx.workspace.public_id,
        meta: { planCode: b.planCode, interval: b.interval },
      });
      res.json(out);
    },
  );
  r.get('/billing/cancel', requirePermission('billing.manage'), async (req, res) => {
    res.json({ reasons: svc.CANCEL_REASONS, offer: await svc.retentionOffer(req.ctx.workspace) });
  });
  r.post(
    '/billing/cancel',
    requirePermission('billing.manage'),
    validate({
      params: WS,
      body: z.object({
        reason: z.enum(Object.keys(svc.CANCEL_REASONS)),
        feedback: z.string().trim().max(1000).nullish(),
        acceptOffer: z.boolean().default(false),
      }),
    }),
    async (req, res) => {
      const out = await svc.cancel(req.ctx.workspace, req.valid.body);
      await audit(req, out.kept ? 'billing.retention_accepted' : 'billing.cancel', {
        targetType: 'workspace',
        targetId: req.ctx.workspace.public_id,
        meta: { reason: req.valid.body.reason },
      });
      res.json(out);
    },
  );
  r.post('/billing/resume', requirePermission('billing.manage'), async (req, res) => {
    await svc.resume(req.ctx.workspace);
    res.json({ ok: true });
  });
  r.post(
    '/billing/addons',
    requirePermission('billing.manage'),
    validate({
      params: WS,
      body: z.object({
        key: z.string().trim().min(1).max(40),
        quantity: z.number().int().min(0).max(100).default(1),
      }),
    }),
    async (req, res) => {
      const out = await svc.buyAddon(req.ctx.workspace, req.valid.body);
      res.json({ ...out, invoice: out.invoice ? svc.serializeInvoice(out.invoice) : undefined });
    },
  );
  r.put(
    '/billing/overage',
    requirePermission('billing.manage'),
    validate({ params: WS, body: z.object({ allow: z.boolean() }) }),
    async (req, res) => {
      await svc.subscriptionFor(req.ctx.workspace);
      await db('subscriptions')
        .where({ workspace_id: req.ctx.workspace.id })
        .update({ allow_overage: req.valid.body.allow });
      res.json({ ok: true });
    },
  );
  r.put(
    '/billing/details',
    requirePermission('billing.manage'),
    validate({
      params: WS,
      body: z.object({
        legalName: z.string().trim().max(160),
        email: z.union([z.email().max(191), z.literal('')]),
        address: z.string().trim().max(400),
        taxId: z.string().trim().max(60),
      }),
    }),
    async (req, res) => {
      const fresh = await db('workspaces').where({ id: req.ctx.workspace.id }).first('settings');
      const settings =
        typeof fresh.settings === 'string' ? JSON.parse(fresh.settings) : (fresh.settings ?? {});
      settings.billing = req.valid.body;
      await db('workspaces')
        .where({ id: req.ctx.workspace.id })
        .update({ settings: JSON.stringify(settings) });
      res.json({ details: settings.billing });
    },
  );
  const method = async (req) => {
    const m = await req.ctx.repo
      .table('payment_methods')
      .where({ public_id: req.valid.params.methodId, status: 'active' })
      .first();
    if (!m) throw notFound('Payment method');
    return m;
  };
  const MP = z.object({ ws: ULID, methodId: ULID });
  r.delete(
    '/billing/methods/:methodId',
    requirePermission('billing.manage'),
    validate({ params: MP }),
    async (req, res) => {
      const m = await method(req);
      await req.ctx.repo
        .table('payment_methods')
        .where({ id: m.id })
        .update({ status: 'removed', is_default: false });
      await db('subscriptions')
        .where({ workspace_id: req.ctx.workspace.id, payment_method_id: m.id })
        .update({ payment_method_id: null });
      res.json({ ok: true });
    },
  );
  r.post(
    '/billing/methods/:methodId/default',
    requirePermission('billing.manage'),
    validate({ params: MP }),
    async (req, res) => {
      const m = await method(req);
      await req.ctx.repo.table('payment_methods').update({ is_default: false });
      await req.ctx.repo.table('payment_methods').where({ id: m.id }).update({ is_default: true });
      await db('subscriptions')
        .where({ workspace_id: req.ctx.workspace.id })
        .update({ payment_method_id: m.id });
      res.json({ ok: true });
    },
  );
  const IP = z.object({ ws: ULID, invoiceId: ULID });
  const invoice = async (req) => {
    const i = await req.ctx.repo
      .table('invoices')
      .where({ public_id: req.valid.params.invoiceId })
      .first();
    if (!i) throw notFound('Invoice');
    return i;
  };
  r.post(
    '/billing/invoices/:invoiceId/pay',
    requirePermission('billing.manage'),
    validate({
      params: IP,
      body: z.object({ useSavedCard: z.boolean().default(false) }).prefault({}),
    }),
    async (req, res) => {
      const i = await invoice(req);
      const ws = req.ctx.workspace;
      if (req.valid.body.useSavedCard) {
        const m = await svc.defaultMethod(ws);
        if (m) {
          const r = await svc.chargeSaved(ws, i, m);
          if (r.status === 'succeeded') return res.json({ paid: true });
        }
      }
      res.json(await svc.startCheckout(ws, i));
    },
  );
  r.get(
    '/billing/invoices/:invoiceId/pdf',
    requirePermission('settings.manage'),
    validate({ params: IP }),
    async (req, res) => {
      const i = await invoice(req);
      res
        .set('content-type', 'application/pdf')
        .set('content-disposition', `attachment; filename="${i.number}.pdf"`)
        .send(await invoicePdf(i));
    },
  );
}
