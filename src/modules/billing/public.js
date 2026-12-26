/**
 * Public billing pages and webhooks:
 *   /billing/return/:reference      back from the gateway: re-verify server-to-server, then redirect
 *   /billing/invoice/:token         hosted invoice with a Pay button (links in dunning emails)
 *   /billing/invoice/:token.pdf     invoice / receipt PDF
 *   /billing/demo-pay/:reference    Demo Mode stand-in for the gateway's payment page
 *   /webhooks/billing/:gateway      signed gateway events (raw body), each stored once
 */
import express from 'express';
import { db } from '../../db/knex.js';
import { logger } from '../../lib/logger.js';
import { formatMoney } from '../../lib/money.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { getSetting } from '../platform/settings.service.js';
import { billingDriver } from '../../adapters/billing/index.js';
import * as svc from './service.js';
import { demoMoneyAllowed } from '../../lib/demoMoney.js';
import { invoicePdf } from './pdf.js';

const form = express.urlencoded({ extended: false, limit: '4kb' });
const GATEWAY_LABEL = {
  paystack: 'Paystack',
  flutterwave: 'Flutterwave',
  stripe: 'Stripe',
  demo: 'a demo checkout',
};

async function look() {
  const branding = await getSetting('branding');
  return {
    color: branding.primaryColor || '#4f46e5',
    business: branding.name,
    branding,
    chatUrl: null,
  };
}

async function backUrl(payment, to = 'billing') {
  const ws = await db('workspaces').where({ id: payment.workspace_id }).first('public_id');
  const safe = /^(billing(\/[a-z-]+)?|domains)$/.test(to) ? to : 'billing';
  return `/app/w/${ws.public_id}/${safe}`;
}

/** The platform takes bank transfers for this invoice's currency (D-114). */
export async function transferOffered(inv) {
  const bt = (await getSetting('billing')).bankTransfer ?? {};
  return Boolean(
    bt.enabled && (bt.accounts ?? []).some((a) => !a.currency || a.currency === inv.currency),
  );
}

export function registerBillingPages(router) {
  router.get('/billing/return/:reference', async (req, res, next) => {
    const p = await db('billing_payments')
      .where({ reference: String(req.params.reference) })
      .first();
    if (!p) return next();
    const fresh = await svc.confirmPayment(p);
    const state =
      fresh.status === 'succeeded' ? 'paid' : fresh.status === 'failed' ? 'failed' : 'pending';
    res.redirect(303, `${await backUrl(p, String(req.query.to ?? 'billing'))}?payment=${state}`);
  });

  router.get('/billing/invoice/:token.pdf', async (req, res, next) => {
    const inv = await db('invoices')
      .where({ pay_token: String(req.params.token) })
      .first();
    if (!inv) return next();
    res
      .set('content-type', 'application/pdf')
      .set('content-disposition', `inline; filename="${inv.number}.pdf"`)
      .set('cache-control', 'private, no-store')
      .send(await invoicePdf(inv));
  });

  const page = async (res, inv, notice = null) => {
    const s = svc.serializeInvoice(inv);
    const gateway = await svc.gatewayFor(inv.currency).catch(() => null);
    res.render('pages/billing-invoice', {
      ...(await look()),
      title: `Invoice ${inv.number}`,
      inv: s,
      token: inv.pay_token,
      money: (v) => formatMoney(v, inv.currency),
      gatewayLabel: GATEWAY_LABEL[gateway] ?? 'our payment partner',
      hasGateway: Boolean(gateway),
      transferOn: await transferOffered(inv),
      notice,
    });
  };

  router.get('/billing/invoice/:token', async (req, res, next) => {
    const inv = await db('invoices')
      .where({ pay_token: String(req.params.token) })
      .first();
    if (!inv) return next();
    await page(res, inv);
  });

  router.post(
    '/billing/invoice/:token/pay',
    rateLimit({
      name: 'invoice-pay',
      limit: 10,
      windowSec: 600,
      key: (req) => `${req.ip}:${req.params.token}`,
    }),
    async (req, res, next) => {
      const inv = await db('invoices')
        .where({ pay_token: String(req.params.token) })
        .first();
      if (!inv) return next();
      try {
        const ws = await db('workspaces').where({ id: inv.workspace_id }).first();
        const r = await svc.startCheckout(ws, inv);
        if (r.paid) return res.redirect(303, `/billing/invoice/${inv.pay_token}`);
        res.redirect(303, r.url);
      } catch (err) {
        await page(res.status(err.status ?? 500), inv, {
          kind: 'bad',
          text: err.expose === false ? 'Something went wrong.' : err.message,
        });
      }
    },
  );

  router.post(
    '/billing/invoice/:token/transfer',
    rateLimit({
      name: 'invoice-transfer',
      limit: 10,
      windowSec: 600,
      key: (req) => `${req.ip}:${req.params.token}`,
    }),
    async (req, res, next) => {
      const inv = await db('invoices')
        .where({ pay_token: String(req.params.token) })
        .first();
      if (!inv) return next();
      try {
        const ws = await db('workspaces').where({ id: inv.workspace_id }).first();
        const { startInvoiceTransfer } = await import('../payments/transfer.js');
        const t = await startInvoiceTransfer(ws, inv);
        res.redirect(303, `/t/${t.token}`);
      } catch (err) {
        await page(res.status(err.status ?? 500), inv, {
          kind: 'bad',
          text: err.expose === false ? 'Something went wrong.' : err.message,
        });
      }
    },
  );

  // ---------------- Demo Mode checkout ----------------
  const demoPayment = async (reference) => {
    if (!svc.demoBillingAllowed()) return null;
    const p = await db('billing_payments')
      .where({ reference: String(reference), gateway: 'demo' })
      .first();
    if (!p) return null;
    const inv = await db('invoices').where({ id: p.invoice_id }).first();
    return { p, inv };
  };
  router.get('/billing/demo-pay/:reference', async (req, res, next) => {
    const d = await demoPayment(req.params.reference);
    if (!d) return next();
    res.render('pages/billing-demo-pay', {
      ...(await look()),
      title: 'Demo payment',
      amount: formatMoney(d.p.amount, d.p.currency),
      what: `${svc.serializeInvoice(d.inv).lines[0]?.description ?? 'Subscription'} · invoice ${d.inv.number}`,
      reference: d.p.reference,
      status: d.p.status,
      back: `/billing/return/${d.p.reference}`,
    });
  });
  router.post(
    '/billing/demo-pay/:reference',
    rateLimit({ name: 'billing-demo-pay', limit: 30, windowSec: 600 }),
    form,
    async (req, res, next) => {
      const d = await demoPayment(req.params.reference);
      if (!d || !demoMoneyAllowed()) return next();
      if (d.p.status === 'pending') {
        const action = String(req.body?.action ?? '');
        const ok = action.startsWith('pay');
        await db('billing_payments')
          .where({ id: d.p.id })
          .update({
            raw: JSON.stringify({
              demoStatus: ok ? 'succeeded' : 'failed',
              demoLast4: action === 'pay_decline_later' ? '0002' : '4242',
            }),
          });
      }
      res.redirect(303, `/billing/return/${d.p.reference}`);
    },
  );
}

export const billingWebhooksRouter = express.Router();
billingWebhooksRouter.use(rateLimit({ name: 'billing-webhooks', limit: 600, windowSec: 60 }));
billingWebhooksRouter.post(
  '/:gateway',
  express.raw({ type: '*/*', limit: '1mb' }),
  async (req, res) => {
    const gateway = String(req.params.gateway);
    if (!['paystack', 'flutterwave', 'stripe'].includes(gateway)) return res.sendStatus(404);
    try {
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
      const headers = Object.fromEntries(
        Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v[0] : v]),
      );
      const driver = await billingDriver(gateway);
      if (driver.gateway !== gateway || !driver.verifySignature(raw, headers))
        return res.sendStatus(401);
      const events = driver.parse(JSON.parse(raw.toString('utf8') || '{}'));
      for (const ev of events) {
        try {
          await db('billing_events').insert({
            gateway,
            event_id: String(ev.eventId).slice(0, 191),
          });
        } catch {
          continue; // already handled
        }
        const p = await db('billing_payments').where({ reference: ev.reference, gateway }).first();
        if (!p) continue;
        if (ev.providerRef && !p.provider_ref)
          await db('billing_payments').where({ id: p.id }).update({ provider_ref: ev.providerRef });
        // Never trust the webhook alone: confirm with the gateway's API.
        await svc.confirmPayment(await db('billing_payments').where({ id: p.id }).first());
      }
      res.sendStatus(200);
    } catch (err) {
      logger.error({ err, gateway }, 'billing webhook failed');
      res.sendStatus(500);
    }
  },
);
