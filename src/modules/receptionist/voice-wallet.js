/**
 * Prepaid call wallet for AI phone calling (D-217). Minutes on lines that run through the
 * platform's accounts (number pool and/or the platform's ElevenLabs key) are paid from this
 * wallet, never on credit: the business tops up through a normal platform invoice, approves the
 * prices before the line is set up, and when the wallet is empty the AI stops answering on those
 * lines until the next top-up. Balance `workspaces.voice_wallet` (minor units of
 * `voice_wallet_currency`), history `voice_wallet_ledger`.
 */
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { getSetting } from '../platform/settings.service.js';
import { notifyWorkspace } from '../notifications/service.js';
import {
  billingCurrency,
  createInvoice,
  registerInvoiceEffect,
  startCheckout,
} from '../billing/service.js';

export async function priceSettings() {
  return (await getSetting('voice')).aiPhone;
}

/** The wallet's currency: set once, from the billing currency when we have a rate for it. */
export async function walletCurrency(ws) {
  if (ws.voice_wallet_currency) return ws.voice_wallet_currency;
  const s = await priceSettings();
  const bill = billingCurrency(ws);
  return s.usdRate?.[bill] ? bill : s.currency;
}

/** A US-dollar cost as a price in the wallet currency (minor units), with the platform's margin. */
export async function priceOf(usd, currency, { margin = true } = {}) {
  const s = await priceSettings();
  const rate = Number(s.usdRate?.[currency] ?? 0);
  if (!usd || !rate) return 0;
  const m = margin ? 1 + Number(s.marginPercent ?? 0) / 100 : 1;
  return Math.ceil(Number(usd) * rate * 100 * m);
}

export async function walletOf(ws) {
  const w = await db('workspaces')
    .where({ id: ws.id })
    .first('voice_wallet', 'voice_wallet_currency');
  return {
    balance: Number(w?.voice_wallet ?? 0),
    currency: w?.voice_wallet_currency ?? (await walletCurrency(ws)),
  };
}

/** Add (or take, with a negative delta) money; never below zero. Returns { balance, taken }. */
export async function moveWallet(
  ws,
  delta,
  { reason, invoiceId = null, callId = null, note = null },
) {
  const currency = await walletCurrency(ws);
  return db.transaction(async (trx) => {
    const row = await trx('workspaces').where({ id: ws.id }).forUpdate().first('voice_wallet');
    const before = Number(row.voice_wallet ?? 0);
    const after = Math.max(0, before + Number(delta));
    const moved = after - before;
    await trx('workspaces')
      .where({ id: ws.id })
      .update({ voice_wallet: after, voice_wallet_currency: currency });
    if (moved !== 0 || reason === 'topup')
      await trx('voice_wallet_ledger').insert({
        workspace_id: ws.id,
        delta: moved,
        balance_after: after,
        reason,
        invoice_id: invoiceId,
        call_id: callId,
        note: note ? String(note).slice(0, 200) : null,
      });
    return { balance: after, taken: -moved };
  });
}

export async function walletHistory(ws, limit = 20) {
  const rows = await db('voice_wallet_ledger')
    .where({ workspace_id: ws.id })
    .orderBy('id', 'desc')
    .limit(limit);
  return rows.map((r) => ({
    delta: Number(r.delta),
    balance: Number(r.balance_after),
    reason: r.reason,
    note: r.note,
    at: r.created_at,
  }));
}

export async function topUpChoices(ws) {
  const s = await priceSettings();
  const currency = await walletCurrency(ws);
  return { currency, amounts: s.topUps?.[currency] ?? [] };
}

/** Start a top-up: an invoice plus its checkout. */
export async function topUp(ws, amount) {
  const { currency, amounts } = await topUpChoices(ws);
  if (!amounts.includes(amount))
    throw new AppError('VALIDATION_FAILED', 'Pick one of the top-up amounts.', 422);
  const invoice = await createInvoice(ws, {
    kind: 'topup',
    currency,
    lines: [
      {
        kind: 'topup',
        description: 'Phone call credit (AI receptionist)',
        quantity: 1,
        unitAmount: amount,
        amount,
      },
    ],
    meta: { action: 'voice_wallet', amount },
  });
  return {
    invoice,
    ...(await startCheckout(ws, invoice, { returnPath: 'receptionist/numbers?phone=1' })),
  };
}

const lowTold = new Map();
/** Tell the owner once a day when the wallet runs low or empty. */
export async function warnIfLow(ws, balance) {
  const s = await priceSettings();
  const currency = await walletCurrency(ws);
  const low = Number(s.lowBalance?.[currency] ?? 0);
  if (balance > low) return;
  const key = `${ws.id}:${balance <= 0 ? 'empty' : 'low'}`;
  if (Date.now() - (lowTold.get(key) ?? 0) < 24 * 3600_000) return;
  lowTold.set(key, Date.now());
  await notifyWorkspace(ws.id, ['owner', 'admin'], {
    type: 'billing',
    title: balance <= 0 ? 'Your phone call credit has run out' : 'Your phone call credit is low',
    body:
      balance <= 0
        ? 'The AI receptionist has stopped answering on lines paid from your call credit. Top up to switch it back on.'
        : 'Top up soon so the AI receptionist keeps answering your calls.',
    link: `/app/w/${ws.public_id}/receptionist/numbers?phone=1`,
  }).catch((err) => logger.warn({ err: err.message }, 'wallet notice failed'));
}

// Paid: add the money once (an invoice is only marked paid once), then switch paused lines back on.
registerInvoiceEffect('voice_wallet', async (ws, invoice, meta) => {
  await moveWallet(ws, Number(meta.amount) || Number(invoice.total) || 0, {
    reason: 'topup',
    invoiceId: invoice.id,
    note: 'Top-up',
  });
  const { resumeLines } = await import('./ai-phone.js');
  await resumeLines(ws).catch((err) => logger.warn({ err: err.message }, 'resume lines failed'));
});
