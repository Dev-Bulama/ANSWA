/**
 * The customer's side of a quote or invoice (D-179):
 *   GET  /d/:token           view (marks it viewed)
 *   GET  /d/:token/pdf       download
 *   POST /d/:token/accept    JSON { name, signature? } (quotes)
 *   POST /d/:token/decline   JSON { reason? } (quotes)
 *   POST /d/:token/sign      JSON { name, signature } (invoices that need a signature)
 *   POST /d/:token/pay       form → redirect to the payment page (?method=transfer)
 */
import express from 'express';
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { formatMoney } from '../../lib/money.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { chargingAccount, pendingPaymentFor, reconcilePayment } from '../payments/service.js';
import { transferAvailable } from '../payments/transfer.js';
import * as svc from './service.js';

const byIp = (name, limit, windowSec) =>
  rateLimit({ name, limit, windowSec, key: (req) => `${req.ip}:${req.params.token ?? ''}` });
const body = express.json({ limit: '400kb' });

const api = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    const status = err instanceof AppError ? err.status : err.name === 'ZodError' ? 422 : 500;
    if (status === 500) req.log?.error?.({ err }, 'document api failed');
    res.status(status).json({
      error: {
        code: err.code ?? 'INTERNAL',
        message:
          status === 500
            ? 'Something went wrong. Please try again.'
            : err.name === 'ZodError'
              ? (err.issues?.[0]?.message ?? 'Check your details')
              : err.message,
      },
    });
  }
};

const signSchema = z.object({
  name: z.string().trim().min(2, 'Type your full name').max(160),
  signature: z.string().max(420_000).optional(),
  agree: z.literal(true, { error: 'Tick the box to agree' }).optional(),
});

export function registerDocumentPages(router) {
  router.get('/d/:token', async (req, res, next) => {
    let d = await svc.documentByToken(req.params.token);
    if (!d || d.status === 'draft') return next();
    if (d.kind === 'invoice' && d.status !== 'paid') {
      const pending = await pendingPaymentFor({ documentId: d.id });
      if (pending && (await reconcilePayment(pending)).status === 'succeeded')
        d = await svc.documentByToken(req.params.token);
    }
    await svc.markViewed(d);
    const ws = await db('workspaces').where({ id: d.workspace_id }).first();
    const { brand } = await import('../commerce/public.js');
    const doc = svc.serializeDocument(d);
    const money = (v) => formatMoney(v, d.currency);
    res.render('pages/document', {
      ...(await brand(ws)),
      title: `${d.kind === 'quote' ? 'Quote' : 'Invoice'} ${doc.number} · ${ws.name}`,
      doc,
      money,
      token: d.token,
      canAccept: d.kind === 'quote' && ['sent', 'viewed'].includes(d.status),
      needsSignature:
        d.require_signature &&
        !d.signed_at &&
        !['void', 'paid', 'declined', 'expired'].includes(d.status),
      canPay:
        d.kind === 'invoice' &&
        ['sent', 'viewed', 'accepted'].includes(d.status) &&
        doc.balance > 0,
      gatewayOn: Boolean(await chargingAccount(ws.id, d.currency)),
      transferOn: transferAvailable(ws),
      justPaid: Boolean(
        req.query.reference || req.query.trxref || req.query.tx_ref || req.query.token,
      ),
      error: typeof req.query.error === 'string' ? req.query.error.slice(0, 200) : null,
    });
  });

  router.get('/d/:token/pdf', byIp('doc-pdf', 30, 600), async (req, res, next) => {
    const d = await svc.documentByToken(req.params.token);
    if (!d || d.status === 'draft') return next();
    const pdf = await svc.documentPdf(d);
    res
      .type('application/pdf')
      .set('content-disposition', `inline; filename="${svc.docNumber(d)}.pdf"`)
      .send(pdf);
  });

  router.post(
    '/d/:token/accept',
    byIp('doc-sign', 10, 600),
    body,
    api(async (req, res) => {
      const d = await svc.documentByToken(req.params.token);
      if (!d || d.status === 'draft') throw new AppError('NOT_FOUND', 'Not found', 404);
      const b = signSchema.parse(req.body ?? {});
      const out = await svc.acceptQuote(d, { ...b, ip: req.ip });
      res.json({ ok: true, status: out.status });
    }),
  );
  router.post(
    '/d/:token/sign',
    byIp('doc-sign', 10, 600),
    body,
    api(async (req, res) => {
      const d = await svc.documentByToken(req.params.token);
      if (!d || d.status === 'draft') throw new AppError('NOT_FOUND', 'Not found', 404);
      const b = signSchema.parse(req.body ?? {});
      await svc.signDocument(d, { ...b, ip: req.ip });
      res.json({ ok: true });
    }),
  );
  router.post(
    '/d/:token/decline',
    byIp('doc-sign', 10, 600),
    body,
    api(async (req, res) => {
      const d = await svc.documentByToken(req.params.token);
      if (!d || d.status === 'draft') throw new AppError('NOT_FOUND', 'Not found', 404);
      const b = z.object({ reason: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      await svc.declineQuote(d, b);
      res.json({ ok: true });
    }),
  );
  router.post('/d/:token/pay', byIp('doc-pay', 10, 600), async (req, res, next) => {
    const d = await svc.documentByToken(req.params.token);
    if (!d || d.status === 'draft') return next();
    try {
      const p = await svc.payDocument(d, {
        method: req.query.method === 'transfer' ? 'transfer' : null,
      });
      res.redirect(303, p.checkout_url);
    } catch (err) {
      res.redirect(303, `${svc.docUrl(d)}?error=${encodeURIComponent(err.message)}`);
    }
  });
}
