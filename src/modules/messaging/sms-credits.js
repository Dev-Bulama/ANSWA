/**
 * Prepaid SMS credits for platform SMS (D-156).
 *
 * A plan includes `sms_messages` a month. On top of that a business can buy credit packs (admin sets them
 * in Admin → Messaging → Platform SMS). Credits never expire and are only used once the month's
 * allowance is spent: 1 credit = one 160-character SMS page. Packs are paid through a normal platform
 * invoice, so every billing gateway (card, bank transfer…) works. Balance: `workspaces.sms_credits`,
 * history: `sms_credit_ledger`.
 */
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { getSetting } from '../platform/settings.service.js';
import { SETTING_DEFAULTS } from '../../config/defaults.js';
import {
  billingCurrency,
  createInvoice,
  registerInvoiceEffect,
  startCheckout,
} from '../billing/service.js';

/** The admin's credit settings: { enabled, packs: [{ units, prices }] }. */
export async function creditSettings() {
  const cfg = (await getSetting('messaging'))?.platformSms?.credits;
  return { ...SETTING_DEFAULTS.messaging.platformSms.credits, ...(cfg ?? {}) };
}

export async function creditBalance(workspaceId) {
  const w = await db('workspaces').where({ id: workspaceId }).first('sms_credits');
  return Number(w?.sms_credits ?? 0);
}

/** Packs priced in the workspace's billing currency (packs without a price there are hidden). */
export async function creditPacks(ws) {
  const cfg = await creditSettings();
  if (!cfg.enabled) return [];
  const currency = billingCurrency(ws);
  return (cfg.packs ?? [])
    .map((p, i) => ({
      index: i,
      units: p.units,
      price: Number(p.prices?.[currency] ?? 0),
      currency,
    }))
    .filter((p) => p.units > 0 && p.price > 0);
}

/** Add (or with a negative delta, take) credits and write the ledger. Returns the new balance. */
export async function addCredits(workspaceId, delta, { reason, invoiceId = null, note = null }) {
  return db.transaction(async (trx) => {
    await trx('workspaces')
      .where({ id: workspaceId })
      .update({ sms_credits: trx.raw('GREATEST(0, sms_credits + ?)', [delta]) });
    const balance = Number(
      (await trx('workspaces').where({ id: workspaceId }).first('sms_credits')).sms_credits,
    );
    await trx('sms_credit_ledger').insert({
      workspace_id: workspaceId,
      delta,
      balance_after: balance,
      reason,
      invoice_id: invoiceId,
      note: note ? String(note).slice(0, 200) : null,
    });
    return balance;
  });
}

/**
 * Use `n` credits for a send. Only takes them when the balance covers it (atomic), so two workers can't
 * spend the same credit. Returns true when taken.
 */
export async function useCredits(workspaceId, n, note = null) {
  if (n <= 0) return true;
  const took = await db('workspaces')
    .where({ id: workspaceId })
    .where('sms_credits', '>=', n)
    .decrement('sms_credits', n);
  if (!took) return false;
  const balance = await creditBalance(workspaceId);
  await db('sms_credit_ledger').insert({
    workspace_id: workspaceId,
    delta: -n,
    balance_after: balance,
    reason: 'send',
    note,
  });
  return true;
}

/** Recent ledger rows for the dashboard. */
export async function creditHistory(workspaceId, limit = 20) {
  const rows = await db('sms_credit_ledger')
    .where({ workspace_id: workspaceId })
    .whereNot('reason', 'send')
    .orderBy('id', 'desc')
    .limit(limit);
  const spent = await db('sms_credit_ledger')
    .where({ workspace_id: workspaceId, reason: 'send' })
    .sum({ n: 'delta' })
    .first();
  return {
    entries: rows.map((r) => ({
      delta: r.delta,
      balance: r.balance_after,
      reason: r.reason,
      note: r.note,
      at: r.created_at,
    })),
    used: Math.abs(Number(spent?.n ?? 0)),
  };
}

/** Start buying a pack: an invoice plus the checkout to pay it. */
export async function buyCredits(ws, packIndex) {
  const pack = (await creditPacks(ws)).find((p) => p.index === packIndex);
  if (!pack) throw new AppError('NOT_FOUND', 'That SMS pack isn’t available.', 404);
  const label = `${pack.units.toLocaleString('en')} SMS credits`;
  const invoice = await createInvoice(ws, {
    kind: 'topup',
    currency: pack.currency,
    lines: [
      {
        kind: 'topup',
        description: label,
        quantity: 1,
        unitAmount: pack.price,
        amount: pack.price,
      },
    ],
    meta: { action: 'sms_credits', units: pack.units, label },
  });
  return { invoice, ...(await startCheckout(ws, invoice, { returnPath: 'campaigns/bulk-sms' })) };
}

// Paid: add the credits once (the invoice is only marked paid once).
registerInvoiceEffect('sms_credits', async (ws, invoice, meta) => {
  await addCredits(ws.id, Number(meta.units) || 0, {
    reason: 'purchase',
    invoiceId: invoice.id,
    note: meta.label ?? null,
  });
});
