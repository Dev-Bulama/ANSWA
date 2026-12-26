/**
 * Public bank transfer page (D-114): /t/:token shows where to send the money, lets the payer say
 * "I've paid" with their name and a receipt, and waits for the confirmation.
 *   GET  /t/:token           the page
 *   GET  /t/:token/status    JSON for the page's polling
 *   POST /t/:token/claim     JSON { senderName, senderBank?, note?, receipt?: { filename, data } }
 *   POST /t/:token/simulate  Demo Mode only: pretend the money reached a demo account number
 */
import express from 'express';
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { formatMoney } from '../../lib/money.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { getSetting } from '../platform/settings.service.js';
import * as transfers from './transfer.js';

const json = (v, d) => (typeof v === 'string' ? JSON.parse(v) : (v ?? d));
const byIp = (name, limit, windowSec) =>
  rateLimit({ name, limit, windowSec, key: (req) => `${req.ip}:${req.params.token ?? ''}` });
const claimBody = express.json({ limit: '8mb' });

async function pageLook(t) {
  const branding = await getSetting('branding');
  if (t.kind === 'invoice')
    return {
      color: branding.primaryColor || '#4f46e5',
      business: branding.name,
      branding,
      chatUrl: null,
      instructions: (await getSetting('billing')).bankTransfer?.instructions ?? '',
    };
  const ws = await db('workspaces').where({ id: t.workspace_id }).first();
  const { brand } = await import('../commerce/public.js');
  return {
    ...(await brand(ws)),
    instructions: transfers.transferSettings(ws).instructions,
  };
}

const statusView = (t) => ({
  status: t.status,
  returnUrl: t.return_url,
  rejectReason: t.reject_reason,
});

export function registerTransferPages(router) {
  router.get('/t/:token', async (req, res, next) => {
    const t = await transfers.transferByToken(req.params.token);
    if (!t) return next();
    const look = await pageLook(t);
    res.render('pages/transfer', {
      ...look,
      title: `Pay ${formatMoney(t.amount, t.currency)} by bank transfer`,
      t: {
        token: t.token,
        kind: t.kind,
        mode: t.mode,
        demo: t.provider === 'demo',
        code: t.code,
        amount: formatMoney(t.amount, t.currency),
        description: t.description,
        accounts: json(t.accounts, []),
        status: t.status,
        expiresAt: t.expires_at ? new Date(t.expires_at).toISOString() : null,
        senderName: t.sender_name,
        rejectReason: t.reject_reason,
        returnUrl: t.return_url,
      },
    });
  });

  router.get('/t/:token/status', byIp('transfer-status', 240, 600), async (req, res, next) => {
    const t = await transfers.transferByToken(req.params.token);
    if (!t) return next();
    res.set('cache-control', 'no-store').json(statusView(t));
  });

  router.post(
    '/t/:token/claim',
    byIp('transfer-claim', 8, 600),
    claimBody,
    async (req, res, next) => {
      const t = await transfers.transferByToken(req.params.token);
      if (!t) return next();
      try {
        const fresh = await transfers.claimTransfer(t, req.body ?? {});
        res.json(statusView(fresh));
      } catch (err) {
        const status = err instanceof AppError ? err.status : err.name === 'ZodError' ? 422 : 500;
        if (status === 500) req.log?.error?.({ err }, 'transfer claim failed');
        res.status(status).json({
          error: {
            code: err.code ?? 'VALIDATION_FAILED',
            message:
              status === 500
                ? 'Something went wrong. Please try again.'
                : err.name === 'ZodError'
                  ? (err.issues?.[0]?.message ?? 'Check your details')
                  : err.message,
          },
        });
      }
    },
  );

  router.post('/t/:token/simulate', byIp('transfer-sim', 10, 600), async (req, res, next) => {
    const t = await transfers.transferByToken(req.params.token);
    if (!t || t.provider !== 'demo' || t.mode !== 'automatic') return next();
    const { demoPaymentsAllowed } = await import('./service.js');
    if (!demoPaymentsAllowed()) return next();
    if (['awaiting', 'expired'].includes(t.status)) {
      const { settlePayment } = await import('./service.js');
      const p = await db('payments').where({ id: t.payment_id }).first();
      if (p && p.status !== 'succeeded')
        await settlePayment(
          { ...p, status: 'pending' },
          { status: 'succeeded', raw: { demo: true, transfer: t.public_id } },
          { verified: true },
        );
    }
    res.json(statusView(await db('bank_transfers').where({ id: t.id }).first()));
  });
}
