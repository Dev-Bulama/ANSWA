/**
 * Campaign sending (throttled batches) and tracking listeners:
 * delivery/read (message status), replies (inbound messages), opt-outs
 * (STOP / unsubscribe) and drip sequence steps.
 */
import { db } from '../../db/knex.js';
import { logger } from '../../lib/logger.js';
import { on } from '../../lib/events.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { getSetting } from '../platform/settings.service.js';
import { notifyWorkspace } from '../notifications/service.js';
import { eligibility, variantsOf } from './service.js';
import { deliver, trackUrl, unsubscribeUrlFor, openUrlFor } from './deliver.js';
import { takeEmail, returnEmail, pauseCampaign, checkHealth } from './email.js';
import { personalize, trackLinks } from './personalize.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

registerJob('campaigns.batch', async ({ campaignId }) => {
  const c = await db('campaigns').where({ id: campaignId }).first();
  if (!c || !['scheduled', 'sending'].includes(c.status)) return;
  if (c.status === 'scheduled')
    await db('campaigns').where({ id: c.id }).update({ status: 'sending', started_at: new Date() });
  const ws = await db('workspaces').where({ id: c.workspace_id }).first();
  const cfg = await getSetting('campaigns');
  const perRun = Math.max(1, Math.min(cfg.batchSize, c.throttle_per_minute));
  const now = new Date();
  const due = await db('campaign_recipients')
    .where({ campaign_id: c.id })
    .where((w) =>
      w
        .where('status', 'queued')
        .orWhere((x) => x.where('status', 'deferred').where('next_attempt_at', '<=', now)),
    )
    .orderBy('id')
    .limit(perRun);
  const variants = Object.fromEntries((await variantsOf(c.id)).map((v) => [v.key, v]));
  const links = (await db('campaign_links').where({ campaign_id: c.id }).orderBy('idx')).map(
    (l) => l.url,
  );
  const channel = c.channel_id ? await db('channels').where({ id: c.channel_id }).first() : null;
  for (const r of due) {
    const contact = await db('contacts')
      .where({ id: r.contact_id })
      .whereNull('deleted_at')
      .first();
    const set = (patch) => db('campaign_recipients').where({ id: r.id }).update(patch);
    if (!contact) {
      await set({ status: 'skipped', skip_reason: 'Contact deleted' });
      continue;
    }
    const e = await eligibility(ws, c.channel_type, contact, {
      quietHours: Boolean(c.respect_quiet_hours),
    });
    if (!e.ok && e.notBefore) {
      await set({
        status: 'deferred',
        next_attempt_at: e.notBefore,
        skip_reason: 'Quiet hours: sends when they end',
      });
      continue;
    }
    if (!e.ok) {
      await set({ status: 'skipped', skip_reason: e.reason });
      continue;
    }
    const isEmail = c.channel_type === 'email';
    // Monthly campaign email allowance (D-215): counted as each email goes; pause when it runs out.
    if (isEmail && !(await takeEmail(ws))) {
      await pauseCampaign(
        c,
        'This month’s campaign email allowance is used up. Upgrade your plan, or resume next month to send the rest.',
      );
      return;
    }
    const v = variants[r.variant] ?? variants.A;
    const body = trackLinks(personalize(v.body, contact, ws), links, (i) => trackUrl(r.token, i));
    try {
      const out = await deliver({
        ws,
        channel,
        type: c.channel_type,
        contact,
        body,
        subject: personalize(v.subject, contact, ws),
        template: v.template_id
          ? await db('wa_templates').where({ id: v.template_id }).first()
          : null,
        templateVars: (json(v.template_vars) ?? []).map((x) => personalize(x, contact, ws)),
        unsubscribeUrl: unsubscribeUrlFor(r.token),
        openUrl: isEmail ? openUrlFor(r.token) : undefined,
        payload: { campaign: c.public_id, recipient: r.token },
      });
      await set({
        status: 'sent',
        sent_at: new Date(),
        message_id: out.messageId ?? null,
        address: String(out.address).slice(0, 191),
        skip_reason: null,
        ...(isEmail ? { provider_id: out.providerId ?? null } : {}),
      });
      if (isEmail && out.sentFrom && c.sent_from !== out.sentFrom) {
        c.sent_from = out.sentFrom;
        await db('campaigns').where({ id: c.id }).update({ sent_from: out.sentFrom });
      }
    } catch (err) {
      if (isEmail) await returnEmail(ws);
      await set({ status: 'failed', error: String(err.message).slice(0, 300) });
    }
  }
  if (c.channel_type === 'email' && (await checkHealth(c.id))) return;
  const left = await db('campaign_recipients')
    .where({ campaign_id: c.id })
    .whereIn('status', ['queued', 'deferred'])
    .first('id');
  if (!left) {
    await db('campaigns').where({ id: c.id }).update({ status: 'sent', finished_at: new Date() });
    await notifyWorkspace(ws.id, ['owner', 'admin'], {
      type: 'campaign_sent',
      title: `Campaign sent: ${c.name}`,
      body: 'See deliveries, clicks, replies and revenue.',
      link: `/app/w/${ws.public_id}/campaigns/${c.public_id}`,
    });
    return;
  }
  // Throttle: `perRun` messages per (perRun / throttle) minutes. Deferred-only tails wait for the next due time.
  const queued = await db('campaign_recipients')
    .where({ campaign_id: c.id, status: 'queued' })
    .first('id');
  const nextDeferred = queued
    ? null
    : await db('campaign_recipients')
        .where({ campaign_id: c.id, status: 'deferred' })
        .min({ at: 'next_attempt_at' })
        .first();
  const delayMs = queued
    ? Math.ceil((perRun / c.throttle_per_minute) * 60_000)
    : Math.max(60_000, new Date(nextDeferred.at) - Date.now());
  await enqueue(
    'campaigns.batch',
    { campaignId: c.id },
    { workspaceId: ws.id, delayMs, maxAttempts: 3 },
  );
});

// ---------------- tracking ----------------

const STATUS_RANK = { sent: 2, delivered: 3, read: 4 };
on('message.status', async ({ messageId, status }) => {
  const r = await db('campaign_recipients').where({ message_id: messageId }).first();
  if (!r) return;
  if (status === 'failed')
    return db('campaign_recipients')
      .where({ id: r.id })
      .update({ status: 'failed', error: 'Not delivered' });
  if ((STATUS_RANK[status] ?? 0) <= (STATUS_RANK[r.status] ?? 0)) return;
  await db('campaign_recipients')
    .where({ id: r.id })
    .update({
      status,
      ...(status === 'delivered' ? { delivered_at: new Date() } : {}),
      ...(status === 'read'
        ? { read_at: new Date(), delivered_at: r.delivered_at ?? new Date() }
        : {}),
    });
});

/** A reply within 7 days of a campaign message counts for that campaign; drips may stop on reply. */
on('message.received', async ({ contactId }) => {
  if (!contactId) return;
  const since = new Date(Date.now() - 7 * 86400_000);
  const r = await db('campaign_recipients')
    .where({ contact_id: contactId })
    .whereNull('replied_at')
    .where('sent_at', '>=', since)
    .orderBy('sent_at', 'desc')
    .first();
  if (r) await db('campaign_recipients').where({ id: r.id }).update({ replied_at: new Date() });
  await db('drip_enrollments as e')
    .join('drip_sequences as s', 's.id', 'e.sequence_id')
    .where('e.contact_id', contactId)
    .where('e.status', 'active')
    .where('s.stop_on_reply', true)
    .where('e.step', '>', 0)
    .update({ 'e.status': 'stopped', 'e.stop_reason': 'Replied' });
});

on('consent.revoked', async ({ contactId, channel }) => {
  if (!contactId) return;
  const since = new Date(Date.now() - 30 * 86400_000);
  await db('campaign_recipients')
    .where({ contact_id: contactId })
    .whereNull('unsubscribed_at')
    .where('sent_at', '>=', since)
    .update({ unsubscribed_at: new Date() });
  await db('drip_enrollments as e')
    .join('drip_sequences as s', 's.id', 'e.sequence_id')
    .where('e.contact_id', contactId)
    .where('e.status', 'active')
    .modify((q) => channel && q.where('s.channel_type', channel))
    .update({ 'e.status': 'stopped', 'e.stop_reason': 'Opted out' });
});

// ---------------- drips ----------------

/** Every minute: due drip steps (enqueue-only scheduler task calls this). */
registerJob('drips.tick', async () => {
  const due = await db('drip_enrollments')
    .where({ status: 'active' })
    .where('next_run_at', '<=', new Date())
    .orderBy('next_run_at')
    .limit(200);
  for (const e of due) {
    try {
      await runDripStep(e);
    } catch (err) {
      logger.warn({ err: err.message, enrollment: e.id }, 'drip step failed');
    }
  }
});

export async function runDripStep(e) {
  const seq = await db('drip_sequences').where({ id: e.sequence_id }).first();
  const set = (patch) => db('drip_enrollments').where({ id: e.id }).update(patch);
  if (!seq?.active) return set({ next_run_at: new Date(Date.now() + 3600_000) });
  const steps = await db('drip_steps').where({ sequence_id: seq.id }).orderBy('position');
  const step = steps[e.step];
  if (!step) return set({ status: 'completed', next_run_at: null });
  const ws = await db('workspaces').where({ id: seq.workspace_id }).first();
  const contact = await db('contacts').where({ id: e.contact_id }).whereNull('deleted_at').first();
  if (!contact) return set({ status: 'stopped', stop_reason: 'Contact deleted' });
  const el = await eligibility(ws, seq.channel_type, contact);
  if (!el.ok && el.notBefore) return set({ next_run_at: el.notBefore });
  if (!el.ok) return set({ status: 'stopped', stop_reason: el.reason });
  const channel = seq.channel_id
    ? await db('channels').where({ id: seq.channel_id }).first()
    : null;
  await deliver({
    ws,
    channel,
    type: seq.channel_type,
    contact,
    body: personalize(step.body, contact, ws),
    subject: personalize(step.subject, contact, ws),
    template: step.template_id
      ? await db('wa_templates').where({ id: step.template_id }).first()
      : null,
    templateVars: (json(step.template_vars) ?? []).map((x) => personalize(x, contact, ws)),
    payload: { drip: seq.public_id, step: step.position },
  });
  const next = steps[e.step + 1];
  await set({
    step: e.step + 1,
    last_sent_at: new Date(),
    status: next ? 'active' : 'completed',
    next_run_at: next ? new Date(Date.now() + next.delay_minutes * 60_000) : null,
  });
}

/** Enrol a contact (once per sequence); the first step waits its own delay. */
export async function enroll(seq, contactId) {
  const first = await db('drip_steps').where({ sequence_id: seq.id }).orderBy('position').first();
  if (!first) return false;
  const [id] = await db('drip_enrollments')
    .insert({
      workspace_id: seq.workspace_id,
      sequence_id: seq.id,
      contact_id: contactId,
      step: 0,
      status: 'active',
      next_run_at: new Date(Date.now() + first.delay_minutes * 60_000),
    })
    .onConflict(['sequence_id', 'contact_id'])
    .ignore();
  return Boolean(id);
}

async function trigger(workspaceId, kind, contactId, value = null) {
  if (!workspaceId || !contactId) return;
  const seqs = await db('drip_sequences')
    .where({ workspace_id: workspaceId, trigger: kind, active: true })
    .modify((q) => value && q.where('trigger_value', value));
  for (const s of seqs) await enroll(s, contactId);
}
on('contact.created', (p) => trigger(p.workspaceId, 'contact_created', p.contactId));
on('lead.received', (p) => trigger(p.workspaceId, 'lead_received', p.contactId));
on('order.paid', (p) => trigger(p.workspaceId, 'order_paid', p.contactId));
on('booking.completed', (p) => trigger(p.workspaceId, 'booking_completed', p.contactId));
on('contact.tagged', (p) => trigger(p.workspaceId, 'tag_added', p.contactId, p.tagId));

export { enqueue };
