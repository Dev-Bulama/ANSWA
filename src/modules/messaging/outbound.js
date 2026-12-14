/**
 * Outbound delivery for messaging channels. Every customer-facing message
 * (AI, system, agent, template) is queued once and sent by the
 * `messaging.send` job through the channel's adapter, with retries.
 * Web chat needs nothing: the widget reads messages on its next poll.
 */
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { enqueue, PermanentJobError } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { signedUrl } from '../../adapters/storage/index.js';
import { emitToWorkspace } from '../../realtime/io.js';
import { emit } from '../../lib/events.js';
import { channelDriver } from '../../adapters/channels/index.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
export const WINDOW_HOURS = 24;
const RANK = { queued: 0, sent: 1, delivered: 2, read: 3, failed: 4 };

/** Plain text for channels without markdown/citations (SMS, WhatsApp, Telegram). */
export function plainText(s) {
  return String(s ?? '')
    .replace(/\s?(?:\[\d{1,2}\])+(?=[\s.,!?;:)]|$)/g, '')
    .replace(/\*\*([^*]+)\*\*/g, '*$1*')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1 ($2)')
    .trim();
}

async function channelOf(conv) {
  return db('channels').where({ id: conv.channel_id }).first();
}

async function contactAddress(conv, channel) {
  const link = await db('contact_channels')
    .where({ contact_id: conv.contact_id, type: channel.type })
    .orderBy('id', 'desc')
    .first();
  if (link) return link;
  if (['whatsapp', 'sms'].includes(channel.type)) {
    const c = await db('contacts').where({ id: conv.contact_id }).first('phone_e164');
    if (c?.phone_e164) return { address: c.phone_e164, opted_out_at: null };
  }
  if (channel.type === 'email') {
    const c = await db('contacts').where({ id: conv.contact_id }).first('email');
    if (c?.email) return { address: c.email, opted_out_at: null };
  }
  return null;
}

/** Can a free-form message (not a template) be sent right now? Throws with a clear reason if not. */
export async function assertCanSend(conv, { template = false } = {}) {
  const channel = await channelOf(conv);
  if (!channel || channel.type === 'web') return;
  if (channel.status === 'disconnected')
    throw new AppError(
      'CHANNEL_DISCONNECTED',
      `This ${channel.type} channel is disconnected. Reconnect it in Channels.`,
      409,
    );
  const to = await contactAddress(conv, channel);
  if (!to)
    throw new AppError(
      'NO_ADDRESS',
      'We don’t have an address for this customer on this channel.',
      409,
    );
  if (to.opted_out_at)
    throw new AppError(
      'OPTED_OUT',
      'This customer opted out (STOP). You can’t message them on this channel unless they opt back in.',
      409,
    );
  if (channel.type === 'whatsapp' && !template) {
    const fresh = await db('conversations').where({ id: conv.id }).first('window_expires_at');
    if (!fresh.window_expires_at || new Date(fresh.window_expires_at) < new Date())
      throw new AppError(
        'WINDOW_CLOSED',
        'The 24-hour WhatsApp window has closed. Send an approved template to restart the conversation.',
        409,
        { cta: ['template'] },
      );
  }
}

export async function queueOutbound(conv, row) {
  const channel = await channelOf(conv);
  if (!channel || channel.type === 'web') return;
  await db('messages').where({ id: row.id }).update({ status: 'queued' });
  await enqueue(
    'messaging.send',
    { messageId: row.id },
    { workspaceId: conv.workspace_id, maxAttempts: 5 },
  );
}

function emitStatus(m, conv) {
  emitToWorkspace(m.workspace_id, 'conversation.updated', { conversationId: conv.public_id });
}

/** Update a message's delivery status; statuses only move forward (failed always wins). */
export async function updateStatus(message, status, error = null) {
  if (!message) return;
  if (status !== 'failed' && RANK[status] <= RANK[message.status] && message.status !== 'queued')
    return;
  await db('messages')
    .where({ id: message.id })
    .update({
      status,
      error: status === 'failed' ? String(error ?? 'Not delivered').slice(0, 500) : null,
    });
  const conv = await db('conversations').where({ id: message.conversation_id }).first('public_id');
  if (conv) emitStatus(message, conv);
  await emit('message.status', { messageId: message.id, status });
}

/** Providers that can send a photo with buttons (WhatsApp Cloud API shape, Messenger, Telegram). */
export function cardCapable(channel) {
  if (!channel) return false;
  if (channel.type === 'whatsapp')
    return ['meta', 'dialog360', 'gupshup', 'gupshup_partner', 'demo'].includes(channel.provider);
  return ['messenger', 'instagram', 'telegram'].includes(channel.type);
}

/** Each product as its own message after the answer. A failed card never re-sends the answer. */
async function sendCards(driver, to, cards, channel) {
  for (const c of cards.slice(0, 4)) {
    try {
      await driver.send({
        to,
        text: channel.type === 'whatsapp' ? c.text : c.text.replace(/\*/g, ''),
        media: c.image ? { url: c.image, mime: 'image/jpeg', filename: 'product.jpg' } : null,
        buttons: c.buttons,
        card: true,
      });
    } catch (err) {
      logger.warn({ err: err.message, channel: channel.public_id }, 'product card not sent');
    }
  }
}

registerJob('messaging.send', async ({ messageId }, job) => {
  const m = await db('messages').where({ id: messageId }).first();
  if (!m || m.status === 'sent' || m.status === 'delivered' || m.status === 'read') return;
  const conv = await db('conversations').where({ id: m.conversation_id }).first();
  const channel = await channelOf(conv);
  // Business email (Phase 9B): replies typed in the inbox become real emails in the thread.
  if (channel?.type === 'email') {
    const { deliverInboxReply } = await import('../email/send.js');
    return deliverInboxReply(m, conv);
  }
  const to = await contactAddress(conv, channel);
  const payload = json(m.payload) ?? {};
  const fail = async (reason) => {
    await updateStatus(m, 'failed', reason);
    throw new PermanentJobError(reason);
  };
  if (!to) return fail('No address for this customer on this channel');
  if (to.opted_out_at && !payload.optOutConfirmation) return fail('Customer opted out');
  const files = await db('message_attachments as a')
    .join('files as f', 'f.id', 'a.file_id')
    .where('a.message_id', m.id)
    .select('f.storage_key', 'f.mime', 'f.filename');
  const file = files[0];
  const msg = {
    to: to.address,
    text: m.body ? plainText(m.body) : '',
    media: file
      ? {
          url: `${env.APP_URL}${signedUrl(file.storage_key, 6 * 3600)}`,
          mime: file.mime,
          filename: file.filename,
        }
      : null,
    template: payload.template ?? null,
    buttons: payload.buttons ?? null,
    statusCallback:
      channel.provider === 'twilio'
        ? `${env.APP_URL}/webhooks/twilio/${channel.public_id}`
        : undefined,
  };
  try {
    const partner = channel.provider === 'gupshup_partner';
    const platformSms = channel.provider === 'platform_sms';
    // Platform-paid WhatsApp: each business has a monthly message cap (D-085).
    if (partner) await (await import('./gupshup-partner.js')).assertPartnerQuota(channel);
    // Platform-paid SMS: the plan's monthly SMS allowance (D-127).
    if (platformSms) await (await import('./platform-sms.js')).assertSmsQuota(channel);
    const driver = await channelDriver(channel);
    // Product cards (D-133): their own messages where the channel can show them, else a list.
    const cards = payload.cards?.length && channel.type !== 'web' ? payload.cards : null;
    const asCards = cards && cardCapable(channel);
    if (cards && !asCards) {
      msg.text = `${msg.text}${payload.cardsText ?? ''}`;
      msg.buttons = msg.buttons ?? payload.cardButtons ?? null;
    }
    const r = await driver.send(msg);
    if (partner) await (await import('./gupshup-partner.js')).countPartnerSend(channel);
    if (platformSms) await (await import('./platform-sms.js')).countSmsSend(channel, msg.text);
    await db('messages')
      .where({ id: m.id })
      .update({ status: 'sent', external_id: r.externalId, error: null });
    await db('channels')
      .where({ id: channel.id })
      .update({ last_seen_at: new Date(), last_error: null });
    emitStatus(m, conv);
    if (asCards) await sendCards(driver, to.address, cards, channel);
    if (r.simulateStatuses)
      await enqueue(
        'messaging.simulate',
        { messageId: m.id, step: 'delivered' },
        { delayMs: 1500, workspaceId: m.workspace_id },
      );
  } catch (err) {
    const permanent =
      err.permanent || err instanceof PermanentJobError || job.attempts >= job.max_attempts;
    logger.warn({ err: err.message, channel: channel.public_id, permanent }, 'channel send failed');
    if (permanent) {
      await db('channels')
        .where({ id: channel.id })
        .update({ last_error: String(err.message).slice(0, 500) });
      // The connection itself is broken (expired token, rejected key): tell the owner (D-131).
      const { isConnectionError, channelBroken } = await import('../billing/owner-alerts.js');
      if (isConnectionError(err)) await channelBroken(channel);
      return fail(
        String(err.message)
          .replace(/^\d{3}\s/, '')
          .slice(0, 300),
      );
    }
    throw err;
  }
});

// Demo channels: pretend the customer's phone received and read the message.
registerJob('messaging.simulate', async ({ messageId, step }) => {
  const m = await db('messages').where({ id: messageId }).first();
  if (!m) return;
  await updateStatus(m, step);
  if (step === 'delivered')
    await enqueue(
      'messaging.simulate',
      { messageId, step: 'read' },
      { delayMs: 3000, workspaceId: m.workspace_id },
    );
});
