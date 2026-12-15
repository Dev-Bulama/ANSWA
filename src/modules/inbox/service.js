/**
 * Unified inbox: conversation lists, the conversation view, agent replies and
 * internal notes, assignment, snooze, close/reopen, bot pause and typing.
 * Channel-specific delivery goes through queueOutbound() in messaging/outbound.js (web chat is read by
 * the widget's poll; other channels plug in from Phase 5).
 */
import { db } from '../../db/knex.js';
import { AppError, notFound } from '../../lib/errors.js';
import { emit } from '../../lib/events.js';
import { emitToWorkspace } from '../../realtime/io.js';
import { signedUrl } from '../../adapters/storage/index.js';
import { notify } from '../notifications/service.js';
import { addMessage, publicMessage } from '../widget/service.js';
import { assertCanSend } from '../messaging/outbound.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
export const STATUSES = ['open', 'pending', 'snoozed', 'closed'];

/** Typing state lives in memory (it only matters for a few seconds). */
const typing = new Map();
export function setTyping(conversationId, who, name) {
  typing.set(`${conversationId}:${who}`, { until: Date.now() + 6000, name });
}
export function isTyping(conversationId, who) {
  const t = typing.get(`${conversationId}:${who}`);
  return t && t.until > Date.now() ? t : null;
}

export async function getConversation(repo, publicId) {
  const c = await repo
    .table('conversations')
    .where({ public_id: publicId })
    .whereNull('deleted_at')
    .first();
  if (!c) throw notFound('Conversation');
  return c;
}

function preview(m) {
  if (!m) return '';
  if (m.type === 'note')
    return `Note: ${(m.body ?? '').replace(/@\[([^\]]+)\]\([0-9A-Z]{26}\)/g, '@$1')}`;
  return (m.body ?? (m.type === 'file' ? '📎 Attachment' : ''))
    .replace(/\s*\[\d{1,2}\]/g, '')
    .slice(0, 140);
}

async function tagsFor(repo, convIds) {
  if (!convIds.length) return new Map();
  const rows = await repo
    .table('conversation_tags')
    .join('tags', 'tags.id', 'conversation_tags.tag_id')
    .whereIn('conversation_tags.conversation_id', convIds)
    .select(
      'conversation_tags.conversation_id as cid',
      'tags.public_id as id',
      'tags.name',
      'tags.color',
    );
  const map = new Map();
  for (const r of rows)
    map.set(r.cid, [...(map.get(r.cid) ?? []), { id: r.id, name: r.name, color: r.color }]);
  return map;
}

export function publicConversation(c, extra = {}) {
  return {
    id: c.public_id,
    status: c.status,
    channel: c.channel_type ?? null,
    subject: c.subject,
    priority: c.priority,
    unread: c.unread,
    botPaused: Boolean(c.bot_paused),
    handoffReason: c.handoff_reason,
    rating: c.rating,
    ratingComment: c.rating_comment ?? null,
    popupId: c.popup_id ?? null,
    snoozedUntil: c.snoozed_until,
    lastMessageAt: c.last_message_at,
    createdAt: c.created_at,
    closedAt: c.closed_at,
    assignee: c.assignee_id ? { id: c.assignee_id, name: c.assignee_name } : null,
    contact: c.contact_public_id
      ? {
          id: c.contact_public_id,
          name: c.contact_name,
          email: c.contact_email,
          phone: c.contact_phone,
          lifecycle: c.contact_lifecycle,
          leadScore: c.contact_score,
        }
      : null,
    ...extra,
  };
}

function baseQuery(repo) {
  return repo
    .table('conversations')
    .whereNull('conversations.deleted_at')
    .join('channels as ch', 'ch.id', 'conversations.channel_id')
    .join('contacts as ct', 'ct.id', 'conversations.contact_id')
    .leftJoin('users as u', 'u.id', 'conversations.assigned_user_id')
    .select(
      'conversations.*',
      'ch.type as channel_type',
      'ct.public_id as contact_public_id',
      'ct.name as contact_name',
      'ct.email as contact_email',
      'ct.phone_e164 as contact_phone',
      'ct.lifecycle as contact_lifecycle',
      'ct.lead_score as contact_score',
      'u.public_id as assignee_id',
      'u.name as assignee_name',
    );
}

/** Folder counts shown in the inbox sidebar. */
export async function counts(repo, userId) {
  const open = () =>
    repo.table('conversations').whereNull('deleted_at').whereIn('status', ['open', 'pending']);
  const n = async (q) => Number((await q.count({ n: '*' }).first()).n);
  const [all, mine, unassigned, handoff, snoozed, unread] = await Promise.all([
    n(open()),
    n(open().where('assigned_user_id', userId)),
    n(open().whereNull('assigned_user_id')),
    n(open().whereNotNull('handoff_reason')),
    n(repo.table('conversations').whereNull('deleted_at').where('status', 'snoozed')),
    n(open().where('unread', '>', 0)),
  ]);
  return { all, mine, unassigned, handoff, snoozed, unread };
}

/**
 * @param {{folder?: string, status?: string, channel?: string, tag?: string, assignee?: string,
 *   unread?: boolean, q?: string, contactId?: number, before?: string, limit?: number}} f
 */
export async function listConversations(repo, userId, f) {
  const limit = Math.min(f.limit ?? 30, 100);
  let q = baseQuery(repo);
  const folder = f.folder ?? 'all';
  if (folder === 'closed') q = q.where('conversations.status', 'closed');
  else if (folder === 'snoozed') q = q.where('conversations.status', 'snoozed');
  else q = q.whereIn('conversations.status', f.status ? [f.status] : ['open', 'pending']);
  if (folder === 'mine') q = q.where('conversations.assigned_user_id', userId);
  if (folder === 'unassigned') q = q.whereNull('conversations.assigned_user_id');
  if (folder === 'handoff') q = q.whereNotNull('conversations.handoff_reason');
  if (f.channel) q = q.where('ch.type', f.channel);
  if (f.unread) q = q.where('conversations.unread', '>', 0);
  if (f.assignee) q = q.where('u.public_id', f.assignee);
  if (f.contactId) q = q.where('conversations.contact_id', f.contactId);
  if (f.tag)
    q = q.whereExists(
      db('conversation_tags as x')
        .join('tags as t', 't.id', 'x.tag_id')
        .whereRaw('x.conversation_id = conversations.id')
        .where('t.public_id', f.tag),
    );
  if (f.q) {
    const term = f.q.trim();
    const like = `%${term.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    q = q.where((w) =>
      w
        .where('ct.name', 'like', like)
        .orWhere('ct.email', 'like', like)
        .orWhere('ct.phone_e164', 'like', like)
        .orWhereExists(
          db('messages as m')
            .whereRaw('m.conversation_id = conversations.id')
            .where('m.body', 'like', like),
        ),
    );
  }
  if (f.before) {
    const [ts, id] = f.before.split('_');
    q = q.where((w) =>
      w
        .where('conversations.last_message_at', '<', new Date(Number(ts)))
        .orWhere((w2) =>
          w2
            .where('conversations.last_message_at', new Date(Number(ts)))
            .where('conversations.id', '<', Number(id)),
        ),
    );
  }
  const rows = await q
    .orderBy('conversations.last_message_at', 'desc')
    .orderBy('conversations.id', 'desc')
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const ids = page.map((r) => r.id);
  const [tags, lasts] = await Promise.all([
    tagsFor(repo, ids),
    ids.length
      ? db('messages')
          .whereIn(
            'id',
            db('messages').whereIn('conversation_id', ids).max('id').groupBy('conversation_id'),
          )
          .select('conversation_id', 'body', 'type', 'sender')
      : [],
  ]);
  const last = rows.length > limit ? page[page.length - 1] : null;
  return {
    conversations: page.map((r) => {
      const m = lasts.find((x) => x.conversation_id === r.id);
      return publicConversation(r, {
        tags: tags.get(r.id) ?? [],
        preview: preview(m),
        lastFrom: m ? (m.sender === 'contact' ? 'visitor' : m.sender) : null,
        typing: Boolean(isTyping(r.public_id, 'visitor')),
      });
    }),
    next: last ? `${new Date(last.last_message_at).getTime()}_${last.id}` : null,
  };
}

/** Messages of one conversation including internal notes and events. */
export async function conversationMessages(repo, conv, { limit = 200 } = {}) {
  const rows = await repo
    .table('messages')
    .where({ conversation_id: conv.id })
    .leftJoin('users as u', 'u.id', 'messages.sender_user_id')
    .select('messages.*', 'u.name as user_name', 'u.public_id as user_public_id')
    .orderBy('messages.id', 'desc')
    .limit(limit);
  rows.reverse();
  const files = rows.length
    ? await db('message_attachments as a')
        .join('files as f', 'f.id', 'a.file_id')
        .whereIn(
          'a.message_id',
          rows.map((r) => r.id),
        )
        .select('a.message_id', 'f.public_id', 'f.filename', 'f.mime', 'f.size', 'f.storage_key')
    : [];
  return rows.map((m) => ({
    ...publicMessage(
      m,
      files.filter((f) => f.message_id === m.id),
    ),
    author: m.user_public_id ? { id: m.user_public_id, name: m.user_name } : null,
    confidence: m.ai_confidence,
    status: m.status,
    error: m.error,
    mentions: json(m.mentions) ?? [],
    meta: (({
      template,
      transcribed,
      mediaUnavailable,
      buttons,
      cards,
      optOutConfirmation,
      email,
      subject,
    }) => ({
      // Product cards the customer saw (D-133): widget cards or messaging-channel cards.
      cards: (cards ?? []).slice(0, 6).map((c) => {
        const [name, price] = String(c.text ?? '')
          .replace(/\*/g, '')
          .split('\n');
        return { id: c.id, name: c.name ?? name, price: c.price ?? price ?? '', image: c.image };
      }),
      email: email ? { subject: subject ?? '' } : null,
      template: template ? template.name : null,
      transcribed: Boolean(transcribed),
      mediaUnavailable: Boolean(mediaUnavailable),
      buttons: buttons ?? [],
      optOut: Boolean(optOutConfirmation),
    }))(json(m.payload) ?? {}),
  }));
}

export async function conversationDetail(repo, conv) {
  const row = await baseQuery(repo).where('conversations.id', conv.id).first();
  const [messages, tags, others] = await Promise.all([
    conversationMessages(repo, conv),
    tagsFor(repo, [conv.id]),
    baseQuery(repo)
      .where('conversations.contact_id', conv.contact_id)
      .whereNot('conversations.id', conv.id)
      .orderBy('conversations.last_message_at', 'desc')
      .limit(20),
  ]);
  const visitorTyping = isTyping(conv.public_id, 'visitor');
  const channel = await repo.table('channels').where({ id: conv.channel_id }).first();
  const link =
    channel && channel.type !== 'web'
      ? await repo
          .table('contact_channels')
          .where({ contact_id: conv.contact_id, type: channel.type })
          .orderBy('id', 'desc')
          .first('opted_out_at', 'address')
      : null;
  return {
    channel: channel
      ? {
          id: channel.public_id,
          type: channel.type,
          provider: channel.provider,
          name: channel.name,
          status: channel.status,
          isDemo: channel.provider === 'demo',
          address: link?.address ?? null,
          optedOut: Boolean(link?.opted_out_at),
          // WhatsApp only: free-form replies need an open 24-hour window.
          windowExpiresAt: channel.type === 'whatsapp' ? (conv.window_expires_at ?? null) : null,
        }
      : null,
    conversation: publicConversation(row, {
      tags: tags.get(conv.id) ?? [],
      meta: json(row.meta) ?? {},
      contactLastReadAt: row.contact_last_read_at,
      visitorTyping: Boolean(visitorTyping),
    }),
    messages,
    otherConversations: others.map((o) => publicConversation(o)),
  };
}

const MENTION = /@\[([^\]]{1,80})\]\(([0-9A-HJKMNP-TV-Z]{26})\)/g;

export async function agentMessage(
  ctx,
  conv,
  { body, note = false, cannedId = null, fileIds = [] },
) {
  const text = String(body ?? '').trim();
  if (!text && !fileIds.length) throw new AppError('EMPTY_MESSAGE', 'Type a message first', 422);
  const user = ctx.user;
  // Opted-out customers and closed WhatsApp windows can't receive free-form replies.
  if (!note) await assertCanSend(conv);
  let mentions = [];
  if (note) {
    const ids = [...new Set([...text.matchAll(MENTION)].map((m) => m[2]))];
    if (ids.length) {
      mentions = await db('users as u')
        .join('workspace_members as wm', 'wm.user_id', 'u.id')
        .where('wm.workspace_id', ctx.workspace.id)
        .whereIn('u.public_id', ids)
        .select('u.id', 'u.public_id', 'u.name');
    }
  }
  const { row, message } = await addMessage(conv, {
    direction: 'out',
    sender: 'agent',
    type: note ? 'note' : fileIds.length && !text ? 'file' : 'text',
    body: text || null,
    payload: { agentName: user.name.split(' ')[0] },
    senderUserId: user.id,
    fileIds,
  });
  if (note) {
    // Notes are never shown to the customer (the widget skips type=note).
    await db('messages')
      .where({ id: row.id })
      .update({
        mentions: mentions.length
          ? JSON.stringify(mentions.map((m) => ({ id: m.public_id, name: m.name })))
          : null,
      });
    for (const m of mentions.filter((x) => x.id !== user.id)) {
      await notify({
        userId: m.id,
        workspaceId: ctx.workspace.id,
        type: 'mention',
        title: `${user.name} mentioned you`,
        body: text.replace(MENTION, '@$1').slice(0, 200),
        link: `/app/w/${ctx.workspace.public_id}/inbox/${conv.public_id}`,
      });
    }
  } else {
    const patch = { bot_paused: true, unread: 0, agent_last_read_at: new Date() };
    if (!conv.first_response_at) patch.first_response_at = new Date();
    if (!conv.assigned_user_id) patch.assigned_user_id = user.id;
    if (conv.status === 'pending' || conv.status === 'snoozed') patch.status = 'open';
    await ctx.repo.table('conversations').where({ id: conv.id }).update(patch);
    await db('contacts').where({ id: conv.contact_id }).update({ last_contacted_at: new Date() });
    if (cannedId)
      await ctx.repo.table('canned_responses').where({ public_id: cannedId }).increment('uses', 1);
    typing.delete(`${conv.public_id}:agent`);
  }
  const full = (await conversationMessages(ctx.repo, conv, { limit: 1 }))[0];
  emitToWorkspace(conv.workspace_id, 'conversation.updated', { conversationId: conv.public_id });
  return full ?? message;
}

/** A short system event in the thread ("Bisi assigned this to Musa"). */
async function event(conv, text) {
  await addMessage(conv, { direction: 'out', sender: 'system', type: 'event', body: text });
}

async function memberByPublicId(ctx, publicId) {
  const m = await db('users as u')
    .join('workspace_members as wm', 'wm.user_id', 'u.id')
    .where({ 'wm.workspace_id': ctx.workspace.id, 'u.public_id': publicId })
    .first('u.id', 'u.name', 'u.public_id', 'wm.role');
  if (!m || m.role === 'viewer')
    throw new AppError('VALIDATION_FAILED', 'Choose a teammate who can reply', 422, {
      details: { fields: { assigneeId: 'Not a teammate who can reply' } },
    });
  return m;
}

/**
 * Change status, assignee, snooze, bot pause, priority or tags. Each change is
 * recorded in the thread and pushed to everyone watching the inbox.
 */
export async function updateConversation(ctx, conv, patch) {
  const row = {};
  const who = ctx.user.name.split(' ')[0];
  const events = [];
  if (patch.assigneeId !== undefined) {
    if (patch.assigneeId === null) {
      row.assigned_user_id = null;
      events.push(`${who} unassigned this conversation`);
    } else {
      const m = await memberByPublicId(ctx, patch.assigneeId);
      row.assigned_user_id = m.id;
      events.push(
        m.id === ctx.user.id
          ? `${who} took this conversation`
          : `${who} assigned this to ${m.name.split(' ')[0]}`,
      );
      if (m.id !== ctx.user.id) {
        await notify({
          userId: m.id,
          workspaceId: ctx.workspace.id,
          type: 'assigned',
          title: `${ctx.user.name} assigned you a conversation`,
          link: `/app/w/${ctx.workspace.public_id}/inbox/${conv.public_id}`,
        });
      }
    }
  }
  if (patch.snoozedUntil !== undefined) {
    const until = new Date(patch.snoozedUntil);
    if (until <= new Date())
      throw new AppError('VALIDATION_FAILED', 'Pick a time in the future', 422, {
        details: { fields: { snoozedUntil: 'Pick a time in the future' } },
      });
    row.status = 'snoozed';
    row.snoozed_until = until;
    events.push(
      `${who} snoozed this until ${until.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    );
  }
  if (patch.status && patch.status !== conv.status && patch.status !== 'snoozed') {
    row.status = patch.status;
    if (patch.status === 'closed') {
      row.closed_at = new Date();
      row.unread = 0;
      events.push(`${who} closed this conversation`);
    } else {
      row.closed_at = null;
      row.snoozed_until = null;
      events.push(
        conv.status === 'closed'
          ? `${who} reopened this conversation`
          : `${who} marked this ${patch.status}`,
      );
    }
  }
  if (patch.botPaused !== undefined && Boolean(patch.botPaused) !== Boolean(conv.bot_paused)) {
    row.bot_paused = patch.botPaused;
    events.push(
      patch.botPaused
        ? `${who} paused the AI assistant`
        : `${who} handed the conversation back to the AI assistant`,
    );
    if (!patch.botPaused) row.handoff_reason = null;
  }
  if (patch.priority) row.priority = patch.priority;
  if (Object.keys(row).length)
    await ctx.repo.table('conversations').where({ id: conv.id }).update(row);
  if (row.status === 'closed' || patch.botPaused === false) {
    await ctx.repo
      .table('handoffs')
      .where({ conversation_id: conv.id })
      .whereNull('resolved_at')
      .update({ resolved_at: new Date(), resolved_by: ctx.user.id });
    if (row.status === 'closed')
      await ctx.repo.table('conversations').where({ id: conv.id }).update({ handoff_reason: null });
  }
  if (patch.tagIds) {
    const tags = patch.tagIds.length
      ? await ctx.repo.table('tags').whereIn('public_id', patch.tagIds).select('id')
      : [];
    if (tags.length !== patch.tagIds.length)
      throw new AppError('VALIDATION_FAILED', 'Unknown tag', 422, {
        details: { fields: { tagIds: 'Unknown tag' } },
      });
    await ctx.repo.table('conversation_tags').where({ conversation_id: conv.id }).delete();
    if (tags.length)
      await ctx.repo.insert(
        'conversation_tags',
        tags.map((t) => ({ conversation_id: conv.id, tag_id: t.id })),
      );
  }
  for (const e of events) await event(conv, e);
  const fresh = await ctx.repo.table('conversations').where({ id: conv.id }).first();
  if (row.status === 'closed')
    emit('conversation.closed', {
      workspaceId: ctx.workspace.id,
      conversationId: conv.id,
      userId: ctx.user.id,
    });
  if (row.assigned_user_id)
    emit('conversation.assigned', {
      workspaceId: ctx.workspace.id,
      conversationId: conv.id,
      userId: row.assigned_user_id,
    });
  emitToWorkspace(conv.workspace_id, 'conversation.updated', { conversationId: conv.public_id });
  return fresh;
}

export async function markRead(repo, conv) {
  await repo
    .table('conversations')
    .where({ id: conv.id })
    .update({ unread: 0, agent_last_read_at: new Date() });
  emitToWorkspace(conv.workspace_id, 'conversation.updated', { conversationId: conv.public_id });
}

/** Snoozed conversations wake up (scheduled every minute). */
export async function wakeSnoozed() {
  const due = await db('conversations')
    .where('status', 'snoozed')
    .where('snoozed_until', '<=', new Date())
    .limit(200);
  for (const c of due) {
    await db('conversations').where({ id: c.id }).update({ status: 'open', snoozed_until: null });
    await event(c, 'Snooze ended: back in the inbox');
    if (c.assigned_user_id) {
      const ws = await db('workspaces').where({ id: c.workspace_id }).first('public_id');
      await notify({
        userId: c.assigned_user_id,
        workspaceId: c.workspace_id,
        type: 'snooze_ended',
        title: 'A snoozed conversation is back',
        link: `/app/w/${ws.public_id}/inbox/${c.public_id}`,
      });
    }
    emitToWorkspace(c.workspace_id, 'conversation.updated', { conversationId: c.public_id });
  }
  return due.length;
}

export { signedUrl };
