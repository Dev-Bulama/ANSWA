/** Dashboard API: the workspace's plan, invoices, payment methods, add-ons and cancellation. */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { notFound } from '../../lib/errors.js';
import { requirePermission } from '../../middleware/tenant.js';
import { workspaceCan } from '../../config/permissions.js';
import { validate } from '../../middleware/validate.js';
import { audit } from '../../lib/audit.js';
import * as svc from './service.js';
import { invoicePdf } from './pdf.js';
import { AppError } from '../../lib/errors.js';
import { normalizePhone } from '../../lib/phone.js';
import * as outreach from './outreach.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const change = z.object({
  planCode: z.string().trim().min(1).max(32),
  interval: z.enum(['monthly', 'yearly']).default('monthly'),
  coupon: z.string().trim().max(40).nullish(),
  useSavedCard: z.boolean().default(false),
});

/** Billing alerts on the signed-in user's phone (D-079): only the owner's number is ever used. */
async function alertsState(req) {
  const user = await db('users').where({ id: req.ctx.user.id }).first();
  return {
    phone: user.phone_e164 ?? null,
    verified: Boolean(user.phone_verified_at),
    prefs: outreach.alertPrefs(user),
    isOwner: req.ctx.role === 'owner',
    available: await outreach.availability(),
  };
}

function registerAlertRoutes(r) {
  r.get('/billing/alerts', async (req, res) => {
    res.json(await alertsState(req));
  });
  r.put(
    '/billing/alerts',
    validate({
      params: WS,
      body: z
        .object({
          sms: z.boolean(),
          whatsapp: z.boolean(),
          calls: z.boolean(),
          usageCalls: z.boolean(),
          connectionCalls: z.boolean(),
          waitingCalls: z.boolean(),
        })
        .partial(),
    }),
    async (req, res) => {
      const user = await db('users').where({ id: req.ctx.user.id }).first();
      await db('users')
        .where({ id: user.id })
        .update({
          billing_alerts: JSON.stringify({ ...outreach.alertPrefs(user), ...req.valid.body }),
        });
      res.json(await alertsState(req));
    },
  );
  r.post(
    '/billing/alerts/phone',
    validate({ params: WS, body: z.object({ phone: z.string().trim().min(6).max(32) }) }),
    async (req, res) => {
      const ws = req.ctx.workspace;
      const phone = normalizePhone(req.valid.body.phone, ws.country ?? 'NG');
      if (!phone)
        throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
          details: { fields: { phone: 'Enter a phone number with its country code' } },
        });
      const r2 = await outreach.startVerification(req.ctx.user, phone);
      if (r2.limited)
        throw new AppError('RATE_LIMITED', 'Too many codes. Please try again in an hour.', 429);
      if (!r2.sent)
        throw new AppError(
          'UNAVAILABLE',
          'Text messages aren’t set up yet. Please try later.',
          503,
        );
      res.json({ sent: true, phone, ...(r2.demoCode ? { demoCode: r2.demoCode } : {}) });
    },
  );
  r.post(
    '/billing/alerts/phone/verify',
    validate({
      params: WS,
      body: z.object({
        code: z
          .string()
          .trim()
          .regex(/^\d{6}$/),
      }),
    }),
    async (req, res) => {
      if (!(await outreach.confirmVerification(req.ctx.user, req.valid.body.code)))
        throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
          details: { fields: { code: 'That code is wrong or has expired' } },
        });
      await audit(req, 'user.phone_verified', {});
      res.json(await alertsState(req));
    },
  );
  r.delete('/billing/alerts/phone', async (req, res) => {
    await db('users')
      .where({ id: req.ctx.user.id })
      .update({ phone_e164: null, phone_verified_at: null });
    res.json(await alertsState(req));
  });
}

export function registerBillingRoutes(r) {
  registerAlertRoutes(r);
  // Renewal reminders and the expired pop-up (D-209): every member sees it; only billing managers act.
  r.get('/billing/status', async (req, res) => {
    res.json({
      status: await svc.renewalStatus(req.ctx.workspace),
      canManage: workspaceCan(req.ctx.role, 'billing.manage'),
    });
  });
  r.post('/billing/renew-now', requirePermission('billing.manage'), async (req, res) => {
    const out = await svc.renewNow(req.ctx.workspace);
    await audit(req, 'billing.renew_now', {
      targetType: 'workspace',
      targetId: req.ctx.workspace.public_id,
    });
    res.json(out);
  });
  r.post('/billing/continue-free', requirePermission('billing.manage'), async (req, res) => {
    await svc.continueOnFree(req.ctx.workspace);
    await audit(req, 'billing.continue_free', {
      targetType: 'workspace',
      targetId: req.ctx.workspace.public_id,
    });
    res.json({ ok: true });
  });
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
  // Pay an invoice by bank transfer to the platform's account (D-114).
  r.post(
    '/billing/invoices/:invoiceId/transfer',
    requirePermission('billing.manage'),
    validate({ params: IP }),
    async (req, res) => {
      const i = await invoice(req);
      const { startInvoiceTransfer, serializeTransfer, transferUrl } =
        await import('../payments/transfer.js');
      const t = await startInvoiceTransfer(req.ctx.workspace, i);
      res.json({
        url: transferUrl(t),
        transfer: await serializeTransfer(t, { withReceipt: false }),
      });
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
