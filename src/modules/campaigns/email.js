/**
 * Email campaigns (D-215):
 *
 *   - `campaignSender(ws)`: send from the business's own verified Business Email domain when it has one
 *     that finished warm-up, else from the platform's sending address (name = the business).
 *   - `takeEmail(ws)`: monthly allowance `campaign_emails`, counted under a row lock as each email goes.
 *   - `recordCampaignEvent()`: bounce / complaint / delivery events from either sender. Bounces and
 *     complaints suppress the address for the workspace; a complaint also revokes email consent.
 *   - `checkHealth()`: pauses a campaign whose bounce or complaint rate shows a bad list.
 *   - `markOpened(token)`: tracking pixel (opens are approximate: some mail apps load every image).
 */
import { db } from '../../db/knex.js';
import { logger } from '../../lib/logger.js';
import { emit } from '../../lib/events.js';
import { getSetting } from '../platform/settings.service.js';
import { resolveEmailSender } from '../../adapters/email/index.js';
import { mailDriver } from '../../adapters/mail/index.js';
import { effectiveLimits, monthKey } from '../billing/limits.js';
import { suppress } from '../email/deliverability.js';

const METRIC = 'campaign_emails';
const bare = (id) => (id == null ? null : String(id).replace(/^<|>$/g, '').slice(0, 191) || null);

/** The business's own domain if it can carry a campaign now, else null. */
export async function ownSendingDomain(ws) {
  const domains = await db('email_domains')
    .where({ workspace_id: ws.id, status: 'active' })
    .whereNotNull('sending_verified_at')
    .whereNull('sending_paused_at')
    .whereNot('option', 'mailbox')
    .whereNotNull('sending_provider')
    .orderBy('id');
  if (!domains.length) return null;
  const { sendCaps } = await import('../email/deliverability.js');
  for (const d of domains) {
    // A new domain warms up slowly; a campaign blast would burn its reputation on day one.
    if ((await sendCaps(ws, d)).warmingUp) continue;
    const address =
      (await db('email_addresses')
        .where({ domain_id: d.id, is_default: true })
        .whereNull('deleted_at')
        .first('local_part')) ??
      (await db('email_addresses')
        .where({ domain_id: d.id })
        .whereNull('deleted_at')
        .orderBy('id')
        .first('local_part'));
    if (address) return { domain: d, address: `${address.local_part}@${d.domain}` };
  }
  return null;
}

/** Who sends this workspace's campaign emails, and from which address. */
export async function campaignSender(ws) {
  const own = await ownSendingDomain(ws);
  if (own) {
    const driver = await mailDriver(own.domain.sending_provider);
    return {
      via: 'domain',
      fromAddress: own.address,
      isMock: driver.name === 'mock',
      name: own.domain.sending_provider,
      async send({ from, to, subject, html, text, replyTo, headers }) {
        const r = await driver.send({
          from: { name: from.name, address: own.address },
          to: [{ address: String(to).toLowerCase(), name: '' }],
          replyTo: replyTo ? [{ address: replyTo, name: '' }] : undefined,
          subject,
          html,
          text,
          headers,
        });
        return { id: r?.id ?? null };
      },
    };
  }
  const cfg = await getSetting('email');
  const sender = await resolveEmailSender();
  return {
    via: 'platform',
    fromAddress: cfg.fromEmail,
    isMock: Boolean(sender.isMock),
    name: sender.name,
    async send({ from, to, subject, html, text, replyTo, headers }) {
      const r = await sender.send({
        from: `${String(from.name).replace(/[<>"\r\n]/g, '')} <${cfg.fromEmail}>`,
        to,
        subject,
        html,
        text,
        replyTo,
        headers,
      });
      return { id: r?.id ?? null };
    },
  };
}

/** This month's campaign email allowance. `limit` null = unlimited. */
export async function emailAllowance(ws) {
  const { limits } = await effectiveLimits(ws);
  const limit = limits[METRIC] ?? null;
  const row = await db('usage_counters')
    .where({ workspace_id: ws.id, period: monthKey(), metric: METRIC })
    .first('value');
  const used = Number(row?.value ?? 0);
  return { limit, used, left: limit == null ? null : Math.max(0, limit - used) };
}

/** Count one campaign email; false (nothing counted) when the month's allowance is used up. */
export async function takeEmail(ws) {
  const { limit } = await emailAllowance(ws);
  const period = monthKey();
  return db.transaction(async (trx) => {
    await trx.raw(
      'INSERT IGNORE INTO usage_counters (workspace_id, period, metric, value) VALUES (?,?,?,0)',
      [ws.id, period, METRIC],
    );
    const row = await trx('usage_counters')
      .where({ workspace_id: ws.id, period, metric: METRIC })
      .forUpdate()
      .first('value');
    if (limit != null && Number(row?.value ?? 0) >= limit) return false;
    await trx('usage_counters')
      .where({ workspace_id: ws.id, period, metric: METRIC })
      .increment('value', 1);
    return true;
  });
}

/** Give back an email counted for a send that then failed. */
export async function returnEmail(ws) {
  await db('usage_counters')
    .where({ workspace_id: ws.id, period: monthKey(), metric: METRIC })
    .where('value', '>', 0)
    .decrement('value', 1);
}

/** Pause a sending campaign and tell the owner why. */
export async function pauseCampaign(c, reason) {
  const n = await db('campaigns')
    .where({ id: c.id, status: 'sending' })
    .update({ status: 'paused', pause_reason: String(reason).slice(0, 300) });
  if (!n) return false;
  const ws = await db('workspaces').where({ id: c.workspace_id }).first('public_id');
  const { notifyWorkspace } = await import('../notifications/service.js');
  await notifyWorkspace(c.workspace_id, ['owner', 'admin'], {
    type: 'campaign',
    title: `Campaign paused: ${c.name}`,
    body: reason,
    link: `/app/w/${ws.public_id}/campaigns/${c.public_id}`,
  }).catch((err) => logger.warn({ err }, 'campaign pause notice failed'));
  return true;
}

/** Pause when the list is clearly bad: too many bounces or spam complaints so far. */
export async function checkHealth(campaignId) {
  const c = await db('campaigns').where({ id: campaignId }).first();
  if (!c || c.status !== 'sending' || c.channel_type !== 'email') return null;
  const cfg = (await getSetting('campaigns')).email ?? {};
  const r = await db('campaign_recipients')
    .where({ campaign_id: c.id })
    .whereNotNull('sent_at')
    .select(
      db.raw('COUNT(*) as sent'),
      db.raw('SUM(bounced_at IS NOT NULL) as bounced'),
      db.raw('SUM(complained_at IS NOT NULL) as complained'),
    )
    .first();
  const sent = Number(r?.sent ?? 0);
  if (sent < (cfg.minSample ?? 50)) return null;
  const bounced = Number(r.bounced ?? 0);
  const complained = Number(r.complained ?? 0);
  let reason = null;
  if (bounced / sent > (cfg.pauseBounceRate ?? 0.08))
    reason = `${bounced} of the first ${sent} emails bounced (addresses that don’t exist). Sending more would get your emails marked as spam. Clean the list (remove old or made-up addresses), then resume.`;
  else if (complained / sent > (cfg.pauseComplaintRate ?? 0.003))
    reason = `${complained} people marked this campaign as spam. Only email people who asked to hear from you, then resume.`;
  if (reason) await pauseCampaign(c, reason);
  return reason;
}

/**
 * A delivery event for a campaign email (either sender). Returns true when it matched a recipient.
 * @param {{providerId: string, type: 'delivered'|'bounce'|'complaint', recipient?: string, detail?: string}} e
 */
export async function recordCampaignEvent({ providerId, type, recipient, detail }) {
  const id = bare(providerId);
  if (!id) return false;
  const r = await db('campaign_recipients')
    .whereIn('provider_id', [id, `<${id}>`])
    .first();
  if (!r) return false;
  const address = String(recipient ?? r.address ?? '').toLowerCase();
  if (type === 'delivered') {
    if (['sent'].includes(r.status) && !r.bounced_at)
      await db('campaign_recipients')
        .where({ id: r.id })
        .update({ status: 'delivered', delivered_at: new Date() });
    return true;
  }
  if (type === 'bounce') {
    await db('campaign_recipients')
      .where({ id: r.id })
      .update({
        status: 'failed',
        bounced_at: new Date(),
        error: `Bounced${detail ? `: ${detail}` : ''}`.slice(0, 300),
      });
    if (address) await suppress(r.workspace_id, address, 'bounce', detail ?? null);
  }
  if (type === 'complaint') {
    await db('campaign_recipients')
      .where({ id: r.id })
      .update({ complained_at: new Date(), unsubscribed_at: r.unsubscribed_at ?? new Date() });
    if (address) await suppress(r.workspace_id, address, 'complaint', detail ?? null);
    await db('consents').insert({
      workspace_id: r.workspace_id,
      contact_id: r.contact_id,
      channel: 'email',
      purpose: 'marketing',
      status: 'revoked',
      source: 'spam complaint',
    });
    emit('consent.revoked', {
      workspaceId: r.workspace_id,
      contactId: r.contact_id,
      channel: 'email',
      purpose: 'marketing',
    });
  }
  await checkHealth(r.campaign_id);
  return true;
}

/** Tracking pixel hit: first open marks the recipient read. */
export async function markOpened(token) {
  const r = await db('campaign_recipients').where({ token }).first();
  if (!r || r.read_at) return;
  await db('campaign_recipients')
    .where({ id: r.id })
    .update({
      read_at: new Date(),
      ...(['sent', 'delivered'].includes(r.status) ? { status: 'read' } : {}),
    });
}

/** Is this address on the workspace's do-not-email list (bounced, complained, removed)? */
export async function isSuppressed(workspaceId, address) {
  if (!address) return false;
  return Boolean(
    await db('email_suppressions')
      .where({ workspace_id: workspaceId, address: String(address).toLowerCase() })
      .first('id'),
  );
}

/**
 * Normalise a delivery-event webhook from the platform's own email service (Admin → Settings → Email).
 * Accepts Resend, Mailgun, Postmark, Brevo and Amazon SES (via SNS). Returns a list of events.
 */
export function parsePlatformEvents(j) {
  if (!j || typeof j !== 'object') return [];
  // Resend
  if (typeof j.type === 'string' && j.type.startsWith('email.')) {
    const type = {
      'email.delivered': 'delivered',
      'email.bounced': 'bounce',
      'email.complained': 'complaint',
    }[j.type];
    const d = j.data ?? {};
    return type
      ? [
          {
            providerId: d.email_id,
            type,
            recipient: [].concat(d.to ?? [])[0],
            detail: d.bounce?.message ?? null,
          },
        ]
      : [];
  }
  // Mailgun
  if (j['event-data']) {
    const e = j['event-data'];
    const type =
      e.event === 'delivered'
        ? 'delivered'
        : e.event === 'complained'
          ? 'complaint'
          : e.event === 'failed' && e.severity === 'permanent'
            ? 'bounce'
            : null;
    return type
      ? [
          {
            providerId: e.message?.headers?.['message-id'],
            type,
            recipient: e.recipient,
            detail: e['delivery-status']?.description || e['delivery-status']?.message || null,
          },
        ]
      : [];
  }
  // Postmark
  if (j.RecordType) {
    if (
      j.RecordType === 'Bounce' &&
      ['HardBounce', 'BadEmailAddress', 'ManuallyDeactivated'].includes(j.Type)
    )
      return [
        { providerId: j.MessageID, type: 'bounce', recipient: j.Email, detail: j.Description },
      ];
    if (j.RecordType === 'SpamComplaint')
      return [{ providerId: j.MessageID, type: 'complaint', recipient: j.Email }];
    if (j.RecordType === 'Delivery')
      return [{ providerId: j.MessageID, type: 'delivered', recipient: j.Recipient }];
    return [];
  }
  // Amazon SES through SNS (the Message is a JSON string)
  if (j.Type === 'Notification' && typeof j.Message === 'string') {
    let m;
    try {
      m = JSON.parse(j.Message);
    } catch {
      return [];
    }
    const kind = m.notificationType ?? m.eventType;
    const id = m.mail?.messageId;
    if (kind === 'Bounce' && m.bounce?.bounceType === 'Permanent')
      return (m.bounce.bouncedRecipients ?? []).map((b) => ({
        providerId: id,
        type: 'bounce',
        recipient: b.emailAddress,
        detail: b.diagnosticCode ?? null,
      }));
    if (kind === 'Complaint')
      return (m.complaint?.complainedRecipients ?? []).map((b) => ({
        providerId: id,
        type: 'complaint',
        recipient: b.emailAddress,
      }));
    if (kind === 'Delivery')
      return (m.delivery?.recipients ?? []).map((a) => ({
        providerId: id,
        type: 'delivered',
        recipient: a,
      }));
    return [];
  }
  // Brevo
  if (j.event && (j['message-id'] || j.email)) {
    const type = {
      hard_bounce: 'bounce',
      spam: 'complaint',
      complaint: 'complaint',
      delivered: 'delivered',
    }[j.event];
    return type
      ? [{ providerId: j['message-id'], type, recipient: j.email, detail: j.reason ?? null }]
      : [];
  }
  return [];
}
