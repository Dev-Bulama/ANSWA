/**
 * Inbound pipeline for messaging channels (WhatsApp, SMS, Telegram, Messenger,
 * Instagram, demo). Webhooks store each event once in `inbound_events`; this job
 * turns it into a contact, a conversation message and (unless a person has taken
 * over) an AI reply that goes back out on the same channel.
 */
import { db } from '../../db/knex.js';
import { newPublicId } from '../../lib/ids.js';
import { normalizePhone } from '../../lib/phone.js';
import { logger } from '../../lib/logger.js';
import { emit } from '../../lib/events.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { scoped } from '../../lib/tenantRepo.js';
import { getSetting } from '../platform/settings.service.js';
import { storeUpload } from '../system/files.service.js';
import { resolveTranscription } from '../ai/resolve.js';
import { recordUsage } from '../ai/metering.js';
import { channelDriver } from '../../adapters/channels/index.js';
import { addMessage, visitorMessage } from '../widget/service.js';
import { ratingReply } from '../widget/csat.js';
import { updateStatus, retryFailedCard, WINDOW_HOURS } from './outbound.js';
import { buttonsOf, resolveTap } from './taps.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const PHONE_CHANNELS = ['whatsapp', 'sms'];
const MEDIA_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'application/pdf',
  'audio/ogg',
  'audio/mpeg',
  'audio/mp4',
  'audio/aac',
  'audio/amr',
  'audio/webm',
  'video/mp4',
];

/** Store a webhook event once and queue it. Returns false if we've seen it before. */
export async function recordInbound(provider, channelId, ev) {
  const externalId =
    ev.kind === 'status' ? `${ev.externalId}:${ev.status}` : String(ev.externalId ?? '');
  if (!externalId) return false;
  const [ins] = await db.raw(
    'INSERT IGNORE INTO inbound_events (provider, external_id, channel_id, kind, payload) VALUES (?,?,?,?,?)',
    [provider, externalId.slice(0, 191), channelId, ev.kind, JSON.stringify(ev)],
  );
  if (!ins.affectedRows) return false;
  await enqueue('messaging.inbound', { eventId: ins.insertId }, { maxAttempts: 4 });
  return true;
}

async function resolveContact(channel, ev, country) {
  const repo = scoped(db, Number(channel.workspace_id));
  const isPhone = PHONE_CHANNELS.includes(channel.type);
  const address = isPhone ? (normalizePhone(ev.from, country) ?? String(ev.from)) : String(ev.from);
  const link = await repo.table('contact_channels').where({ type: channel.type, address }).first();
  let contact = link ? await repo.table('contacts').where({ id: link.contact_id }).first() : null;
  if (contact?.deleted_at)
    contact = contact.merged_into_id
      ? await repo.table('contacts').where({ id: contact.merged_into_id }).first()
      : null;
  let created = false;
  if (!contact && isPhone)
    contact = await repo
      .table('contacts')
      .where({ phone_e164: address })
      .whereNull('deleted_at')
      .first();
  if (!contact) {
    const publicId = newPublicId();
    const [id] = await repo.insert('contacts', {
      public_id: publicId,
      name: ev.name || null,
      phone_e164: isPhone ? address : null,
      lifecycle: isPhone ? 'lead' : 'visitor',
      source: channel.type,
      last_seen_at: new Date(),
    });
    contact = await repo.table('contacts').where({ id }).first();
    created = true;
  } else {
    const patch = { last_seen_at: new Date() };
    if (!contact.name && ev.name) patch.name = ev.name;
    await repo.table('contacts').where({ id: contact.id }).update(patch);
  }
  if (link && link.contact_id !== contact.id)
    await db('contact_channels').where({ id: link.id }).update({ contact_id: contact.id });
  if (!link)
    await db.raw(
      'INSERT IGNORE INTO contact_channels (workspace_id, contact_id, type, address, display_name) VALUES (?,?,?,?,?)',
      [channel.workspace_id, contact.id, channel.type, address, ev.name ?? null],
    );
  if (created) {
    await emit('contact.created', {
      workspaceId: channel.workspace_id,
      contactId: contact.id,
      source: channel.type,
    });
    if (isPhone)
      emit('lead.captured', {
        workspaceId: channel.workspace_id,
        contactId: contact.id,
        source: channel.type,
      });
  }
  return { contact, address };
}

async function resolveConversation(channel, contact) {
  const repo = scoped(db, Number(channel.workspace_id));
  const recent = await repo
    .table('conversations')
    .where({ channel_id: channel.id, contact_id: contact.id })
    .whereNull('deleted_at')
    .orderBy('id', 'desc')
    .first();
  // Continue the latest conversation unless it was closed more than a day ago.
  if (
    recent &&
    (recent.status !== 'closed' ||
      new Date(recent.last_message_at) > new Date(Date.now() - 86400_000))
  )
    return recent;
  const publicId = newPublicId();
  await repo.insert('conversations', {
    public_id: publicId,
    channel_id: channel.id,
    contact_id: contact.id,
    bot_id: channel.bot_id,
    status: 'open',
    meta: JSON.stringify({ mode: channel.type }),
  });
  return repo.table('conversations').where({ public_id: publicId }).first();
}

/** STOP / START / HELP (SMS and WhatsApp). Returns true when handled (no AI reply). */
const SOFT_STOP = new Set(['CANCEL', 'END', 'QUIT']);

/** A purchase step, or a bot message from the last 30 minutes that offered a Cancel button. */
async function stepOpen(conv) {
  const { getState } = await import('../commerce/utility-chat.js');
  if (await getState(conv)) return true;
  const rows = await db('messages')
    .where({ conversation_id: conv.id, direction: 'out', sender: 'bot' })
    .where('created_at', '>', new Date(Date.now() - 30 * 60_000))
    .orderBy('id', 'desc')
    .limit(3)
    .select('payload');
  return rows.some((r) =>
    buttonsOf(json(r.payload)).some((b) => /cancel/i.test(`${b.id} ${b.title}`)),
  );
}

async function keywords(channel, conv, contact, address, text) {
  if (!PHONE_CHANNELS.includes(channel.type) || !text) return false;
  const word = text
    .trim()
    .toUpperCase()
    .replace(/[^A-Z]/g, '');
  const cfg = (await getSetting('messaging')).keywords;
  const ws = await db('workspaces').where({ id: channel.workspace_id }).first('name');
  const fill = (t) => t.replaceAll('{{business}}', ws.name);
  const consent = (status) =>
    db('consents').insert({
      workspace_id: channel.workspace_id,
      contact_id: contact.id,
      channel: channel.type,
      purpose: 'marketing',
      status,
      source: `${word} reply`,
      wording: text.slice(0, 200),
    });
  // "Cancel" / "end" / "quit" while a purchase or booking is open cancels that, not the
  // customer's subscription (D-168): our own steps say "type cancel". STOP always opts out.
  if (cfg.stop.includes(word) && SOFT_STOP.has(word) && (await stepOpen(conv))) return false;
  if (cfg.stop.includes(word)) {
    await db('contact_channels')
      .where({ workspace_id: channel.workspace_id, type: channel.type, address })
      .update({ opted_out_at: new Date() });
    await consent('revoked');
    emit('consent.revoked', {
      workspaceId: channel.workspace_id,
      contactId: contact.id,
      channel: channel.type,
      purpose: 'marketing',
    });
    await addMessage(conv, {
      direction: 'out',
      sender: 'system',
      body: fill(cfg.stopReply),
      payload: { optOutConfirmation: true },
    });
    return true;
  }
  if (cfg.start.includes(word) && word !== 'YES') {
    await db('contact_channels')
      .where({ workspace_id: channel.workspace_id, type: channel.type, address })
      .update({ opted_out_at: null });
    await consent('granted');
    await addMessage(conv, { direction: 'out', sender: 'system', body: fill(cfg.startReply) });
    return true;
  }
  if (cfg.help.includes(word)) {
    await addMessage(conv, { direction: 'out', sender: 'system', body: fill(cfg.helpReply) });
    return true;
  }
  return false;
}

async function saveMedia(channel, driver, ev) {
  try {
    const file = await driver.fetchMedia(ev.media.ref);
    const mime = (ev.media.mime ?? file.mime ?? '').split(';')[0];
    const stored = await storeUpload({
      buffer: file.buffer,
      filename: ev.media.filename ?? `${ev.type}.${mime.split('/')[1] ?? 'bin'}`,
      allowed: MEDIA_TYPES,
      maxBytes: 16 * 1024 * 1024,
      workspaceId: channel.workspace_id,
      purpose: 'chat:inbound',
      forceMime: MEDIA_TYPES.includes(mime) ? mime : undefined,
    });
    const row = await db('files').where({ public_id: stored.id }).first('id');
    return { fileId: row.id, buffer: file.buffer, mime };
  } catch (err) {
    logger.warn({ err: err.message, channel: channel.public_id }, 'inbound media download failed');
    return null;
  }
}

async function transcribe(workspace, botId, media) {
  const stt = await resolveTranscription(workspace);
  if (!stt) return null;
  const mime = media.mime === 'audio/ogg' ? 'audio/ogg' : media.mime;
  const { text } = await stt.driver.transcribe(media.buffer, {
    model: stt.model,
    mime,
    filename: `voice.${mime.split('/')[1] ?? 'ogg'}`,
  });
  const ai = await getSetting('ai');
  const seconds = Math.max(1, Math.round(media.buffer.length / 4000));
  await recordUsage({
    workspaceId: workspace.id,
    botId,
    kind: 'stt',
    provider: stt.keySource === 'mock' ? 'mock' : 'openai',
    model: stt.model,
    units: seconds,
    costMicros:
      stt.keySource === 'mock' ? 0 : Math.round(((ai.sttUsdPerMinute ?? 0) * 1e6 * seconds) / 60),
    keySource: stt.keySource,
  });
  return text?.trim() || null;
}

export async function processEvent(eventRow) {
  const ev = json(eventRow.payload);
  const channel = await db('channels').where({ id: eventRow.channel_id }).first();
  if (!channel || channel.status === 'disconnected') return;

  if (ev.kind === 'status') {
    const m = await db('messages')
      .where({ workspace_id: channel.workspace_id, external_id: ev.externalId })
      .first();
    // Not a conversation message: maybe one of the SMS agent's texts (D-214).
    if (!m) {
      await (await import('./sms-agent.js')).recordReceipt(channel, ev);
      return;
    }
    await updateStatus(m, ev.status, ev.error);
    // A product card the provider dropped (often its photo): send it again more simply (D-137).
    if (m && ev.status === 'failed') await retryFailedCard(m);
    return;
  }

  const workspace = await db('workspaces').where({ id: channel.workspace_id }).first();
  const { contact, address } = await resolveContact(channel, ev, workspace.country);
  const conv = await resolveConversation(channel, contact);
  if (channel.type === 'whatsapp')
    await db('conversations')
      .where({ id: conv.id })
      .update({ window_expires_at: new Date(Date.now() + WINDOW_HOURS * 3600_000) });
  await db('channels').where({ id: channel.id }).update({ last_seen_at: new Date() });

  const driver = await channelDriver(channel);
  let text = ev.text ?? null;
  const fileIds = [];
  const payload = { channel: channel.type };
  // Our button id, even when the provider only told us the button's title (D-168).
  const buttonId = await resolveTap(conv, { ...ev, text });
  if (buttonId) payload.buttonId = buttonId;
  if (ev.media?.ref) {
    const media = await saveMedia(channel, driver, ev);
    if (media) {
      fileIds.push(media.fileId);
      if (ev.type === 'audio') {
        const transcript = await transcribe(workspace, channel.bot_id, media).catch((err) => {
          logger.warn({ err: err.message }, 'voice note transcription failed');
          return null;
        });
        if (transcript) {
          text = transcript;
          payload.transcribed = true;
        }
      }
    } else payload.mediaUnavailable = true;
  }
  if (ev.type === 'unsupported' && !text) text = null;
  const inbound = await addMessage(conv, {
    direction: 'in',
    sender: 'contact',
    type:
      ev.type === 'audio'
        ? 'audio'
        : ev.type === 'image'
          ? 'image'
          : fileIds.length
            ? 'file'
            : 'text',
    body: text ?? (ev.type === 'unsupported' ? '(Unsupported message type)' : null),
    payload,
    fileIds,
  });
  await db('messages')
    .where({ id: inbound.row.id })
    .update({ external_id: String(ev.externalId).slice(0, 191) });
  if (driver.markRead && channel.type === 'whatsapp') await driver.markRead(ev.externalId);
  if (ev.callbackId && driver.answerCallback) await driver.answerCallback(ev.callbackId);

  // A chat from a click-to-WhatsApp ad (D-216): credit the ad, and tell the AI what it offered.
  let adText = '';
  if (ev.referral) {
    const ads = await import('../ads/service.js');
    await ads
      .recordAdChat(channel, contact, conv, ev.referral)
      .catch((err) => logger.warn({ err: err.message }, 'ads: could not record the chat'));
    adText = ads.adNote(ev.referral);
  }
  if (await keywords(channel, conv, contact, address, text)) return;
  // A WhatsApp Flow form came back (D-143).
  if (ev.formReply) {
    const { handleFlowReply } = await import('../forms/service.js');
    if (await handleFlowReply(conv, ev.formReply, { inboundMessageId: inbound.row.id })) return;
  }
  // "How did we do? Reply 1 to 5" answered (D-140): record it, no AI reply.
  if (text && (await ratingReply(conv, text))) return;
  const optedOut = await db('contact_channels')
    .where({ workspace_id: channel.workspace_id, type: channel.type, address })
    .whereNotNull('opted_out_at')
    .first('id');
  if (optedOut) return;
  const bot = channel.bot_id
    ? await db('bots').where({ id: channel.bot_id }).whereNull('deleted_at').first()
    : null;
  if (!bot) return;
  // A cart sent from the WhatsApp catalogue (D-143): fill our cart, then straight to checkout.
  if (ev.order) {
    const { orderFromWhatsApp } = await import('../commerce/wa-catalog.js');
    const { added } = await orderFromWhatsApp(conv, ev.order);
    if (added)
      return visitorMessage({
        bot,
        workspace,
        conv,
        text: 'Checkout',
        channel: channel.type,
        inbound,
        fileIds,
        buttonId: 'shop:checkout',
      });
  }
  await visitorMessage({
    bot,
    workspace,
    conv,
    text: (text ?? '') + adText,
    channel: channel.type,
    inbound,
    fileIds,
    buttonId,
    // A voice note may be answered with one (D-220).
    voice: ev.type === 'audio' && payload.transcribed ? { seconds: null, transcribed: true } : null,
  });
}

registerJob('messaging.inbound', async ({ eventId }) => {
  const row = await db('inbound_events').where({ id: eventId }).first();
  if (!row || row.processed_at) return;
  try {
    await processEvent(row);
    await db('inbound_events')
      .where({ id: row.id })
      .update({ processed_at: new Date(), error: null });
  } catch (err) {
    await db('inbound_events')
      .where({ id: row.id })
      .update({ error: String(err.message).slice(0, 500) });
    throw err;
  }
});
