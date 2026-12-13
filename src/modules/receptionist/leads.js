/**
 * Speed-to-lead: lead sources (hosted/embedded form, generic webhook,
 * Facebook Lead Ads, Google Ads lead forms) → contact + consent record →
 * first response by SMS / WhatsApp / AI call within seconds, respecting
 * DNC, opt-outs and the recipient's quiet hours (D-064).
 */
import crypto from 'node:crypto';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { emit } from '../../lib/events.js';
import { newPublicId } from '../../lib/ids.js';

import { normalizePhone } from '../../lib/phone.js';
import { decrypt, encrypt } from '../../lib/crypto.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { providerFetch } from '../../adapters/http.js';
import { numberDriver } from './voicebip.js';
import { getSetting } from '../platform/settings.service.js';
import { notifyWorkspace } from '../notifications/service.js';
import { resolveCustomer } from '../commerce/customers.js';
import { canContact } from './compliance.js';
import { complianceSettings, fill } from './settings.js';
import { startCall } from './calls.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));
const base = () => env.APP_URL.replace(/\/$/, '');

export const SOURCE_TYPES = ['form', 'webhook', 'facebook', 'google'];

export function sourceUrls(src) {
  return {
    form: src.type === 'form' ? `${base()}/f/${src.token}` : null,
    embed:
      src.type === 'form'
        ? `<iframe src="${base()}/f/${src.token}?embed=1" title="Contact form" style="width:100%;min-height:520px;border:0"></iframe>`
        : null,
    webhook:
      src.type === 'webhook'
        ? `${base()}/webhooks/leads/${src.token}`
        : src.type === 'google'
          ? `${base()}/webhooks/google-leads/${src.token}`
          : src.type === 'facebook'
            ? `${base()}/webhooks/meta`
            : null,
  };
}

export function serializeSource(src, stats = {}) {
  const cfg = json(src.config);
  return {
    id: src.public_id,
    type: src.type,
    name: src.name,
    active: Boolean(src.active),
    externalId: src.external_id,
    hasCredentials: Boolean(src.credentials_enc),
    config: {
      title: cfg.title ?? null,
      intro: cfg.intro ?? null,
      fields: cfg.fields ?? ['name', 'phone', 'email', 'message'],
      whatsappTemplateId: cfg.whatsappTemplateId ?? null,
    },
    urls: sourceUrls(src),
    leads: Number(stats.leads ?? 0),
    createdAt: src.created_at,
  };
}

export async function createSource(
  ws,
  { type, name, config = {}, credential = null, externalId = null },
) {
  const publicId = newPublicId();
  await db('lead_sources').insert({
    public_id: publicId,
    workspace_id: ws.id,
    type,
    name,
    token: crypto.randomBytes(18).toString('base64url'),
    credentials_enc: credential ? encrypt(credential) : null,
    external_id: externalId,
    config: JSON.stringify(config),
    active: true,
  });
  return db('lead_sources').where({ public_id: publicId }).first();
}

export const sourceCredential = (src) =>
  src.credentials_enc ? decrypt(src.credentials_enc) : null;

// ---------------- field mapping ----------------

const pick = (obj, keys) => {
  for (const k of keys) {
    const hit = Object.keys(obj).find((x) => x.toLowerCase().replace(/[^a-z]/g, '') === k);
    if (hit && obj[hit]) return String(obj[hit]).trim();
  }
  return null;
};

/** Normalise any payload (form, webhook, FB field_data, Google user_column_data) to lead fields. */
export function leadFields(raw) {
  const flat = { ...raw };
  const first = pick(flat, ['firstname', 'givenname']);
  const last = pick(flat, ['lastname', 'familyname', 'surname']);
  return {
    name:
      pick(flat, ['name', 'fullname', 'yourname', 'contactname']) ??
      ([first, last].filter(Boolean).join(' ') || null),
    phone: pick(flat, [
      'phone',
      'phonenumber',
      'mobile',
      'mobilenumber',
      'tel',
      'telephone',
      'cell',
      'whatsapp',
    ]),
    email: pick(flat, ['email', 'emailaddress', 'workemail']),
    message: pick(flat, [
      'message',
      'comments',
      'comment',
      'enquiry',
      'inquiry',
      'notes',
      'details',
      'howcanwehelp',
      'question',
    ]),
    company: pick(flat, ['company', 'companyname', 'business']),
    postcode: pick(flat, ['postcode', 'postalcode', 'zip', 'zipcode']),
    service: pick(flat, ['service', 'interest', 'product', 'jobtype']),
  };
}

// ---------------- intake ----------------

/**
 * Store a lead and schedule the first response. Idempotent per external id.
 * @returns {Promise<{submission: object, duplicate: boolean}>}
 */
export async function intake(
  src,
  { raw, externalId = null, isTest = false, consent = null, ip = null },
) {
  const ws = await db('workspaces').where({ id: src.workspace_id }).first();
  if (externalId) {
    const dupe = await db('lead_submissions')
      .where({ source_id: src.id, external_id: String(externalId) })
      .first();
    if (dupe) return { submission: dupe, duplicate: true };
  }
  const f = leadFields(raw);
  const phone = f.phone ? normalizePhone(f.phone, ws.country) : null;
  const email =
    f.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email) ? f.email.toLowerCase() : null;
  const contact =
    !isTest && (phone || email || f.name)
      ? await resolveCustomer(ws, { name: f.name, phone, email }, `lead:${src.type}`)
      : null;
  if (contact && consent?.granted) {
    for (const channel of ['sms', 'whatsapp', 'voice'])
      await db('consents').insert({
        workspace_id: ws.id,
        contact_id: contact.id,
        channel,
        purpose: 'transactional',
        status: 'granted',
        source: `lead_form:${src.public_id}`,
        wording: String(consent.wording ?? '').slice(0, 1000),
        ip,
      });
  }
  const publicId = newPublicId();
  await db('lead_submissions').insert({
    public_id: publicId,
    workspace_id: ws.id,
    source_id: src.id,
    contact_id: contact?.id ?? null,
    external_id: externalId ? String(externalId) : null,
    payload: JSON.stringify({ fields: f, raw }),
    is_test: isTest,
    status: 'received',
  });
  const submission = await db('lead_submissions').where({ public_id: publicId }).first();
  if (!isTest) {
    await enqueue(
      'leads.process',
      { submissionId: submission.id },
      { workspaceId: ws.id, priority: 1, maxAttempts: 3 },
    );
    emit('lead.received', { workspaceId: ws.id, contactId: contact?.id ?? null, source: src.type });
    await notifyWorkspace(ws.id, ['owner', 'admin'], {
      type: 'new_lead_form',
      title: `New lead${f.name ? `: ${f.name}` : ''} (${src.name})`,
      body:
        [f.service, f.message].filter(Boolean).join(' · ').slice(0, 200) || (phone ?? email ?? ''),
      link: `/app/w/${ws.public_id}/receptionist/leads`,
    });
  }
  return { submission, duplicate: false };
}

// ---------------- first response ----------------

async function conversationOn(ws, channel, contact, address) {
  await db.raw(
    'INSERT IGNORE INTO contact_channels (workspace_id, contact_id, type, address) VALUES (?,?,?,?)',
    [ws.id, contact.id, channel.type, address],
  );
  let conv = await db('conversations')
    .where({ channel_id: channel.id, contact_id: contact.id })
    .whereNot('status', 'closed')
    .orderBy('id', 'desc')
    .first();
  if (!conv) {
    const pid = newPublicId();
    await db('conversations').insert({
      public_id: pid,
      workspace_id: ws.id,
      channel_id: channel.id,
      contact_id: contact.id,
      bot_id: channel.bot_id,
      status: 'open',
      meta: JSON.stringify({ mode: channel.type, from: 'lead' }),
    });
    conv = await db('conversations').where({ public_id: pid }).first();
  }
  return conv;
}

/** The SMS channel to reach leads from: a receptionist number's SMS line first, else any active SMS channel. */
async function smsChannel(ws) {
  const num = await db('phone_numbers')
    .where({ workspace_id: ws.id, status: 'active' })
    .whereNotNull('sms_channel_id')
    .orderBy('id')
    .first('sms_channel_id');
  if (num) {
    const ch = await db('channels').where({ id: num.sms_channel_id, status: 'active' }).first();
    if (ch) return ch;
  }
  return db('channels')
    .where({ workspace_id: ws.id, type: 'sms', status: 'active' })
    .orderBy('id')
    .first();
}

export async function processLead(submissionId, now = new Date()) {
  const sub = await db('lead_submissions').where({ id: submissionId }).first();
  if (!sub || ['contacted', 'blocked'].includes(sub.status)) return sub;
  const ws = await db('workspaces').where({ id: sub.workspace_id }).first();
  const src = await db('lead_sources').where({ id: sub.source_id }).first();
  const c = complianceSettings(ws);
  const set = (patch) => db('lead_submissions').where({ id: sub.id }).update(patch);
  if (!c.speedToLead.enabled)
    return set({ status: 'received', status_detail: 'Speed-to-lead is off' });
  const contact = sub.contact_id
    ? await db('contacts').where({ id: sub.contact_id }).first()
    : null;
  const phone = contact?.phone_e164;
  if (!phone) return set({ status: 'failed', status_detail: 'No phone number on the lead' });
  const f = json(sub.payload).fields ?? {};
  const text = fill(c.speedToLead.message, {
    name: (f.name ?? contact.name ?? '').split(' ')[0] || 'there',
    business: ws.name,
  });

  const check = await canContact(ws, {
    phone,
    contactId: contact.id,
    channel: 'sms',
    purpose: 'transactional',
    now,
  });
  if (!check.ok && check.notBefore) {
    await enqueue(
      'leads.process',
      { submissionId: sub.id },
      { workspaceId: ws.id, runAt: check.notBefore, priority: 1, maxAttempts: 3 },
    );
    return set({
      status: 'scheduled',
      status_detail: `Quiet hours: will reply at ${check.notBefore.toISOString()}`,
      contact_at: check.notBefore,
    });
  }
  if (!check.ok) return set({ status: 'blocked', status_detail: check.reason });

  const sent = [];
  const errors = [];
  const cfg = json(src?.config);
  for (const kind of c.speedToLead.channels) {
    try {
      if (kind === 'sms') {
        const ch = await smsChannel(ws);
        if (!ch) throw new Error('No SMS channel connected');
        const conv = await conversationOn(ws, ch, contact, phone);
        const { addMessage } = await import('../widget/service.js');
        await addMessage(conv, {
          direction: 'out',
          sender: 'bot',
          body: text,
          payload: { speedToLead: sub.public_id },
        });
        sent.push('sms');
      } else if (kind === 'whatsapp') {
        const ch = await db('channels')
          .where({ workspace_id: ws.id, type: 'whatsapp', status: 'active' })
          .orderBy('id')
          .first();
        if (!ch) throw new Error('No WhatsApp channel connected');
        const t = cfg.whatsappTemplateId
          ? await db('wa_templates')
              .where({ public_id: cfg.whatsappTemplateId, channel_id: ch.id })
              .first()
          : null;
        if (!t) throw new Error('Pick an approved WhatsApp template for this source');
        const conv = await conversationOn(ws, ch, contact, phone);
        const { sendTemplate } = await import('../messaging/templates.js');
        await sendTemplate(
          conv,
          t,
          [(f.name ?? contact.name ?? 'there').split(' ')[0], ws.name],
          null,
        );
        sent.push('whatsapp');
      }
    } catch (err) {
      errors.push(`${kind}: ${err.message}`);
    }
  }
  if (c.speedToLead.call) {
    try {
      if (await callLead(ws, contact, phone, sub)) sent.push('call');
    } catch (err) {
      errors.push(`call: ${err.message}`);
    }
  }
  const ms = Math.max(0, now.getTime() - new Date(sub.created_at).getTime());
  if (!sent.length)
    return set({
      status: 'failed',
      status_detail: errors.join('; ').slice(0, 300) || 'No channel available',
    });
  await set({
    status: 'contacted',
    channel: sent.join('+').slice(0, 16),
    contact_at: now,
    response_ms: ms,
    status_detail: errors.length ? errors.join('; ').slice(0, 300) : null,
  });
  return db('lead_submissions').where({ id: sub.id }).first();
}

/** Call the lead from the receptionist number; the AI introduces itself when they pick up. */
async function callLead(ws, contact, phone, sub) {
  const number = await db('phone_numbers')
    .where({ workspace_id: ws.id, status: 'active' })
    .orderBy('id')
    .first();
  const driver = number ? await numberDriver(number) : null;
  if (!number || !driver) return false;
  const call = await startCall(ws, {
    number,
    direction: 'outbound',
    from: number.e164,
    to: phone,
    engine: 'ivr',
    contactId: contact.id,
  });
  const url = `${base()}/voice/outbound/${call.public_id}`;
  const { sid } = await driver.call({
    to: phone,
    from: number.e164,
    url,
    // Voicebip (D-128): its agent asks our turn webhook what to say, tagged with this call.
    webhookUrl: `${base()}/voice/byom/${number.public_id}?call=${call.public_id}`,
    statusCallback: `${base()}/voice/number-status/${number.public_id}`,
    timeout: 25,
    number,
  });
  await db('calls')
    .where({ id: call.id })
    .update({ provider_sid: sid, state: JSON.stringify({ lead: sub.public_id }) });
  await db('lead_submissions').where({ id: sub.id }).update({ call_id: call.id });
  return true;
}

registerJob('leads.process', async ({ submissionId }) => {
  await processLead(submissionId);
});

// ---------------- Facebook Lead Ads ----------------

/** Webhook "leadgen" change → fetch the lead with the page token (needs leads_retrieval). */
registerJob('leads.facebook', async ({ sourceId, leadgenId }) => {
  const src = await db('lead_sources').where({ id: sourceId, active: true }).first();
  if (!src) return;
  const token = sourceCredential(src);
  if (!token) throw Object.assign(new Error('No page access token'), { permanent: true });
  const meta = (await getSetting('messaging')).meta;
  const { json: lead } = await providerFetch(
    `${meta.graphBase}/${meta.graphVersion}/${encodeURIComponent(leadgenId)}?fields=id,created_time,field_data,form_id,ad_id,is_organic&access_token=${encodeURIComponent(token)}`,
  );
  const raw = Object.fromEntries(
    (lead?.field_data ?? []).map((x) => [x.name, (x.values ?? []).join(', ')]),
  );
  await intake(src, {
    raw: { ...raw, _form_id: lead?.form_id, _ad_id: lead?.ad_id },
    externalId: leadgenId,
  });
});

export async function handleLeadgen(change) {
  const v = change?.value ?? {};
  if (!v.leadgen_id || !v.page_id) return false;
  const src = await db('lead_sources')
    .where({ type: 'facebook', external_id: String(v.page_id), active: true })
    .first();
  if (!src) return false;
  await enqueue(
    'leads.facebook',
    { sourceId: src.id, leadgenId: String(v.leadgen_id) },
    { workspaceId: src.workspace_id, priority: 1, maxAttempts: 5 },
  );
  return true;
}

// ---------------- Google Ads lead form ----------------

const GOOGLE_COLUMNS = {
  FULL_NAME: 'name',
  FIRST_NAME: 'first_name',
  LAST_NAME: 'last_name',
  PHONE_NUMBER: 'phone',
  EMAIL: 'email',
  POSTAL_CODE: 'postcode',
  COMPANY_NAME: 'company',
  CITY: 'city',
};

export function googleRaw(body) {
  const raw = {};
  for (const col of body.user_column_data ?? []) {
    const key =
      GOOGLE_COLUMNS[col.column_id] ??
      String(col.column_name ?? col.column_id ?? 'field').toLowerCase();
    raw[key] = col.string_value ?? '';
  }
  return raw;
}
