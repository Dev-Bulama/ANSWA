/**
 * Deliverability and abuse protection for business email (Phase 9B, D-096). The aim is to protect the
 * platform's sending reputation:
 *
 *   - suppression list per workspace (bounces, complaints, manual)
 *   - daily cap = min(plan emails_per_day, warm-up step for the domain's age); hourly cap = share of it
 *   - automatic pause on abuse signals: bounce or complaint rate over threshold, a sudden volume spike,
 *     or spam-like content. A paused domain lands in the admin review queue.
 */
import { db } from '../../db/knex.js';
import { emailLink } from './links.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { effectiveLimits } from '../billing/limits.js';
import { getSetting } from '../platform/settings.service.js';
import { notifyWorkspace, notifyStaff } from '../notifications/service.js';

const SENT = ['queued', 'sent', 'delivered', 'bounced', 'complained'];

export async function suppressed(workspaceId, addresses) {
  if (!addresses.length) return new Set();
  const rows = await db('email_suppressions')
    .where({ workspace_id: workspaceId })
    .whereIn(
      'address',
      addresses.map((a) => a.toLowerCase()),
    )
    .pluck('address');
  return new Set(rows);
}

export async function suppress(workspaceId, address, reason, detail = null) {
  await db('email_suppressions')
    .insert({ workspace_id: workspaceId, address: String(address).toLowerCase(), reason, detail })
    .onConflict(['workspace_id', 'address'])
    .merge(['reason', 'detail']);
}

/** Today's and this hour's caps for a domain. */
export async function sendCaps(ws, d) {
  const cfg = await getSetting('businessEmail');
  const { limits } = await effectiveLimits(ws);
  const plan = limits.emails_per_day ?? 0;
  const ageDays = d.warmup_started_at
    ? Math.floor((Date.now() - new Date(d.warmup_started_at).getTime()) / 86_400_000)
    : 0;
  // Warm-up protects our shared sending service; a connected mailbox sends through its own provider.
  const warm =
    d.option !== 'mailbox' && ageDays < cfg.warmup.length ? cfg.warmup[ageDays] : Infinity;
  const daily = Math.min(plan, warm);
  return {
    daily,
    hourly: Math.max(10, Math.ceil(daily * cfg.hourlyShare)),
    warmingUp: warm < plan,
    warmupDay: ageDays + 1,
  };
}

async function sentSince(workspaceId, since) {
  const r = await db('email_messages')
    .where({ workspace_id: workspaceId, direction: 'out' })
    .whereIn('status', SENT)
    .where('sent_at', '>=', since)
    .count({ n: '*' })
    .first();
  return Number(r.n);
}

/** Throw when sending `n` more emails now would break a cap or the domain is paused. */
export async function assertCanSend(ws, d, n = 1) {
  if (d.sending_paused_at)
    throw new AppError(
      'EMAIL_PAUSED',
      d.review_status === 'suspended'
        ? 'Sending from this domain is suspended. Please contact support.'
        : 'Sending from this domain is paused while our team reviews it. You can still read and receive email.',
      423,
    );
  if (d.option === 'mailbox') {
    // Mailbox-provider domains send only through a connected mailbox (D-104).
    const { hasConnection } = await import('./connected.js');
    if (!(await hasConnection(d.id)))
      throw new AppError(
        'EMAIL_NOT_READY',
        `Connect a ${d.domain} mailbox first (Business Email → Domains → ${d.domain}).`,
        409,
      );
  } else if (!d.sending_verified_at)
    throw new AppError(
      'EMAIL_NOT_READY',
      'This domain isn’t verified for sending yet. Finish the DNS step first.',
      409,
    );
  const caps = await sendCaps(ws, d);
  const [day, hour] = await Promise.all([
    sentSince(ws.id, new Date(Date.now() - 86_400_000)),
    sentSince(ws.id, new Date(Date.now() - 3_600_000)),
  ]);
  if (day + n > caps.daily)
    throw new AppError(
      'EMAIL_DAILY_LIMIT',
      caps.warmingUp
        ? `New domains start slowly so inboxes learn to trust them: day ${caps.warmupDay} allows ${caps.daily} emails. The limit grows every day.`
        : `You’ve reached today’s limit of ${caps.daily} emails. Upgrade for a higher limit, or try again tomorrow.`,
      429,
      caps.warmingUp ? {} : { cta: ['upgrade'] },
    );
  if (hour + n > caps.hourly)
    throw new AppError(
      'EMAIL_HOURLY_LIMIT',
      `That’s a lot of email in one hour (limit ${caps.hourly}). Please wait a little before sending more. For newsletters use Campaigns.`,
      429,
    );
}

export async function pauseDomain(d, reason) {
  if (d.sending_paused_at) return false;
  await db('email_domains').where({ id: d.id }).update({
    sending_paused_at: new Date(),
    pause_reason: reason,
    review_status: 'pending',
    status: 'paused',
  });
  logger.warn({ domain: d.domain, reason }, 'business email sending paused');
  await notifyWorkspace(d.workspace_id, ['owner', 'admin'], {
    type: 'email_ready',
    title: `Sending from ${d.domain} is paused`,
    body: `${reason} Our team will review it shortly. You can still receive and read email.`,
    link: await emailLink(d.workspace_id, `domains/${d.public_id}`),
  });
  await notifyStaff({
    type: 'email_review',
    title: `Email sending paused: ${d.domain}`,
    body: reason,
    link: '/app/admin/email',
  }).catch(() => {});
  return true;
}

/** Look at the last 7 days of a domain's sending and pause it on abuse signals. */
export async function evaluateDomain(d) {
  if (d.sending_paused_at || d.review_status === 'cleared') return null;
  const cfg = (await getSetting('businessEmail')).abuse;
  const since = new Date(Date.now() - 7 * 86_400_000);
  const rows = await db('email_messages as m')
    .join('email_threads as t', 't.id', 'm.thread_id')
    .where({ 't.domain_id': d.id, 'm.direction': 'out' })
    .whereIn('m.status', SENT)
    .where('m.sent_at', '>=', since)
    .select(
      db.raw('COUNT(*) as n'),
      db.raw("SUM(m.status = 'bounced') as bounced"),
      db.raw("SUM(m.status = 'complained') as complained"),
      db.raw('SUM(m.sent_at >= ?) as last_hour', [new Date(Date.now() - 3_600_000)]),
    )
    .first();
  const n = Number(rows?.n ?? 0);
  const bounced = Number(rows?.bounced ?? 0);
  const complained = Number(rows?.complained ?? 0);
  const lastHour = Number(rows?.last_hour ?? 0);
  let reason = null;
  if (n >= cfg.minSample && bounced / n > cfg.bounceRate)
    reason = `${Math.round((bounced / n) * 100)}% of recent emails bounced (limit ${Math.round(cfg.bounceRate * 100)}%).`;
  else if (n >= cfg.minSample && complained / n > cfg.complaintRate)
    reason = `${complained} recipients marked recent emails as spam.`;
  else if (lastHour >= cfg.spikeMin && lastHour > (cfg.spikeFactor * n) / (7 * 24))
    reason = `Sending jumped to ${lastHour} emails in the last hour, far above normal.`;
  if (reason) await pauseDomain(d, reason);
  return { n, bounced, complained, lastHour, reason };
}

/** A bounce/complaint/delivery event from the sending provider. */
export async function recordDeliveryEvent({ providerId, type, recipient, detail }) {
  const bare = String(providerId ?? '').replace(/^<|>$/g, '');
  const m = bare
    ? await db('email_messages')
        .whereIn('provider_id', [bare, `<${bare}>`])
        .where({ direction: 'out' })
        .first()
    : null;
  const ws = m?.workspace_id;
  if (!ws) {
    // Campaign emails sent from the business's own domain (D-215) aren't threads.
    const { recordCampaignEvent } = await import('../campaigns/email.js');
    return recordCampaignEvent({ providerId, type, recipient, detail });
  }
  const status = { delivered: 'delivered', bounce: 'bounced', complaint: 'complained' }[type];
  if (status && !(status === 'delivered' && ['bounced', 'complained'].includes(m.status)))
    await db('email_messages')
      .where({ id: m.id })
      .update({
        status,
        error: type === 'bounce' ? String(detail ?? 'Bounced').slice(0, 500) : m.error,
      });
  if (m.message_id)
    await db('messages')
      .where({ id: m.message_id })
      .update(
        type === 'bounce'
          ? { status: 'failed', error: 'Email bounced' }
          : type === 'delivered'
            ? { status: 'delivered' }
            : {},
      );
  if (recipient && (type === 'bounce' || type === 'complaint'))
    await suppress(ws, recipient, type === 'bounce' ? 'bounce' : 'complaint', detail);
  const thread = await db('email_threads').where({ id: m.thread_id }).first('domain_id');
  const d = thread && (await db('email_domains').where({ id: thread.domain_id }).first());
  if (d && type !== 'delivered') await evaluateDomain(d);
  return true;
}
