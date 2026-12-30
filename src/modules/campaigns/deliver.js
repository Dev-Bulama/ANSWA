/**
 * Send one marketing/automated message to a contact on a channel (SMS,
 * WhatsApp template or email), used by campaigns, drips and review requests.
 * Callers check `canContact()` first; this only delivers.
 */
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { newPublicId } from '../../lib/ids.js';
import { AppError } from '../../lib/errors.js';
import { escapeHtml, layout } from '../mail/render.js';
import { getSetting } from '../platform/settings.service.js';

const base = () => env.APP_URL.replace(/\/$/, '');

export async function conversationOn(ws, channel, contact, address) {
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
      meta: JSON.stringify({ mode: channel.type, from: 'campaign' }),
    });
    conv = await db('conversations').where({ public_id: pid }).first();
  }
  return conv;
}

/** Text → simple email HTML: paragraphs, line breaks, links. */
export function textToHtml(text) {
  return String(text ?? '')
    .split(/\n{2,}/)
    .map(
      (p) =>
        `<p>${escapeHtml(p)
          .replace(/\n/g, '<br>')
          .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>')}</p>`,
    )
    .join('');
}

/**
 * @param {{ws: object, channel: object|null, type: 'sms'|'whatsapp'|'email', contact: object,
 *   body?: string, subject?: string, template?: object, templateVars?: string[], unsubscribeUrl?: string,
 *   openUrl?: string,
 *   payload?: object}} p
 * @returns {Promise<{messageId?: number, address: string}>}
 */
export async function deliver({
  ws,
  channel,
  type,
  contact,
  body,
  subject,
  template,
  templateVars = [],
  unsubscribeUrl,
  openUrl,
  payload = {},
}) {
  if (type === 'email') {
    if (!contact.email) throw new AppError('NO_ADDRESS', 'No email address', 422);
    const brand = await getSetting('branding');
    const footer = unsubscribeUrl
      ? `<p style="font-size:12px;color:#64748b">You’re receiving this because you agreed to hear from ${escapeHtml(ws.name)}. <a href="${unsubscribeUrl}">Unsubscribe</a></p>`
      : '';
    // Open tracking (D-215): a 1×1 image per recipient. Approximate: some mail apps load every image.
    const pixel = openUrl
      ? `<img src="${openUrl}" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px">`
      : '';
    const html = layout({
      bodyHtml: textToHtml(body) + footer + pixel,
      brand: { ...brand, name: ws.name },
      preheader: subject ?? '',
    });
    const text = `${body}\n\n${unsubscribeUrl ? `Unsubscribe: ${unsubscribeUrl}` : ''}`;
    // The business's own verified domain when it has one, else the platform's address (D-215).
    const { campaignSender } = await import('./email.js');
    const sender = await campaignSender(ws);
    const headers = unsubscribeUrl
      ? {
          'List-Unsubscribe': `<${unsubscribeUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        }
      : undefined;
    const { id } = await sender.send({
      from: { name: ws.name },
      to: contact.email,
      subject: subject ?? ws.name,
      html,
      text,
      replyTo: ws.email ?? undefined,
      headers,
    });
    await db('email_logs').insert({
      workspace_id: ws.id,
      template: 'campaign',
      to_email: contact.email.slice(0, 191),
      subject: String(subject ?? '').slice(0, 255),
      driver: sender.name,
      status: 'sent',
      provider_id: id ?? null,
      preview_html: sender.isMock ? html : null,
    });
    return {
      address: contact.email,
      providerId: id ? String(id).replace(/^<|>$/g, '').slice(0, 191) : null,
      sentFrom: sender.fromAddress,
    };
  }
  if (!channel || channel.status !== 'active')
    throw new AppError('CHANNEL_UNAVAILABLE', `No connected ${type} channel`, 422);
  const link = await db('contact_channels')
    .where({ contact_id: contact.id, type: channel.type })
    .orderBy('id', 'desc')
    .first();
  const address = link?.address ?? contact.phone_e164;
  if (!address) throw new AppError('NO_ADDRESS', 'No phone number', 422);
  const conv = await conversationOn(ws, channel, contact, address);
  if (type === 'whatsapp') {
    if (!template)
      throw new AppError('TEMPLATE_REQUIRED', 'WhatsApp broadcasts need an approved template', 422);
    const { sendTemplate } = await import('../messaging/templates.js');
    const { row } = await sendTemplate(conv, template, templateVars, null);
    if (Object.keys(payload).length) {
      const prev = typeof row.payload === 'string' ? JSON.parse(row.payload) : (row.payload ?? {});
      await db('messages')
        .where({ id: row.id })
        .update({ payload: JSON.stringify({ ...prev, ...payload }) });
    }
    return { messageId: row.id, address };
  }
  const { addMessage } = await import('../widget/service.js');
  const { row } = await addMessage(conv, { direction: 'out', sender: 'system', body, payload });
  return { messageId: row.id, address };
}

export const trackUrl = (token, idx) => `${base()}/r/${token}/${idx}`;
export const unsubscribeUrlFor = (token) => `${base()}/u/${token}`;
export const openUrlFor = (token) => `${base()}/r/${token}/o.gif`;
