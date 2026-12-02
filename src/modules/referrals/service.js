/**
 * Referral programme (D-074): every user has a link (?ref=CODE). A workspace created by someone who
 * arrived through it is attributed to the referrer; each paid invoice in the first N months earns a
 * commission (a share of the amount before tax), held for M days against refunds, then available
 * for a payout request that an admin approves and marks paid.
 */
import crypto from 'node:crypto';
import { db } from '../../db/knex.js';
import { encrypt, decrypt } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { formatMoney } from '../../lib/money.js';
import { on } from '../../lib/events.js';
import { env } from '../../config/env.js';
import { getSetting } from '../platform/settings.service.js';

const DAY = 86400_000;
export const REF_COOKIE = 'ref';
export const CODE = /^[A-Z0-9]{6,16}$/;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export async function codeFor(userId) {
  const u = await db('users').where({ id: userId }).first('referral_code');
  if (u?.referral_code) return u.referral_code;
  for (;;) {
    const code = Array.from(crypto.randomBytes(8), (b) => ALPHABET[b % ALPHABET.length]).join('');
    try {
      await db('users')
        .where({ id: userId })
        .whereNull('referral_code')
        .update({ referral_code: code });
      return (await db('users').where({ id: userId }).first('referral_code')).referral_code;
    } catch (err) {
      if (err.code !== 'ER_DUP_ENTRY') throw err;
    }
  }
}

export const linkFor = (code) => `${env.APP_URL.replace(/\/$/, '')}/?ref=${code}`;

/** Remember a referral code from a marketing visit (30-day cookie). */
export function captureReferral() {
  return async (req, res, next) => {
    const code = String(req.query?.ref ?? '').toUpperCase();
    if (CODE.test(code) && !req.cookies?.[REF_COOKIE]) {
      const cfg = await getSetting('billing').catch(() => null);
      if (cfg?.referral?.enabled && (await db('users').where({ referral_code: code }).first('id')))
        res.cookie(REF_COOKIE, code, {
          maxAge: 30 * DAY,
          httpOnly: true,
          sameSite: 'lax',
          secure: env.APP_URL.startsWith('https'),
        });
    }
    next();
  };
}

/** Attribute a new workspace to the referrer (never yourself). */
export async function recordSignup(code, workspace, userId) {
  if (!code || !CODE.test(String(code))) return null;
  const cfg = await getSetting('billing');
  if (!cfg.referral?.enabled) return null;
  const referrer = await db('users')
    .where({ referral_code: String(code).toUpperCase() })
    .first('id');
  if (!referrer || referrer.id === userId) return null;
  await db('referrals')
    .insert({ referrer_user_id: referrer.id, workspace_id: workspace.id })
    .onConflict('workspace_id')
    .ignore();
  return referrer.id;
}

on('billing.invoice_paid', async ({ workspaceId, invoiceId }) => {
  const ref = await db('referrals').where({ workspace_id: workspaceId }).first();
  if (!ref) return;
  const cfg = await getSetting('billing');
  const r = cfg.referral ?? {};
  if (!r.enabled || !r.commissionPercent) return;
  const inv = await db('invoices').where({ id: invoiceId }).first();
  const base = Number(inv.total) - Number(inv.tax);
  if (base <= 0) return;
  // Referrers who are members of the workspace don't earn on it.
  if (
    await db('workspace_members')
      .where({ workspace_id: workspaceId, user_id: ref.referrer_user_id, via_agency: false })
      .first('id')
  )
    return;
  const first = ref.converted_at ? new Date(ref.converted_at) : new Date();
  if (Date.now() - first.getTime() > (r.months ?? 12) * 31 * DAY) return;
  if (!ref.converted_at)
    await db('referrals')
      .where({ id: ref.id })
      .update({ status: 'converted', converted_at: first });
  await db('referral_commissions')
    .insert({
      referral_id: ref.id,
      user_id: ref.referrer_user_id,
      invoice_id: inv.id,
      amount: Math.round((base * r.commissionPercent) / 100),
      currency: inv.currency,
      status: 'pending',
      available_at: new Date(Date.now() + (r.holdDays ?? 30) * DAY),
    })
    .onConflict('invoice_id')
    .ignore();
});

/** Pending commissions past their hold become available. */
export async function releaseCommissions(now = new Date()) {
  return db('referral_commissions')
    .where({ status: 'pending' })
    .where('available_at', '<=', now)
    .update({ status: 'available' });
}

export async function summary(userId) {
  await releaseCommissions();
  const code = await codeFor(userId);
  const cfg = (await getSetting('billing')).referral ?? {};
  const refs = await db('referrals as r')
    .join('workspaces as w', 'w.id', 'r.workspace_id')
    .where('r.referrer_user_id', userId)
    .orderBy('r.id', 'desc')
    .select('r.status', 'r.created_at', 'r.converted_at', 'w.name');
  const comms = await db('referral_commissions').where({ user_id: userId });
  const totals = {};
  for (const c of comms) {
    const t = (totals[c.currency] ??= { pending: 0, available: 0, paid: 0, requested: 0 });
    if (c.status === 'available' && c.payout_id) t.requested += Number(c.amount);
    else if (t[c.status] !== undefined) t[c.status] += Number(c.amount);
  }
  const payouts = await db('payouts').where({ user_id: userId }).orderBy('id', 'desc');
  return {
    code,
    link: linkFor(code),
    enabled: Boolean(cfg.enabled),
    commissionPercent: cfg.commissionPercent ?? 0,
    months: cfg.months ?? 12,
    holdDays: cfg.holdDays ?? 30,
    minPayout: Object.fromEntries(
      Object.entries(cfg.minPayout ?? {}).map(([k, v]) => [
        k,
        { amount: v, label: formatMoney(v, k) },
      ]),
    ),
    signups: refs.length,
    conversions: refs.filter((r) => r.status === 'converted').length,
    referrals: refs.slice(0, 50).map((r) => ({
      // Only the business's first word, for privacy.
      name: `${String(r.name).split(/\s+/)[0]}…`,
      status: r.status,
      createdAt: r.created_at,
    })),
    balances: Object.entries(totals).map(([currency, t]) => ({
      currency,
      ...Object.fromEntries(
        Object.entries(t).map(([k, v]) => [k, { amount: v, label: formatMoney(v, currency) }]),
      ),
    })),
    payouts: payouts.map(serializePayout),
  };
}

export function serializePayout(p, { withDetails = false } = {}) {
  let details = null;
  if (withDetails && p.details_enc) {
    try {
      details = JSON.parse(decrypt(p.details_enc));
    } catch {
      details = null;
    }
  }
  return {
    id: p.public_id,
    amount: Number(p.amount),
    currency: p.currency,
    label: formatMoney(p.amount, p.currency),
    status: p.status,
    note: p.admin_note,
    createdAt: p.created_at,
    processedAt: p.processed_at,
    ...(withDetails ? { details } : {}),
  };
}

export async function requestPayout(userId, { currency, bankName, accountNumber, accountName }) {
  await releaseCommissions();
  const cfg = (await getSetting('billing')).referral ?? {};
  const available = await db('referral_commissions')
    .where({ user_id: userId, currency, status: 'available' })
    .whereNull('payout_id');
  const amount = available.reduce((s, c) => s + Number(c.amount), 0);
  const min = Number(cfg.minPayout?.[currency] ?? 0);
  if (!amount || amount < min)
    throw new AppError(
      'PAYOUT_TOO_SMALL',
      `You can request a payout once you have at least ${formatMoney(min, currency)} available.`,
      422,
    );
  const publicId = newPublicId();
  const [id] = await db('payouts').insert({
    public_id: publicId,
    user_id: userId,
    amount,
    currency,
    details_enc: encrypt(JSON.stringify({ bankName, accountNumber, accountName })),
  });
  await db('referral_commissions')
    .whereIn(
      'id',
      available.map((c) => c.id),
    )
    .update({ payout_id: id });
  return db('payouts').where({ id }).first();
}

/** Admin: approve, reject (commissions go back to available) or mark paid. */
export async function processPayout(payout, action, adminId, note = null) {
  const next = { approve: 'approved', reject: 'rejected', paid: 'paid' }[action];
  const allowed = {
    approve: ['requested'],
    reject: ['requested', 'approved'],
    paid: ['requested', 'approved'],
  }[action];
  if (!allowed.includes(payout.status))
    throw new AppError('BAD_STATUS', `This payout is already ${payout.status}.`, 409);
  await db('payouts')
    .where({ id: payout.id })
    .update({ status: next, admin_note: note, processed_by: adminId, processed_at: new Date() });
  if (action === 'reject')
    await db('referral_commissions').where({ payout_id: payout.id }).update({ payout_id: null });
  if (action === 'paid')
    await db('referral_commissions').where({ payout_id: payout.id }).update({ status: 'paid' });
  return db('payouts').where({ id: payout.id }).first();
}
