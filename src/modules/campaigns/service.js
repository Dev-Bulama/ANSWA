/**
 * Broadcast campaigns (D-068): audience from CRM segments/filters, SMS /
 * WhatsApp template / email, personalisation, A/B variants, throttling,
 * consent enforcement (marketing consent + DNC + STOP + quiet hours), cost
 * preview, tracking (delivered/read/clicked/replied/unsubscribed) and revenue
 * attribution (orders and bookings within N days of the send).
 */
import crypto from 'node:crypto';
import { db } from '../../db/knex.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { enqueue } from '../../jobs/queue.js';
import { getSetting } from '../platform/settings.service.js';
import { contactsQuery } from '../crm/contacts.js';
import { canContact } from '../receptionist/compliance.js';
import { estimateFees } from '../messaging/channels.service.js';
import { countryOfPhone, extractLinks, personalize, smsSegments } from './personalize.js';
import { scoped } from '../../lib/tenantRepo.js';
import { formatMoney } from '../../lib/money.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
export const token = () => crypto.randomBytes(12).toString('base64url');

export async function audienceQuery(ws, audience = {}) {
  const repo = scoped(db, ws.id);
  let filters = audience?.filters ?? {};
  if (audience?.segmentId) {
    const seg = await repo.table('segments').where({ public_id: audience.segmentId }).first();
    if (!seg)
      throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
        details: { fields: { segmentId: 'Unknown segment' } },
      });
    filters = json(seg.filters) ?? {};
  }
  // Wrapped: a knex builder is thenable, so returning it from an async function would run it.
  return { query: contactsQuery(repo, filters) };
}

/** Can this contact get a marketing message on this channel now? */
export async function eligibility(ws, type, contact, { now = new Date(), quietHours = true } = {}) {
  if (type === 'email') {
    if (!contact.email) return { ok: false, reason: 'No email address' };
    const { isSuppressed } = await import('./email.js');
    if (await isSuppressed(ws.id, contact.email))
      return { ok: false, reason: 'Email bounced or was reported as spam before' };
    const r = await canContact(ws, {
      email: contact.email,
      contactId: contact.id,
      channel: 'email',
      purpose: 'marketing',
      now,
    });
    return r;
  }
  if (!contact.phone_e164) {
    const link = await db('contact_channels')
      .where({ contact_id: contact.id, type })
      .first('address');
    if (!link) return { ok: false, reason: 'No phone number' };
  }
  const phone =
    contact.phone_e164 ??
    (await db('contact_channels').where({ contact_id: contact.id, type }).first('address'))
      ?.address;
  const r = await canContact(ws, {
    phone,
    contactId: contact.id,
    channel: type,
    purpose: 'marketing',
    now,
  });
  if (!r.ok && r.notBefore && !quietHours) return { ok: true };
  return r;
}

export function serializeCampaign(c, variants = [], stats = null) {
  return {
    id: c.public_id,
    name: c.name,
    channelType: c.channel_type,
    status: c.status,
    audience: json(c.audience) ?? {},
    abSplit: c.ab_split,
    throttlePerMinute: c.throttle_per_minute,
    respectQuietHours: Boolean(c.respect_quiet_hours),
    attributionDays: c.attribution_days,
    scheduledAt: c.scheduled_at,
    startedAt: c.started_at,
    finishedAt: c.finished_at,
    estimate: json(c.estimate),
    pauseReason: c.pause_reason ?? null,
    sentFrom: c.sent_from ?? null,
    variants: variants.map((v) => ({
      key: v.key,
      subject: v.subject,
      body: v.body,
      templateId: v.template_public_id ?? null,
      templateVars: json(v.template_vars) ?? [],
    })),
    stats,
    createdAt: c.created_at,
  };
}

export async function variantsOf(campaignId) {
  return db('campaign_variants as v')
    .leftJoin('wa_templates as t', 't.id', 'v.template_id')
    .where('v.campaign_id', campaignId)
    .orderBy('v.key')
    .select(
      'v.*',
      't.public_id as template_public_id',
      't.status as template_status',
      't.components as template_components',
      't.name as template_name',
    );
}

/** Audience counts and the cost preview. Checks every contact (capped) the way sending will. */
export async function preview(ws, c, { sample = 5000 } = {}) {
  const variants = await variantsOf(c.id);
  const { query } = await audienceQuery(ws, json(c.audience));
  const contacts = await query.select('contacts.*').limit(sample);
  const out = {
    total: contacts.length,
    eligible: 0,
    excluded: {},
    deferred: 0,
    segments: 0,
    byCountry: {},
  };
  for (const ct of contacts) {
    const e = await eligibility(ws, c.channel_type, ct, {
      quietHours: Boolean(c.respect_quiet_hours),
    });
    if (!e.ok && !e.notBefore) {
      out.excluded[e.reason] = (out.excluded[e.reason] ?? 0) + 1;
      continue;
    }
    if (!e.ok) out.deferred++;
    out.eligible++;
    if (c.channel_type !== 'email') {
      const cc = countryOfPhone(ct.phone_e164) ?? ws.country ?? 'default';
      out.byCountry[cc] = (out.byCountry[cc] ?? 0) + 1;
    }
    if (c.channel_type === 'sms') {
      const v =
        variants[
          variants.length > 1 && c.ab_split && hashSplit(ct.id, c.id) < c.ab_split ? 1 : 0
        ] ?? variants[0];
      out.segments += smsSegments(
        personalize(v?.body, ct, ws).replace(
          /https?:\/\/\S+/g,
          'https://xxxxxxxxxxxxxxxxxxxx/r/xxxxxxxxxxxxxxxx/0',
        ),
      );
    }
  }
  // Cost (USD estimate)
  let usd = 0;
  const lines = [];
  if (c.channel_type === 'sms') {
    const rates = (await getSetting('campaigns')).smsRates;
    const perSeg = out.eligible ? out.segments / out.eligible : 0;
    for (const [cc, n] of Object.entries(out.byCountry)) {
      const rate = rates[cc] ?? rates.default;
      const cost = n * perSeg * rate;
      usd += cost;
      lines.push({
        label: `${n} SMS to ${cc} × ${perSeg.toFixed(1)} segment(s) × $${rate}`,
        usd: Math.round(cost * 100) / 100,
      });
    }
  } else if (c.channel_type === 'whatsapp') {
    for (const [cc, n] of Object.entries(out.byCountry)) {
      const f = await estimateFees({ country: cc, category: 'MARKETING', count: n });
      if (f.supported) {
        usd += f.totalUsd;
        lines.push({
          label: `${n} WhatsApp marketing messages to ${cc} × $${f.perMessageUsd}`,
          usd: f.totalUsd,
        });
      } else lines.push({ label: `${n} WhatsApp messages to ${cc} (no rate on file)`, usd: null });
    }
  } else lines.push({ label: `${out.eligible} emails`, usd: 0 });
  out.cost = {
    usd: Math.round(usd * 100) / 100,
    label: formatMoney(Math.round(usd * 100), 'USD'),
    lines,
    note: 'Estimate from the platform’s rate card; your provider bills the final amount.',
  };
  const minutes = Math.ceil(out.eligible / Math.max(1, c.throttle_per_minute));
  out.durationMinutes = minutes;
  out.capped = contacts.length >= sample;
  return out;
}

/** Stable 0–99 bucket for A/B assignment. */
export function hashSplit(contactId, campaignId) {
  return (
    crypto.createHash('sha1').update(`${campaignId}:${contactId}`).digest().readUInt16BE(0) % 100
  );
}

/** Validate content before scheduling or sending. */
export async function assertReady(ws, c) {
  const variants = await variantsOf(c.id);
  const fields = {};
  if (!variants.length) fields.variants = 'Write your message';
  for (const v of variants) {
    if (c.channel_type === 'whatsapp') {
      if (!v.template_id) fields[`variant${v.key}`] = 'Pick an approved WhatsApp template';
      else if (v.template_status !== 'approved')
        fields[`variant${v.key}`] = 'This template isn’t approved yet';
    } else if (!String(v.body ?? '').trim()) fields[`variant${v.key}`] = 'Write the message';
    if (c.channel_type === 'email' && !String(v.subject ?? '').trim())
      fields[`subject${v.key}`] = 'Add a subject line';
  }
  if (c.ab_split && variants.length < 2) fields.abSplit = 'Add variant B or turn the A/B test off';
  if (c.channel_type !== 'email') {
    const ch = c.channel_id
      ? await db('channels').where({ id: c.channel_id, workspace_id: ws.id }).first()
      : null;
    if (!ch || ch.status !== 'active')
      fields.channelId = `Connect a ${c.channel_type === 'sms' ? 'SMS' : 'WhatsApp'} channel first`;
  }
  if (Object.keys(fields).length)
    throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
      details: { fields },
    });
  return variants;
}

/** Create the recipient list (one row per audience contact) and start sending (now or at scheduledAt). */
export async function launch(ws, c, { userId = null } = {}) {
  if (!['draft', 'scheduled'].includes(c.status))
    throw new AppError('CAMPAIGN_LOCKED', 'This campaign has already been sent.', 409);
  await assertReady(ws, c);
  const est = await preview(ws, c);
  if (!est.eligible)
    throw new AppError(
      'NO_RECIPIENTS',
      'Nobody in this audience can receive marketing messages on this channel yet.',
      422,
      { details: { excluded: est.excluded } },
    );
  if (c.channel_type === 'email') {
    // Monthly campaign email allowance (D-215).
    const { emailAllowance } = await import('./email.js');
    const a = await emailAllowance(ws);
    if (a.left != null && est.eligible > a.left)
      throw new AppError(
        'PLAN_LIMIT',
        `This campaign sends ${est.eligible.toLocaleString('en')} emails but only ${a.left.toLocaleString('en')} are left on your plan this month. Upgrade, or send to fewer people.`,
        402,
        { cta: ['upgrade'], details: { limit: 'campaign_emails', max: a.limit, current: a.used } },
      );
  }
  const variants = await variantsOf(c.id);
  const links = extractLinks(...variants.map((v) => v.body));
  await db('campaign_links').where({ campaign_id: c.id }).delete();
  if (links.length)
    await db('campaign_links').insert(
      links.map((url, idx) => ({ workspace_id: ws.id, campaign_id: c.id, idx, url })),
    );
  const ids = await (await audienceQuery(ws, json(c.audience))).query.pluck('contacts.id');
  const rows = ids.map((id) => ({
    workspace_id: ws.id,
    campaign_id: c.id,
    contact_id: id,
    variant: variants.length > 1 && c.ab_split && hashSplit(id, c.id) < c.ab_split ? 'B' : 'A',
    token: token(),
    status: 'queued',
  }));
  for (let i = 0; i < rows.length; i += 500)
    await db('campaign_recipients')
      .insert(rows.slice(i, i + 500))
      .onConflict(['campaign_id', 'contact_id'])
      .ignore();
  const scheduled = c.scheduled_at && new Date(c.scheduled_at) > new Date();
  await db('campaigns')
    .where({ id: c.id })
    .update({
      status: scheduled ? 'scheduled' : 'sending',
      estimate: JSON.stringify(est),
      started_at: scheduled ? null : new Date(),
      created_by: c.created_by ?? userId,
    });
  await enqueue(
    'campaigns.batch',
    { campaignId: c.id },
    {
      workspaceId: ws.id,
      runAt: scheduled ? new Date(c.scheduled_at) : new Date(),
      uniqueKey: `campaign:${c.id}:${Date.now()}`,
      maxAttempts: 3,
    },
  );
  return db('campaigns').where({ id: c.id }).first();
}

const RANKED = ['queued', 'deferred', 'sent', 'delivered', 'read'];

export async function stats(c) {
  const email = c.channel_type === 'email';
  const rows = await db('campaign_recipients')
    .where({ campaign_id: c.id })
    .select(
      'variant',
      'status',
      'skip_reason',
      'clicked_at',
      'replied_at',
      'unsubscribed_at',
      'sent_at',
      'contact_id',
      'bounced_at',
      'complained_at',
      'read_at',
    );
  const blank = () => ({
    recipients: 0,
    sent: 0,
    delivered: 0,
    read: 0,
    clicked: 0,
    replied: 0,
    unsubscribed: 0,
    failed: 0,
    skipped: 0,
    pending: 0,
    bounced: 0,
    complained: 0,
  });
  const total = blank();
  const byVariant = { A: blank(), B: blank() };
  const skipped = {};
  for (const r of rows) {
    for (const t of [total, byVariant[r.variant] ?? (byVariant[r.variant] = blank())]) {
      t.recipients++;
      const rank = RANKED.indexOf(r.status);
      // Failed sends were attempted, so they count as sent (and lower the delivery rate).
      if (rank >= 2 || r.status === 'failed') t.sent++;
      if (rank >= 3) t.delivered++;
      if (rank >= 4) t.read++;
      if (r.status === 'failed') t.failed++;
      if (r.status === 'skipped') t.skipped++;
      if (rank <= 1 && rank >= 0) t.pending++;
      if (r.clicked_at) t.clicked++;
      if (r.replied_at) t.replied++;
      if (r.unsubscribed_at) t.unsubscribed++;
      if (r.bounced_at) t.bounced++;
      if (r.complained_at) t.complained++;
      // Email: anything sent that didn't bounce or fail reached a mail server (D-215); opens are reads.
      if (email && r.status === 'sent' && !r.bounced_at) t.delivered++;
      if (email && r.read_at && rank < 4) t.read++;
    }
    if (r.status === 'skipped')
      skipped[r.skip_reason ?? 'Other'] = (skipped[r.skip_reason ?? 'Other'] ?? 0) + 1;
  }
  // Revenue attribution: paid orders and bookings by recipients within N days of their message.
  const sent = rows.filter((r) => r.sent_at);
  let revenue = 0;
  let orders = 0;
  let bookings = 0;
  const currency =
    (await db('workspaces').where({ id: c.workspace_id }).first('currency'))?.currency ?? 'NGN';
  if (sent.length) {
    const days = c.attribution_days * 86400_000;
    const byContact = new Map(sent.map((r) => [r.contact_id, new Date(r.sent_at)]));
    const ids = [...byContact.keys()];
    const first = new Date(Math.min(...sent.map((r) => new Date(r.sent_at).getTime())));
    const ord = await db('orders')
      .where({ workspace_id: c.workspace_id })
      .whereIn('contact_id', ids)
      .where('created_at', '>=', first)
      .whereNotIn('status', ['pending_payment', 'cancelled', 'refunded'])
      .select('contact_id', 'total', 'created_at');
    for (const o of ord) {
      const s = byContact.get(o.contact_id);
      if (s && new Date(o.created_at) >= s && new Date(o.created_at) - s <= days) {
        orders++;
        revenue += Number(o.total);
      }
    }
    const bk = await db('bookings')
      .where({ workspace_id: c.workspace_id })
      .whereIn('contact_id', ids)
      .where('created_at', '>=', first)
      .whereNotIn('status', ['cancelled'])
      .select('contact_id', 'price', 'created_at');
    for (const b of bk) {
      const s = byContact.get(b.contact_id);
      if (s && new Date(b.created_at) >= s && new Date(b.created_at) - s <= days) {
        bookings++;
        revenue += Number(b.price ?? 0);
      }
    }
  }
  const rate = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : 0);
  return {
    ...total,
    deliveryRate: rate(total.delivered, total.sent),
    openRate: email ? rate(total.read, total.sent) : null,
    bounceRate: email ? rate(total.bounced, total.sent) : null,
    clickRate: rate(total.clicked, total.sent),
    replyRate: rate(total.replied, total.sent),
    byVariant,
    skippedReasons: skipped,
    attribution: {
      orders,
      bookings,
      revenue,
      revenueLabel: formatMoney(revenue, currency),
      days: c.attribution_days,
    },
  };
}

export async function getCampaign(repo, publicId) {
  const c = await repo.table('campaigns').where({ public_id: publicId }).first();
  if (!c) throw notFound('Campaign');
  return c;
}

export async function saveVariants(ws, c, variants) {
  await db('campaign_variants').where({ campaign_id: c.id }).delete();
  for (const v of variants) {
    const t = v.templateId
      ? await db('wa_templates').where({ public_id: v.templateId, workspace_id: ws.id }).first('id')
      : null;
    if (v.templateId && !t)
      throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
        details: { fields: { [`variant${v.key}`]: 'Unknown template' } },
      });
    await db('campaign_variants').insert({
      workspace_id: ws.id,
      campaign_id: c.id,
      key: v.key,
      subject: v.subject ?? null,
      body: v.body ?? null,
      template_id: t?.id ?? null,
      template_vars: JSON.stringify(v.templateVars ?? []),
    });
  }
}

export { newPublicId };
