/**
 * Chat ratings (CSAT, D-140).
 *
 * - Website chat: the widget shows "How was this chat?" inside the thread once the chat has ended
 *   (closed by the team or auto-close, or the visitor has gone quiet after a few messages): `askRating`.
 * - WhatsApp / Messenger / Instagram / Telegram (and SMS when the business turns it on): when a chat
 *   closes we send one text "How did we do? Reply 1 to 5" (job `csat.ask`); a reply of 1–5 is the rating
 *   (`ratingReply`, called by the inbound pipeline before the AI answers).
 * - Ratings of 1 or 2 alert the owners/admins and the assigned teammate (notification `low_rating`).
 */
import { db } from '../../db/knex.js';
import { emit, on } from '../../lib/events.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { logger } from '../../lib/logger.js';
import { notify, notifyWorkspace } from '../notifications/service.js';
import { inboxRules } from '../inbox/assign.js';

/** The widget asks once the visitor has said this much and gone quiet for this long. */
export const QUIET_MS = 3 * 60_000;
const MIN_VISITOR_MESSAGES = 2;
/** A 1–5 reply counts as a rating for this long after we asked. */
export const REPLY_WINDOW_MS = 24 * 3600_000;
/** Channels that get the "Reply 1 to 5" text when a chat closes. */
const CHAT_CHANNELS = ['whatsapp', 'messenger', 'instagram', 'telegram', 'line', 'viber'];

const ASK_TEXT =
  'Thanks for chatting with {{business}}! How did we do? Reply with a number from 1 (poor) to 5 (excellent).';
const THANKS_HIGH = 'Thank you! We’re glad we could help.';
const THANKS_LOW =
  'Thank you for telling us. We’re sorry it wasn’t better, and someone will look into it.';

export async function rate(conv, rating, comment) {
  await db('conversations')
    .where({ id: conv.id })
    .update({ rating, rating_comment: comment || null, rating_at: new Date() });
  await emit('conversation.rated', {
    workspaceId: conv.workspace_id,
    conversationId: conv.id,
    rating,
    comment: comment || null,
  });
}

/** Should the website widget show its rating card now? `w` is the bot's widget config. */
export async function askRating(conv, w, now = new Date()) {
  if (!w.rating || !w.ratingAuto || conv.rating != null) return false;
  const ended = conv.status === 'closed';
  if (!ended) {
    if (!conv.last_message_at || now - new Date(conv.last_message_at) < QUIET_MS) return false;
  }
  const visitor = await db('messages')
    .where({ conversation_id: conv.id, sender: 'contact' })
    .count({ n: '*' })
    .first();
  const said = Number(visitor?.n ?? 0);
  if (ended) return said > 0;
  if (said < MIN_VISITOR_MESSAGES) return false;
  // Quiet means we answered last: don't interrupt a visitor who is waiting for a reply.
  const last = await db('messages')
    .where({ conversation_id: conv.id })
    .whereNotIn('type', ['note', 'event'])
    .orderBy('id', 'desc')
    .first('sender');
  return Boolean(last && last.sender !== 'contact');
}

/** "4", "4/5", "4 stars", "⭐⭐⭐⭐" → 4. Anything else → null. */
export function parseRating(text) {
  const t = String(text ?? '').trim();
  const stars = t.match(/^(⭐|★){1,5}$/u);
  if (stars) return [...t].filter((c) => c === '⭐' || c === '★').length;
  const m = t.match(/^([1-5])\s*(?:\/\s*5|stars?|out of 5)?\s*[.!]?$/i);
  return m ? Number(m[1]) : null;
}

/**
 * Inbound pipeline hook: a 1–5 reply to our question is a rating. Records it, thanks the customer,
 * closes the chat again (the reply reopened it) and returns true so the AI doesn't answer "5".
 */
export async function ratingReply(conv, text, now = new Date()) {
  const fresh = await db('conversations').where({ id: conv.id }).first();
  if (!fresh?.rating_asked_at || fresh.rating != null) return false;
  if (now - new Date(fresh.rating_asked_at) > REPLY_WINDOW_MS) return false;
  const rating = parseRating(text);
  if (!rating) return false;
  await rate(fresh, rating);
  const { addMessage } = await import('./service.js');
  await addMessage(fresh, {
    direction: 'out',
    sender: 'system',
    body: rating >= 4 ? THANKS_HIGH : THANKS_LOW,
    payload: { csat: 'thanks' },
  });
  await db('conversations')
    .where({ id: conv.id })
    .update({ status: 'closed', closed_at: now, unread: 0 });
  return true;
}

/** Send "How did we do?" on a messaging channel after a chat closes (job `csat.ask`). */
export async function askOnChannel(conversationId, now = new Date()) {
  const conv = await db('conversations').where({ id: conversationId }).first();
  if (!conv || conv.status !== 'closed' || conv.rating != null || conv.rating_asked_at) return null;
  const channel = await db('channels').where({ id: conv.channel_id }).first();
  if (!channel || channel.status === 'disconnected') return null;
  const rules = await inboxRules(conv.workspace_id);
  const wanted =
    (CHAT_CHANNELS.includes(channel.type) && rules.csatChannels) ||
    (channel.type === 'sms' && rules.csatSms);
  if (!wanted) return null;
  // Only chats where the customer actually wrote recently: inside the 24-hour reply window the
  // message is free on WhatsApp and allowed on Messenger/Instagram.
  if (!conv.last_inbound_at || now - new Date(conv.last_inbound_at) > 23 * 3600_000) return null;
  if (
    channel.type === 'whatsapp' &&
    (!conv.window_expires_at || new Date(conv.window_expires_at) < now)
  )
    return null;
  const link = await db('contact_channels')
    .where({ workspace_id: conv.workspace_id, contact_id: conv.contact_id, type: channel.type })
    .first('opted_out_at');
  if (link?.opted_out_at) return null;
  const ws = await db('workspaces').where({ id: conv.workspace_id }).first();
  if (channel.type === 'sms') {
    const { canContact } = await import('../receptionist/compliance.js');
    const contact = await db('contacts').where({ id: conv.contact_id }).first('phone_e164');
    const ok = await canContact(ws, { phone: contact?.phone_e164, channel: 'sms', now });
    if (!ok.ok) return null;
  }
  // Claim it first so two closes can't both ask.
  const claimed = await db('conversations')
    .where({ id: conv.id })
    .whereNull('rating_asked_at')
    .update({ rating_asked_at: now });
  if (!claimed) return null;
  const { addMessage } = await import('./service.js');
  await addMessage(conv, {
    direction: 'out',
    sender: 'system',
    body: ASK_TEXT.replaceAll('{{business}}', ws.name),
    payload: { csat: 'ask' },
  });
  // Sending updates last_message_at but must not reopen the chat.
  await db('conversations').where({ id: conv.id }).update({ status: 'closed' });
  return true;
}

registerJob('csat.ask', async ({ conversationId }) => {
  await askOnChannel(conversationId);
});

on('conversation.closed', async ({ conversationId }) => {
  const conv = await db('conversations as c')
    .leftJoin('channels as ch', 'ch.id', 'c.channel_id')
    .where('c.id', conversationId)
    .first('ch.type', 'c.rating', 'c.rating_asked_at');
  if (!conv || conv.rating != null || conv.rating_asked_at || conv.type === 'web') return;
  if (![...CHAT_CHANNELS, 'sms'].includes(conv.type)) return;
  // A short pause so a quick "reopen" by the team doesn't ask the customer.
  await enqueue('csat.ask', { conversationId }, { delayMs: 60_000 });
});

/** Bad ratings reach the owners/admins and whoever handled the chat. */
on('conversation.rated', async ({ workspaceId, conversationId, rating, comment }) => {
  if (rating > 2) return;
  try {
    const [conv, ws] = await Promise.all([
      db('conversations').where({ id: conversationId }).first(),
      db('workspaces').where({ id: workspaceId }).first('public_id'),
    ]);
    if (!conv || !ws) return;
    const contact = await db('contacts')
      .where({ id: conv.contact_id })
      .first('name', 'phone_e164', 'email');
    const who = contact?.name || contact?.phone_e164 || contact?.email || 'A customer';
    const payload = {
      type: 'low_rating',
      title: `${who} rated a chat ${rating}/5`,
      body: comment
        ? `“${String(comment).slice(0, 200)}”`
        : 'Open the chat to see what went wrong.',
      link: `/app/w/${ws.public_id}/inbox/${conv.public_id}`,
    };
    await notifyWorkspace(workspaceId, ['owner', 'admin'], payload);
    if (conv.assigned_user_id) {
      const member = await db('workspace_members')
        .where({ workspace_id: workspaceId, user_id: conv.assigned_user_id })
        .first('role');
      if (member && !['owner', 'admin'].includes(member.role))
        await notify({ ...payload, userId: conv.assigned_user_id, workspaceId });
    }
  } catch (err) {
    logger.warn({ err: err.message }, 'low rating alert failed');
  }
});
