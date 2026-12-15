/**
 * Chat forms (D-143): short forms customers fill in without leaving the chat.
 *   - WhatsApp (Meta Cloud API numbers): sent as a WhatsApp Flow. We build the Flow JSON from the
 *     form's fields, create and publish it on the number's WhatsApp Business Account the first time
 *     it is sent (and again after an edit), and read the answers from the `nfm_reply` message.
 *   - Every other channel (website chat, Messenger, Instagram, SMS, other WhatsApp providers): a link
 *     to the hosted page /wf/:token, signed per conversation so the answers land in that chat.
 * Forms go out when the customer's message mentions one of the form's keywords (before the AI
 * answers), or when an agent sends one from the inbox. Answers update the contact (name, email,
 * phone), add the form's tag, post a summary in the chat, thank the customer and notify the team.
 */
import crypto from 'node:crypto';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { randomToken } from '../../lib/crypto.js';
import { logger } from '../../lib/logger.js';
import { emit } from '../../lib/events.js';
import { getSetting } from '../platform/settings.service.js';
import { channelDriver } from '../../adapters/channels/index.js';
import { notifyWorkspace } from '../notifications/service.js';

export const MAX_FORMS = 20;
export const FIELD_TYPES = ['text', 'long', 'email', 'phone', 'number', 'choice', 'date'];
export const PURPOSES = [
  'LEAD_GENERATION',
  'APPOINTMENT_BOOKING',
  'SIGN_UP',
  'CONTACT_US',
  'CUSTOMER_SUPPORT',
  'SURVEY',
  'OTHER',
];
/** Providers that speak Cloud API Flows with the business's own token. */
const FLOW_PROVIDERS = ['meta', 'demo'];
const json = (v, d = null) => (v == null ? d : typeof v === 'string' ? JSON.parse(v) : v);
const base = () => env.APP_URL.replace(/\/$/, '');
const secret = () => env.SESSION_SECRET || 'dev-secret';

/* ---------------- CRUD ---------------- */

export function serializeForm(f) {
  const flows = json(f.flows, {});
  return {
    id: f.public_id,
    title: f.title,
    intro: f.intro,
    button: f.button,
    purpose: f.purpose,
    fields: json(f.fields, []),
    keywords: json(f.keywords, []),
    thanks: f.thanks,
    notify: Boolean(f.notify),
    tag: f.tag,
    enabled: Boolean(f.enabled),
    url: `${base()}/wf/${f.token}`,
    whatsapp: Object.values(flows).map((x) => ({
      status: x.id ? 'published' : 'error',
      error: x.error ?? null,
    })),
    stats: { sent: f.sent, submissions: f.submissions },
    createdAt: f.created_at,
  };
}

export async function listForms(ws) {
  const rows = await db('chat_forms').where({ workspace_id: ws.id }).orderBy('id');
  return rows.map(serializeForm);
}

export async function formFor(ws, publicId) {
  const f = await db('chat_forms')
    .where({ workspace_id: ws.id, public_id: String(publicId) })
    .first();
  if (!f) throw notFound('Form');
  return f;
}

function rowFrom(input) {
  const row = {};
  for (const [k, col] of [
    ['title', 'title'],
    ['intro', 'intro'],
    ['button', 'button'],
    ['purpose', 'purpose'],
    ['thanks', 'thanks'],
    ['notify', 'notify'],
    ['tag', 'tag'],
    ['enabled', 'enabled'],
  ])
    if (input[k] !== undefined) row[col] = input[k] === '' ? null : input[k];
  if (input.fields !== undefined) {
    const keys = input.fields.map((f) => f.key);
    if (new Set(keys).size !== keys.length)
      throw new AppError('DUPLICATE_FIELD', 'Two questions have the same key.', 422);
    for (const f of input.fields)
      if (f.type === 'choice' && (f.options ?? []).length < 2)
        throw new AppError('NO_OPTIONS', `Give “${f.label}” at least two choices.`, 422);
    row.fields = JSON.stringify(input.fields);
  }
  if (input.keywords !== undefined)
    row.keywords = JSON.stringify(
      [...new Set(input.keywords.map((k) => k.trim().toLowerCase()).filter(Boolean))].slice(0, 20),
    );
  return row;
}

export async function createForm(ws, input) {
  const n = await db('chat_forms').where({ workspace_id: ws.id }).count({ n: '*' }).first();
  if (Number(n.n) >= MAX_FORMS)
    throw new AppError('TOO_MANY', `You can have up to ${MAX_FORMS} forms.`, 422);
  const publicId = newPublicId();
  await db('chat_forms').insert({
    ...rowFrom(input),
    public_id: publicId,
    workspace_id: ws.id,
    token: randomToken(18),
  });
  return serializeForm(await formFor(ws, publicId));
}

export async function updateForm(ws, publicId, input) {
  const f = await formFor(ws, publicId);
  const row = rowFrom(input);
  if (Object.keys(row).length) await db('chat_forms').where({ id: f.id }).update(row);
  return serializeForm(await formFor(ws, publicId));
}

export async function deleteForm(ws, publicId) {
  const f = await formFor(ws, publicId);
  await db('chat_forms').where({ id: f.id }).delete();
}

export async function listSubmissions(ws, publicId) {
  const f = await formFor(ws, publicId);
  const rows = await db('chat_form_submissions')
    .leftJoin('contacts', 'contacts.id', 'chat_form_submissions.contact_id')
    .leftJoin('conversations', 'conversations.id', 'chat_form_submissions.conversation_id')
    .where('chat_form_submissions.form_id', f.id)
    .orderBy('chat_form_submissions.id', 'desc')
    .limit(200)
    .select(
      'chat_form_submissions.*',
      'contacts.public_id as contact_public_id',
      'contacts.name as contact_name',
      'conversations.public_id as conversation_public_id',
    );
  return rows.map((s) => ({
    id: s.public_id,
    channel: s.channel,
    data: json(s.data, {}),
    contact: s.contact_public_id ? { id: s.contact_public_id, name: s.contact_name } : null,
    conversationId: s.conversation_public_id ?? null,
    at: s.created_at,
  }));
}

/* ---------------- WhatsApp Flow ---------------- */

const flowName = (k) => k.replace(/[^a-z0-9_]/g, '_');

/** Flow JSON for a single-screen form; the Footer's `complete` returns every answer. */
export function flowJson(form, version = '7.3') {
  const fields = json(form.fields, []);
  const children = [];
  if (form.intro) children.push({ type: 'TextBody', text: String(form.intro).slice(0, 4096) });
  for (const f of fields) {
    const name = flowName(f.key);
    const common = { name, label: String(f.label).slice(0, 30), required: Boolean(f.required) };
    if (f.type === 'long') children.push({ type: 'TextArea', ...common });
    else if (f.type === 'choice')
      children.push({
        type: 'Dropdown',
        ...common,
        'data-source': (f.options ?? []).slice(0, 200).map((o, i) => ({
          id: `o${i}`,
          title: String(o).slice(0, 30),
        })),
      });
    else if (f.type === 'date') children.push({ type: 'DatePicker', ...common });
    else
      children.push({
        type: 'TextInput',
        ...common,
        'input-type': { email: 'email', phone: 'phone', number: 'number' }[f.type] ?? 'text',
      });
  }
  children.push({
    type: 'Footer',
    label: String(form.button || 'Send').slice(0, 30),
    'on-click-action': {
      name: 'complete',
      payload: Object.fromEntries(
        fields.map((f) => [flowName(f.key), `\${form.${flowName(f.key)}}`]),
      ),
    },
  });
  return {
    version,
    screens: [
      {
        id: 'FORM',
        title: String(form.title).slice(0, 30),
        terminal: true,
        success: true,
        layout: { type: 'SingleColumnLayout', children },
      },
    ],
  };
}

const hashOf = (obj) =>
  crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex').slice(0, 16);

/**
 * The published Flow for this form on this WhatsApp number, created on first use and again after
 * the form changes. Returns null (the caller sends a link) when the number can't take Flows.
 */
export async function ensureFlow(form, channel) {
  if (channel.type !== 'whatsapp' || !FLOW_PROVIDERS.includes(channel.provider)) return null;
  const version = (await getSetting('messaging')).meta?.flowJsonVersion || '7.3';
  const body = flowJson(form, version);
  const hash = hashOf(body);
  const flows = json(form.flows, {});
  const have = flows[channel.public_id];
  if (have?.id && have.hash === hash) return have.id;
  if (have?.error && have.hash === hash) return null; // Meta refused this version already
  const driver = await channelDriver(channel);
  if (typeof driver.createFlow !== 'function') return null;
  try {
    const { id } = await driver.createFlow({
      name: `${form.title} ${form.public_id.slice(-6)}`.slice(0, 60),
      categories: [form.purpose || 'OTHER'],
      flowJson: body,
    });
    flows[channel.public_id] = { id, hash, at: new Date().toISOString() };
  } catch (err) {
    logger.warn({ err: err.message, form: form.public_id }, 'WhatsApp Flow publish failed');
    flows[channel.public_id] = { error: String(err.message).slice(0, 300), hash };
  }
  await db('chat_forms')
    .where({ id: form.id })
    .update({ flows: JSON.stringify(flows) });
  return flows[channel.public_id].id ?? null;
}

/* ---------------- sending ---------------- */

const sign = (s) =>
  crypto.createHmac('sha256', secret()).update(s).digest('base64url').slice(0, 22);
/** Hosted link that ties the answers to this conversation. */
export const formLink = (form, conv) =>
  conv
    ? `${base()}/wf/${form.token}?c=${conv.public_id}&s=${sign(`${form.token}:${conv.public_id}`)}`
    : `${base()}/wf/${form.token}`;
export const checkLink = (form, convId, sig) =>
  Boolean(convId && sig) && sign(`${form.token}:${convId}`) === sig;

/** Send a form in a conversation, as a WhatsApp Flow where possible, else as a link. */
export async function sendForm(conv, form, { sender = 'bot', senderUserId = null } = {}) {
  const { addMessage } = await import('../widget/service.js');
  const channel = conv.channel_id
    ? await db('channels').where({ id: conv.channel_id }).first()
    : null;
  const flowId = channel ? await ensureFlow(form, channel) : null;
  const intro = form.intro || `Please fill in this short form: ${form.title}.`;
  let message;
  if (flowId)
    ({ message } = await addMessage(conv, {
      direction: 'out',
      sender,
      senderUserId,
      body: intro,
      payload: {
        form: form.public_id,
        flow: {
          id: flowId,
          token: `form:${form.public_id}`,
          cta: String(form.button || 'Open form').slice(0, 30),
          header: String(form.title).slice(0, 60),
        },
      },
    }));
  else {
    const url = formLink(form, conv);
    const web = !channel || channel.type === 'web';
    ({ message } = await addMessage(conv, {
      direction: 'out',
      sender,
      senderUserId,
      body: web ? intro : `${intro}\n${url}`,
      payload: {
        form: form.public_id,
        ...(web ? { link: { url, label: String(form.button || 'Open form').slice(0, 40) } } : {}),
      },
    }));
  }
  await db('chat_forms')
    .where({ id: form.id })
    .update({ sent: db.raw('sent + 1') });
  return message;
}

/** Agent action from the inbox. */
export async function sendFormFromInbox(ws, user, conversationPublicId, formPublicId) {
  const conv = await db('conversations')
    .where({ workspace_id: ws.id, public_id: String(conversationPublicId) })
    .first();
  if (!conv) throw notFound('Conversation');
  const form = await formFor(ws, formPublicId);
  if (conv.channel_id) {
    const { assertCanSend } = await import('../messaging/outbound.js');
    await assertCanSend(conv);
  }
  return sendForm(conv, form, { sender: 'agent', senderUserId: user.id });
}

const words = (s) =>
  ` ${String(s ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()} `;

/**
 * Before the AI answers: a message mentioning a form's keyword gets the form (once per
 * conversation per day). Returns the sent message, or false.
 */
export async function offerForm(conv, text) {
  const t = words(text);
  if (t.trim().length < 2) return false;
  const forms = await db('chat_forms')
    .where({ workspace_id: conv.workspace_id, enabled: true })
    .whereNotNull('keywords');
  const hit = forms.find((f) =>
    json(f.keywords, []).some((k) => t.includes(` ${words(k).trim()} `)),
  );
  if (!hit) return false;
  const recent = await db('messages')
    .where({ conversation_id: conv.id, direction: 'out' })
    .where('created_at', '>', new Date(Date.now() - 86400e3))
    .whereRaw("JSON_UNQUOTE(JSON_EXTRACT(payload, '$.form')) = ?", [hit.public_id])
    .first('id');
  if (recent) return false;
  return sendForm(conv, hit);
}

/* ---------------- answers ---------------- */

/** Check answers against the form; returns { data, errors } with labels as keys for display. */
export function validateAnswers(form, raw) {
  const fields = json(form.fields, []);
  const data = {};
  const errors = {};
  for (const f of fields) {
    let v = raw?.[flowName(f.key)] ?? raw?.[f.key];
    if (Array.isArray(v)) v = v.join(', ');
    v =
      v == null
        ? ''
        : String(v)
            .trim()
            .slice(0, f.type === 'long' ? 2000 : 300);
    if (f.type === 'choice' && /^o\d+$/.test(v)) v = (f.options ?? [])[Number(v.slice(1))] ?? v;
    if (!v) {
      if (f.required) errors[f.key] = 'Please fill this in';
      continue;
    }
    if (f.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))
      errors[f.key] = 'Please check the email address';
    else if (f.type === 'phone' && !/^\+?[0-9 ()-]{7,20}$/.test(v))
      errors[f.key] = 'Please check the phone number';
    else if (f.type === 'number' && !/^-?\d+([.,]\d+)?$/.test(v))
      errors[f.key] = 'Please enter a number';
    else if (f.type === 'choice' && !(f.options ?? []).includes(v))
      errors[f.key] = 'Please pick one of the choices';
    data[f.key] = v;
  }
  return { data, errors };
}

export function summary(form, data) {
  const fields = json(form.fields, []);
  const lines = fields.filter((f) => data[f.key]).map((f) => `${f.label}: ${data[f.key]}`);
  return `📝 ${form.title}\n${lines.join('\n')}`;
}

/** Name, email and phone answers fill in the contact where it has none. */
async function updateContact(contactId, form, data) {
  if (!contactId) return;
  const c = await db('contacts').where({ id: contactId }).first();
  if (!c) return;
  const fields = json(form.fields, []);
  const byType = (t, keys) =>
    fields.find((f) => f.type === t || keys.some((k) => f.key.includes(k)));
  const patch = {};
  const name = fields.find((f) => /(^|_)name$|full_name|^name/.test(f.key));
  const email = byType('email', ['email']);
  const phone = byType('phone', ['phone']);
  if (name && data[name.key] && !c.name) patch.name = data[name.key].slice(0, 160);
  if (email && data[email.key] && !c.email)
    patch.email = data[email.key].toLowerCase().slice(0, 191);
  if (phone && data[phone.key] && !c.phone_e164)
    patch.phone_e164 = data[phone.key].replace(/[^\d+]/g, '').slice(0, 32);
  if (Object.keys(patch).length) await db('contacts').where({ id: c.id }).update(patch);
  if (form.tag) {
    const name = String(form.tag).slice(0, 48);
    await db.raw('INSERT IGNORE INTO tags (public_id, workspace_id, name) VALUES (?,?,?)', [
      newPublicId(),
      c.workspace_id,
      name,
    ]);
    const tag = await db('tags').where({ workspace_id: c.workspace_id, name }).first();
    await db.raw(
      'INSERT IGNORE INTO contact_tags (workspace_id, contact_id, tag_id) VALUES (?,?,?)',
      [c.workspace_id, c.id, tag.id],
    );
  }
}

/**
 * Store answers. `conv` is set for chat answers (the thank-you goes there). `recordMessage`: post
 * the summary as the customer's message (hosted page); WhatsApp already stored the reply message.
 */
export async function submitForm(
  form,
  raw,
  {
    conv = null,
    contactId = null,
    channel = 'web',
    recordMessage = false,
    inboundMessageId = null,
  } = {},
) {
  const { data, errors } = validateAnswers(form, raw);
  if (Object.keys(errors).length) return { errors };
  const cid = contactId ?? conv?.contact_id ?? null;
  await db('chat_form_submissions').insert({
    public_id: newPublicId(),
    workspace_id: form.workspace_id,
    form_id: form.id,
    contact_id: cid,
    conversation_id: conv?.id ?? null,
    channel,
    data: JSON.stringify(data),
  });
  await db('chat_forms')
    .where({ id: form.id })
    .update({ submissions: db.raw('submissions + 1') });
  await updateContact(cid, form, data);
  const text = summary(form, data);
  if (conv) {
    const { addMessage } = await import('../widget/service.js');
    if (inboundMessageId)
      await db('messages').where({ id: inboundMessageId }).update({ body: text });
    else if (recordMessage)
      await addMessage(conv, {
        direction: 'in',
        sender: 'contact',
        body: text,
        payload: { formReply: form.public_id },
      });
    await addMessage(conv, {
      direction: 'out',
      sender: 'bot',
      body:
        form.thanks || 'Thank you! We’ve received your details and will get back to you shortly.',
    });
  }
  if (form.notify) {
    const ws = await db('workspaces').where({ id: form.workspace_id }).first();
    await notifyWorkspace(form.workspace_id, ['owner', 'admin'], {
      type: 'form_submitted',
      title: `New “${form.title}” form`,
      body: text.split('\n').slice(1, 4).join(' · ').slice(0, 200),
      link: conv
        ? `/app/w/${ws.public_id}/inbox/${conv.public_id}`
        : `/app/w/${ws.public_id}/channels/forms`,
    }).catch((err) => logger.warn({ err: err.message }, 'form notification failed'));
  }
  await emit('form.submitted', {
    workspaceId: form.workspace_id,
    formId: form.id,
    contactId: cid,
    conversationId: conv?.id ?? null,
    data,
  });
  return { data };
}

/** A completed WhatsApp Flow (nfm_reply). Returns true when it was one of our forms. */
export async function handleFlowReply(conv, reply, { inboundMessageId = null } = {}) {
  const token = String(reply?.flow_token ?? '');
  const m = /^form:([0-9A-HJKMNP-TV-Z]{26})$/.exec(token);
  if (!m) return false;
  const form = await db('chat_forms')
    .where({ workspace_id: conv.workspace_id, public_id: m[1] })
    .first();
  if (!form) return false;
  const r = await submitForm(form, reply, { conv, channel: 'whatsapp', inboundMessageId });
  if (r.errors) {
    const { addMessage } = await import('../widget/service.js');
    await addMessage(conv, {
      direction: 'out',
      sender: 'bot',
      body: `Something in the form needs another look: ${Object.values(r.errors)[0]}. Please open it again.`,
    });
  }
  return true;
}
