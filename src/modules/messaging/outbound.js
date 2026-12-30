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
import { newPublicId } from '../../lib/ids.js';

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
  return ['messenger', 'instagram', 'telegram', 'line', 'viber'].includes(channel.type);
}

/**
 * The ways to send one card, richest first (D-137): photo + buttons, buttons only, plain text.
 * A provider that rejects the photo (format, size, unreachable link) still gets the product.
 */
export function cardAttempts(c, channel) {
  const text = channel.type === 'whatsapp' ? c.text : c.text.replace(/\*/g, '');
  const steps = [];
  if (c.image)
    steps.push({
      text,
      media: { url: c.image, mime: 'image/jpeg', filename: 'product.jpg' },
      buttons: c.buttons,
      card: true,
    });
  steps.push({ text, media: null, buttons: c.buttons, card: true });
  steps.push({
    text: `${text}\n\n${(c.buttons ?? []).map((b, i) => `Reply ${i + 1} for ${b.title}`).join('\n')}`.trim(),
    media: null,
    buttons: null,
  });
  return steps;
}

/** A stored card; once sent as text, "1"/"2" pick its buttons (see `numberedChoice`). */
const cardPayload = (c, step, total) => ({
  productCard: { ...c, step },
  ...(step === total - 1 ? { options: c.buttons ?? [] } : {}),
});

/**
 * WhatsApp numbers linked to a Meta catalogue show products as catalogue messages (D-143): the
 * customer can browse and build a cart inside WhatsApp. Returns false (send cards instead) when
 * there's no catalogue or WhatsApp refuses the message (e.g. items missing from the catalogue).
 */
async function sendCatalog(driver, to, cards, channel, m) {
  const { catalogOf, retailerIdsFor } = await import('../commerce/wa-catalog.js');
  const catalogId = catalogOf(channel);
  if (!catalogId) return false;
  const items = await retailerIdsFor(
    m.workspace_id,
    cards.map((c) => c.id),
  );
  if (!items.length) return false;
  try {
    await driver.send({
      to,
      text: items.length === 1 ? '' : 'Tap to see the details and add to your cart.',
      products: { catalogId, items, header: 'Our products' },
    });
    return true;
  } catch (err) {
    logger.info({ err: err.message }, 'catalogue message refused; sending cards');
    return false;
  }
}

/**
 * Each product as its own message after the answer, stored as a bot message so the inbox shows
 * it with its ticks (and a failed one can be re-sent simply). A failed card never re-sends the
 * answer; a card the provider refuses is retried without the photo, then as text.
 */
async function sendCards(driver, to, cards, channel, m) {
  for (const c of cards.slice(0, 4)) {
    const steps = cardAttempts(c, channel);
    let sent = null;
    let step = 0;
    let lastError = null;
    for (; step < steps.length && !sent; step++) {
      try {
        sent = await driver.send({ to, ...steps[step] });
      } catch (err) {
        lastError = err;
        logger.warn(
          { err: err.message, channel: channel.public_id, step },
          'product card not sent, trying a simpler form',
        );
      }
    }
    await db('messages').insert({
      public_id: newPublicId(),
      workspace_id: m.workspace_id,
      conversation_id: m.conversation_id,
      direction: 'out',
      sender: 'bot',
      type: 'text',
      body: c.text,
      payload: JSON.stringify(cardPayload(c, sent ? step - 1 : step, steps.length)),
      status: sent ? 'sent' : 'failed',
      external_id: sent?.externalId ?? null,
      error: sent ? null : String(lastError?.message ?? 'Not delivered').slice(0, 500),
    });
  }
}

/**
 * A card the provider accepted and then reported as failed (usually the photo): send it again
 * in the next simpler form (job `messaging.card.retry`, D-137).
 */
export async function retryFailedCard(message) {
  const card = json(message?.payload)?.productCard;
  if (!card) return false;
  const conv = await db('conversations').where({ id: message.conversation_id }).first();
  const channel = conv && (await channelOf(conv));
  if (!channel) return false;
  const steps = cardAttempts(card, channel);
  const next = (card.step ?? 0) + 1;
  if (next >= steps.length) return false;
  await enqueue(
    'messaging.card.retry',
    { messageId: message.id, step: next },
    { workspaceId: message.workspace_id },
  );
  return true;
}

registerJob('messaging.card.retry', async ({ messageId, step }) => {
  const m = await db('messages').where({ id: messageId }).first();
  const card = json(m?.payload)?.productCard;
  if (!card) return;
  const conv = await db('conversations').where({ id: m.conversation_id }).first();
  const channel = await channelOf(conv);
  const to = await contactAddress(conv, channel);
  if (!to || to.opted_out_at) return;
  const steps = cardAttempts(card, channel);
  const driver = await channelDriver(channel);
  for (let i = step; i < steps.length; i++) {
    try {
      const r = await driver.send({ to: to.address, ...steps[i] });
      await db('messages')
        .where({ id: m.id })
        .update({
          status: 'sent',
          error: null,
          external_id: r.externalId ?? null,
          payload: JSON.stringify(cardPayload(card, i, steps.length)),
        });
      emitStatus(m, conv);
      return;
    } catch (err) {
      logger.warn({ err: err.message, channel: channel.public_id, step: i }, 'card retry failed');
    }
  }
});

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
    // A form as a WhatsApp Flow (D-143); other channels got a link in the text.
    flow: channel.type === 'whatsapp' && payload.flow ? payload.flow : null,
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
    if (platformSms) await (await import('./platform-sms.js')).assertSmsQuota(channel, msg.text);
    const driver = await channelDriver(channel);
    // Product cards (D-133): their own messages where the channel can show them, else a list.
    const cards = payload.cards?.length && channel.type !== 'web' ? payload.cards : null;
    const asCards = cards && cardCapable(channel);
    if (cards && !asCards) {
      msg.text = `${msg.text}${payload.cardsText ?? ''}`;
      msg.buttons = msg.buttons ?? payload.cardButtons ?? null;
    }
    // Card photos render while the answer goes out, so the provider's fetch is instant (D-137).
    const warming = asCards
      ? import('../commerce/card-image.js').then((x) => x.warmCardImages(cards.map((c) => c.image)))
      : null;
    // A spoken reply (D-220): WhatsApp audio has no caption, so the voice note goes first, then the
    // words (with their buttons and links). A failed voice note never holds up the answer.
    let r;
    if (payload.voiceReply && msg.media?.mime?.startsWith('audio/') && msg.text) {
      await driver
        .send({ ...msg, text: '', buttons: null, flow: null })
        .catch((err) => logger.warn({ err: err.message }, 'voice reply not delivered'));
      r = await driver.send({ ...msg, media: null });
    } else r = await driver.send(msg);
    if (partner) await (await import('./gupshup-partner.js')).countPartnerSend(channel);
    if (platformSms) await (await import('./platform-sms.js')).countSmsSend(channel, msg.text);
    await db('messages')
      .where({ id: m.id })
      .update({ status: 'sent', external_id: r.externalId, error: null });
    await db('channels')
      .where({ id: channel.id })
      .update({ last_seen_at: new Date(), last_error: null });
    emitStatus(m, conv);
    if (asCards && !(await sendCatalog(driver, to.address, cards, channel, m))) {
      await Promise.race([warming, new Promise((ok) => setTimeout(ok, 4000))]);
      await sendCards(driver, to.address, cards, channel, m);
    }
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
