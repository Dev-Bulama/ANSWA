/**
 * Marketers programme (D-213).
 * - A marketer is a user with a `marketers` row and a Marketer ID (e.g. MK7Q2XH4). They sign up at
 *   /app/register?as=marketer (no business workspace), or join from their account.
 * - People enter the ID when they register (or arrive on /app/register?m=ID): the new workspace is linked to the
 *   marketer (`marketer_referrals`, one marketer per workspace, never yourself).
 * - When that workspace pays its first subscription invoice, the marketer earns a flat amount for its plan
 *   (`marketers.perPlan`, default ₦5,000 each), once per person.
 * - Payouts: a marketer asks to withdraw their unpaid earnings once they reach `minWithdrawal` (default ₦25,000).
 *   Staff move it pending → in progress → paid (or rejected, which frees the earnings again).
 */
import crypto from 'node:crypto';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { encrypt, decrypt } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { formatMoney } from '../../lib/money.js';
import { on } from '../../lib/events.js';
import { logger } from '../../lib/logger.js';
import { enqueue } from '../../jobs/queue.js';
import { getSetting } from '../platform/settings.service.js';
import { notifyStaff } from '../notifications/service.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CODE_RE = /^MK[A-Z0-9]{6}$/;
export const PAYOUT_STATUSES = ['pending', 'in_progress', 'paid', 'rejected'];
const OPEN = ['pending', 'in_progress'];

/** "mk 7q2-xh4" → "MK7Q2XH4". */
export const cleanCode = (raw) =>
  String(raw ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');

export const settings = () => getSetting('marketers');

export async function marketerFor(userId) {
  return db('marketers').where({ user_id: userId }).first();
}

/** Make this user a marketer (idempotent). */
export async function becomeMarketer(userId, { phone = null, trx = db } = {}) {
  const existing = await trx('marketers').where({ user_id: userId }).first();
  if (existing) return existing;
  for (let i = 0; i < 20; i += 1) {
    const code = `MK${Array.from(crypto.randomBytes(6), (b) => ALPHABET[b % ALPHABET.length]).join('')}`;
    try {
      await trx('marketers').insert({
        public_id: newPublicId(),
        user_id: userId,
        code,
        phone: phone || null,
      });
      return trx('marketers').where({ user_id: userId }).first();
    } catch (err) {
      if (err.code !== 'ER_DUP_ENTRY') throw err;
      const again = await trx('marketers').where({ user_id: userId }).first();
      if (again) return again;
    }
  }
  throw new Error('Could not create a marketer ID');
}

/** The marketer behind an ID people typed, or an error they can fix. */
export async function findByCode(raw) {
  const code = cleanCode(raw);
  if (!code) return null;
  const m = CODE_RE.test(code) ? await db('marketers').where({ code }).first() : null;
  if (!m || m.status !== 'active')
    throw new AppError(
      'MARKETER_NOT_FOUND',
      'We couldn’t find that marketer ID. Check it, or leave it empty.',
      422,
      {
        details: { fields: { marketerId: 'We couldn’t find that marketer ID' } },
      },
    );
  return m;
}

/** Link a new workspace to the marketer (called at registration). */
export async function recordSignup(marketer, workspace, userId) {
  if (!marketer || marketer.user_id === userId) return null;
  await db('marketer_referrals')
    .insert({ marketer_id: marketer.id, workspace_id: workspace.id, user_id: userId })
    .onConflict('workspace_id')
    .ignore();
  return marketer.id;
}

export function amountFor(cfg, planCode) {
  const v = cfg.perPlan?.[planCode];
  return Number(v ?? cfg.defaultAmount ?? 0);
}

// The first paid subscription earns the marketer the amount for that plan, once per person.
on('billing.invoice_paid', async ({ workspaceId, invoiceId }) => {
  const ref = await db('marketer_referrals')
    .where({ workspace_id: workspaceId, void: false })
    .whereNull('earned_at')
    .first();
  if (!ref) return;
  const cfg = await settings();
  if (!cfg?.enabled) return;
  const inv = await db('invoices').where({ id: invoiceId }).first();
  if (!inv || Number(inv.total) <= 0 || !['subscription', 'change', 'renewal'].includes(inv.kind))
    return;
  const marketer = await db('marketers').where({ id: ref.marketer_id }).first();
  if (!marketer || marketer.status !== 'active') return;
  const plan = await db('workspaces as w')
    .join('plans as p', 'p.id', 'w.plan_id')
    .where('w.id', workspaceId)
    .first('p.code', 'p.name');
  if (!plan || plan.code === 'free') return;
  const amount = amountFor(cfg, plan.code);
  if (!amount) return;
  const done = await db('marketer_referrals')
    .where({ id: ref.id })
    .whereNull('earned_at')
    .update({
      earned_at: new Date(),
      plan_code: plan.code,
      amount,
      currency: cfg.currency ?? 'NGN',
      invoice_id: inv.id,
    });
  if (done)
    await enqueue('notify.email', {
      userId: marketer.user_id,
      title: `You earned ${formatMoney(amount, cfg.currency ?? 'NGN')}`,
      body: `Someone you brought in subscribed to the ${plan.name} plan.`,
      link: '/app/marketer',
    }).catch((err) => logger.warn({ err: err.message }, 'marketer earning email failed'));
});

// ---------------------------------------------------------------- views

const firstName = (n) => String(n ?? '').split(/\s+/)[0] || 'Someone';

/** Subscription state of linked workspaces: { workspaceId → { plan, planCode, status, subscribed } }. */
async function subscriptionsOf(workspaceIds) {
  if (!workspaceIds.length) return {};
  const rows = await db('workspaces as w')
    .leftJoin('plans as p', 'p.id', 'w.plan_id')
    .leftJoin('subscriptions as s', 's.workspace_id', 'w.id')
    .whereIn('w.id', workspaceIds)
    .select('w.id', 'w.name', 'p.code', 'p.name as plan', 's.status');
  return Object.fromEntries(
    rows.map((r) => [
      r.id,
      {
        business: r.name,
        plan: r.plan ?? 'Free',
        planCode: r.code ?? 'free',
        status: r.status ?? null,
        // A paid plan that isn't a trial or cancelled (the subscription row is created lazily).
        subscribed: Boolean(
          r.code && r.code !== 'free' && !['trialing', 'canceled', 'free'].includes(r.status),
        ),
      },
    ]),
  );
}

function balances(refs, currency) {
  const t = { earned: 0, available: 0, requested: 0, paid: 0 };
  for (const r of refs) {
    if (!r.earned_at || r.void) continue;
    const a = Number(r.amount);
    t.earned += a;
    if (!r.payout_id) t.available += a;
    else if (r.payout_status === 'paid') t.paid += a;
    else t.requested += a;
  }
  return Object.fromEntries(
    Object.entries(t).map(([k, v]) => [k, { amount: v, label: formatMoney(v, currency) }]),
  );
}

async function referralRows(marketerIds) {
  return db('marketer_referrals as r')
    .leftJoin('marketer_payouts as p', 'p.id', 'r.payout_id')
    .whereIn('r.marketer_id', marketerIds)
    .orderBy('r.id', 'desc')
    .select('r.*', 'p.status as payout_status');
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
    paidAt: p.paid_at,
    ...(withDetails ? { details } : {}),
  };
}

export const shareLink = (code) => `${env.APP_URL.replace(/\/$/, '')}/app/register?m=${code}`;

/** The marketer's own dashboard. */
export async function dashboard(userId) {
  const m = await marketerFor(userId);
  if (!m) return { marketer: null };
  const cfg = await settings();
  const currency = cfg.currency ?? 'NGN';
  const refs = await referralRows([m.id]);
  const subs = await subscriptionsOf(refs.map((r) => r.workspace_id));
  const users = refs.length
    ? Object.fromEntries(
        (
          await db('users')
            .whereIn('id', refs.map((r) => r.user_id).filter(Boolean))
            .select('id', 'name')
        ).map((u) => [u.id, u.name]),
      )
    : {};
  const payouts = await db('marketer_payouts').where({ marketer_id: m.id }).orderBy('id', 'desc');
  const b = balances(refs, currency);
  return {
    marketer: {
      id: m.public_id,
      code: m.code,
      status: m.status,
      link: shareLink(m.code),
    },
    rules: {
      currency,
      minWithdrawal: {
        amount: Number(cfg.minWithdrawal ?? 0),
        label: formatMoney(cfg.minWithdrawal ?? 0, currency),
      },
      perPlan: Object.fromEntries(
        Object.entries(cfg.perPlan ?? {}).map(([k, v]) => [k, formatMoney(v, currency)]),
      ),
      enabled: Boolean(cfg.enabled),
    },
    stats: {
      signups: refs.length,
      subscribed: refs.filter((r) => subs[r.workspace_id]?.subscribed).length,
      qualified: refs.filter((r) => r.earned_at && !r.void).length,
    },
    balances: b,
    canWithdraw:
      m.status === 'active' &&
      b.available.amount > 0 &&
      b.available.amount >= Number(cfg.minWithdrawal ?? 0),
    people: refs.slice(0, 200).map((r) => ({
      // Only a first name: the businesses' details stay private.
      name: firstName(users[r.user_id]),
      joinedAt: r.created_at,
      plan: subs[r.workspace_id]?.plan ?? 'Free',
      subscribed: Boolean(subs[r.workspace_id]?.subscribed),
      earned: r.earned_at && !r.void ? formatMoney(r.amount, r.currency) : null,
    })),
    payouts: payouts.map((p) => serializePayout(p)),
  };
}

export async function requestPayout(userId, { bankName, accountNumber, accountName }) {
  const m = await marketerFor(userId);
  if (!m) throw new AppError('NOT_A_MARKETER', 'Join as a marketer first', 403);
  if (m.status !== 'active')
    throw new AppError(
      'MARKETER_SUSPENDED',
      'Your marketer account is on hold. Contact support.',
      403,
    );
  const cfg = await settings();
  const currency = cfg.currency ?? 'NGN';
  const min = Number(cfg.minWithdrawal ?? 0);
  return db.transaction(async (trx) => {
    const available = await trx('marketer_referrals')
      .where({ marketer_id: m.id, void: false })
      .whereNotNull('earned_at')
      .whereNull('payout_id')
      .forUpdate();
    if (!available.length)
      throw new AppError(
        'PAYOUT_NOT_QUALIFIED',
        'You can withdraw once someone you brought in has subscribed to a paid plan.',
        422,
      );
    const amount = available.reduce((s, r) => s + Number(r.amount), 0);
    if (amount < min)
      throw new AppError(
        'PAYOUT_TOO_SMALL',
        `The minimum withdrawal is ${formatMoney(min, currency)}. You have ${formatMoney(amount, currency)}.`,
        422,
      );
    const publicId = newPublicId();
    const [id] = await trx('marketer_payouts').insert({
      public_id: publicId,
      marketer_id: m.id,
      amount,
      currency,
      details_enc: encrypt(JSON.stringify({ bankName, accountNumber, accountName })),
    });
    await trx('marketer_referrals')
      .whereIn(
        'id',
        available.map((r) => r.id),
      )
      .update({ payout_id: id });
    const p = await trx('marketer_payouts').where({ id }).first();
    await notifyStaff({
      type: 'marketer_payout',
      title: `Marketer payout requested: ${formatMoney(amount, currency)}`,
      body: `Marketer ${m.code} asked for a payout.`,
      link: '/app/admin/marketers?tab=payouts',
    }).catch(() => null);
    return p;
  });
}

// ---------------------------------------------------------------- admin

export async function adminList({ q = '' } = {}) {
  const cfg = await settings();
  const currency = cfg.currency ?? 'NGN';
  const query = db('marketers as m')
    .join('users as u', 'u.id', 'm.user_id')
    .orderBy('m.id', 'desc')
    .limit(500)
    .select('m.*', 'u.name', 'u.email', 'u.public_id as user_public_id');
  if (q)
    query.where((w) =>
      w
        .where('u.name', 'like', `%${q}%`)
        .orWhere('u.email', 'like', `%${q}%`)
        .orWhere('m.code', cleanCode(q) || q),
    );
  const ms = await query;
  const refs = ms.length ? await referralRows(ms.map((m) => m.id)) : [];
  const subs = await subscriptionsOf(refs.map((r) => r.workspace_id));
  return {
    marketers: ms.map((m) => {
      const mine = refs.filter((r) => r.marketer_id === m.id);
      return {
        id: m.public_id,
        code: m.code,
        name: m.name,
        email: m.email,
        phone: m.phone,
        status: m.status,
        joinedAt: m.created_at,
        signups: mine.length,
        subscribed: mine.filter((r) => subs[r.workspace_id]?.subscribed).length,
        balances: balances(mine, currency),
      };
    }),
  };
}

export async function adminDetail(publicId) {
  const m = await db('marketers as m')
    .join('users as u', 'u.id', 'm.user_id')
    .where('m.public_id', publicId)
    .first('m.*', 'u.name', 'u.email');
  if (!m) throw new AppError('NOT_FOUND', 'Marketer not found', 404);
  const cfg = await settings();
  const refs = await referralRows([m.id]);
  const subs = await subscriptionsOf(refs.map((r) => r.workspace_id));
  const users = refs.length
    ? Object.fromEntries(
        (
          await db('users')
            .whereIn('id', refs.map((r) => r.user_id).filter(Boolean))
            .select('id', 'name', 'email')
        ).map((u) => [u.id, u]),
      )
    : {};
  const wsIds = Object.fromEntries(
    (
      await db('workspaces')
        .whereIn(
          'id',
          refs.map((r) => r.workspace_id),
        )
        .select('id', 'public_id')
    ).map((w) => [w.id, w.public_id]),
  );
  const payouts = await db('marketer_payouts').where({ marketer_id: m.id }).orderBy('id', 'desc');
  return {
    marketer: {
      id: m.public_id,
      code: m.code,
      name: m.name,
      email: m.email,
      phone: m.phone,
      status: m.status,
      note: m.admin_note,
      joinedAt: m.created_at,
      balances: balances(refs, cfg.currency ?? 'NGN'),
    },
    people: refs.map((r) => ({
      name: users[r.user_id]?.name ?? null,
      email: users[r.user_id]?.email ?? null,
      business: subs[r.workspace_id]?.business ?? null,
      workspaceId: wsIds[r.workspace_id] ?? null,
      joinedAt: r.created_at,
      plan: subs[r.workspace_id]?.plan ?? 'Free',
      subscriptionStatus: subs[r.workspace_id]?.status ?? null,
      subscribed: Boolean(subs[r.workspace_id]?.subscribed),
      earned: r.earned_at && !r.void ? formatMoney(r.amount, r.currency) : null,
      void: Boolean(r.void),
      paidOut: r.payout_status === 'paid',
    })),
    payouts: payouts.map((p) => serializePayout(p, { withDetails: true })),
  };
}

export async function setMarketerStatus(publicId, { status, note }) {
  const m = await db('marketers').where({ public_id: publicId }).first();
  if (!m) throw new AppError('NOT_FOUND', 'Marketer not found', 404);
  await db('marketers')
    .where({ id: m.id })
    .update({
      ...(status ? { status } : {}),
      ...(note !== undefined ? { admin_note: note } : {}),
    });
}

export async function adminPayouts({ status = null } = {}) {
  const q = db('marketer_payouts as p')
    .join('marketers as m', 'm.id', 'p.marketer_id')
    .join('users as u', 'u.id', 'm.user_id')
    .orderByRaw("FIELD(p.status, 'pending', 'in_progress', 'paid', 'rejected')")
    .orderBy('p.id', 'desc')
    .limit(300)
    .select('p.*', 'm.code', 'm.public_id as marketer_public_id', 'u.name', 'u.email');
  if (status) q.where('p.status', status);
  const rows = await q;
  const counts = await db('marketer_payouts').select('status').count({ n: '*' }).groupBy('status');
  return {
    payouts: rows.map((p) => ({
      ...serializePayout(p, { withDetails: true }),
      marketer: { id: p.marketer_public_id, code: p.code, name: p.name, email: p.email },
    })),
    counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])),
  };
}

const STATUS_WORDS = {
  pending: 'is pending',
  in_progress: 'is being processed',
  paid: 'has been paid',
  rejected: 'was not approved',
};

/** Staff: set a payout's status. Paid and rejected are final; rejecting frees the earnings again. */
export async function setPayoutStatus(publicId, status, adminId, note = null) {
  const p = await db('marketer_payouts').where({ public_id: publicId }).first();
  if (!p) throw new AppError('NOT_FOUND', 'Payout not found', 404);
  if (!OPEN.includes(p.status))
    throw new AppError('BAD_STATUS', `This payout is already ${p.status.replace('_', ' ')}.`, 409);
  if (p.status === status && note == null) return p;
  await db('marketer_payouts')
    .where({ id: p.id })
    .update({
      status,
      admin_note: note ?? p.admin_note,
      processed_by: adminId,
      processed_at: new Date(),
      ...(status === 'paid' ? { paid_at: new Date() } : {}),
    });
  if (status === 'rejected')
    await db('marketer_referrals').where({ payout_id: p.id }).update({ payout_id: null });
  const m = await db('marketers').where({ id: p.marketer_id }).first();
  if (m && status !== p.status)
    await enqueue('notify.email', {
      userId: m.user_id,
      title: `Your payout of ${formatMoney(p.amount, p.currency)} ${STATUS_WORDS[status]}`,
      body: note ?? '',
      link: '/app/marketer',
    }).catch(() => null);
  return db('marketer_payouts').where({ id: p.id }).first();
}
