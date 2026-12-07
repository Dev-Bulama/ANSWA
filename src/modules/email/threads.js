/**
 * Email threads and messages: storage helpers shared by receiving, sending and the webmail API.
 * Threads on shared addresses are mirrored into the unified inbox as conversations on the domain's
 * "Email" channel; threads on personal addresses stay private to their owner (D-092).
 */
import { db } from '../../db/knex.js';
import { scoped } from '../../lib/tenantRepo.js';
import { newPublicId } from '../../lib/ids.js';
import { AppError } from '../../lib/errors.js';
import { resolveStorage, signedUrl } from '../../adapters/storage/index.js';
import { effectiveLimits } from '../billing/limits.js';
import { getSetting } from '../platform/settings.service.js';
import { emitToWorkspace } from '../../realtime/io.js';
import { stripQuoted } from './sanitize.js';

export const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
export const normSubject = (s) =>
  String(s ?? '')
    .replace(/^\s*((re|fw|fwd|aw|tr)\s*(\[\d+\])?\s*:\s*)+/i, '')
    .trim()
    .toLowerCase();

export const addressOf = (a, d) => `${a.local_part}@${d.domain}`;

/** The address a thread delivers to (aliases resolve to their target). */
export async function resolveAddress(addr) {
  if (addr?.kind === 'alias' && addr.alias_of_id) {
    const target = await db('email_addresses')
      .where({ id: addr.alias_of_id })
      .whereNull('deleted_at')
      .first();
    if (target) return target;
  }
  return addr;
}

/** Find (or create) the CRM contact for an email address. */
export async function contactForEmail(workspaceId, { address, name }) {
  const repo = scoped(db, Number(workspaceId));
  const email = String(address).toLowerCase();
  const link = await repo
    .table('contact_channels')
    .where({ type: 'email', address: email })
    .first();
  let contact = link
    ? await repo.table('contacts').where({ id: link.contact_id }).whereNull('deleted_at').first()
    : null;
  if (!contact)
    contact = await repo.table('contacts').where({ email }).whereNull('deleted_at').first();
  if (!contact) {
    const public_id = newPublicId();
    const [id] = await repo.insert('contacts', {
      public_id,
      name: name || null,
      email,
      lifecycle: 'lead',
      source: 'email',
      last_seen_at: new Date(),
    });
    contact = await repo.table('contacts').where({ id }).first();
  } else {
    await repo
      .table('contacts')
      .where({ id: contact.id })
      .update({ last_seen_at: new Date(), ...(!contact.name && name ? { name } : {}) });
  }
  if (!link)
    await db.raw(
      'INSERT IGNORE INTO contact_channels (workspace_id, contact_id, type, address, display_name) VALUES (?,?,?,?,?)',
      [workspaceId, contact.id, 'email', email, name || null],
    );
  return contact;
}

/** Create the unified-inbox conversation for a shared thread (once). */
export async function ensureConversation(thread, d) {
  if (thread.conversation_id)
    return db('conversations').where({ id: thread.conversation_id }).first();
  if (!d.channel_id || !thread.contact_id) return null;
  const repo = scoped(db, Number(thread.workspace_id));
  const public_id = newPublicId();
  const [id] = await repo.insert('conversations', {
    public_id,
    channel_id: d.channel_id,
    contact_id: thread.contact_id,
    status: 'open',
    subject: thread.subject?.slice(0, 255) || null,
    bot_paused: true,
    meta: JSON.stringify({ emailThread: thread.public_id }),
  });
  await db('email_threads').where({ id: thread.id }).update({ conversation_id: id });
  thread.conversation_id = id;
  return repo.table('conversations').where({ id }).first();
}

/** Store an attachment in the storage adapter (plan email storage quota applies). */
export async function storeAttachment(ws, emailMessageId, a, { userId = null } = {}) {
  const cfg = await getSetting('businessEmail');
  const ext = String(a.filename).toLowerCase().split('.').pop();
  const base = {
    workspace_id: ws.id,
    email_message_id: emailMessageId,
    filename: String(a.filename).slice(0, 255),
    mime: String(a.contentType).slice(0, 127),
    size: a.size ?? a.content.length,
    content_id: a.contentId ?? null,
    inline: Boolean(a.inline),
  };
  if (
    cfg.attachments.blockedExtensions.includes(ext) ||
    /x-msdownload|x-msdos-program/i.test(a.contentType)
  )
    return db('email_attachments').insert({
      ...base,
      blocked: 'This file type can carry viruses, so it wasn’t kept.',
    });
  if (base.size > cfg.attachments.maxMb * 1_048_576)
    return db('email_attachments').insert({
      ...base,
      blocked: `Larger than ${cfg.attachments.maxMb} MB.`,
    });
  const { limits } = await effectiveLimits(ws);
  const used = await db('files')
    .where({ workspace_id: ws.id, purpose: 'email' })
    .sum({ n: 'size' })
    .first();
  if (
    limits.email_storage_mb != null &&
    Number(used?.n ?? 0) + base.size > limits.email_storage_mb * 1_048_576
  )
    return db('email_attachments').insert({
      ...base,
      blocked: 'Your email storage is full. Upgrade or delete old attachments.',
    });
  const storage = await resolveStorage();
  const public_id = newPublicId();
  const safe =
    String(a.filename)
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .slice(-80) || 'file';
  const key = `email/${ws.public_id ?? ws.id}/${public_id}/${safe}`;
  await storage.put(key, a.content, { contentType: base.mime });
  const [fileId] = await db('files').insert({
    public_id,
    workspace_id: ws.id,
    driver: storage.name,
    storage_key: key,
    filename: base.filename,
    mime: base.mime,
    size: base.size,
    purpose: 'email',
    created_by: userId,
  });
  return db('email_attachments').insert({ ...base, file_id: fileId });
}

/** Mirror one email message into the unified inbox conversation. */
export async function mirrorToInbox(thread, em, { sender, userId = null } = {}) {
  if (!thread.conversation_id) return null;
  const repo = scoped(db, Number(thread.workspace_id));
  const conv = await repo.table('conversations').where({ id: thread.conversation_id }).first();
  if (!conv) return null;
  const text = em.direction === 'in' ? stripQuoted(em.text) : em.text;
  const body = `${text || '(no text)'}`.slice(0, 60_000);
  const payload = { email: em.public_id, subject: em.subject, from: em.from_addr };
  const public_id = newPublicId();
  const [id] = await repo.insert('messages', {
    public_id,
    conversation_id: conv.id,
    direction: em.direction,
    sender,
    sender_user_id: userId,
    type: 'text',
    body,
    payload: JSON.stringify(payload),
    status: em.direction === 'in' ? 'delivered' : em.status === 'sent' ? 'sent' : 'queued',
  });
  await db('email_messages').where({ id: em.id }).update({ message_id: id });
  const inbound = em.direction === 'in';
  await repo
    .table('conversations')
    .where({ id: conv.id })
    .update({
      last_message_at: new Date(),
      ...(inbound
        ? {
            last_inbound_at: new Date(),
            unread: db.raw('unread + 1'),
            status: db.raw("IF(status = 'closed', 'open', status)"),
            closed_at: null,
          }
        : {}),
    });
  emitToWorkspace(conv.workspace_id, 'message.new', { conversationId: conv.public_id });
  return id;
}

/** Recount a thread after messages change. */
export async function touchThread(threadId) {
  const msgs = await db('email_messages')
    .where({ thread_id: threadId })
    .whereNotIn('status', ['draft'])
    .orderBy('id', 'desc')
    .select(
      'id',
      'direction',
      'text',
      'subject',
      'created_at',
      'received_at',
      'sent_at',
      'scheduled_at',
      'status',
    );
  // A scheduled email hasn't happened yet: the thread sorts by its last real message.
  const last = msgs.find((m) => m.status !== 'scheduled') ?? msgs[0];
  const att = await db('email_attachments as a')
    .join('email_messages as m', 'm.id', 'a.email_message_id')
    .where('m.thread_id', threadId)
    .count({ n: '*' })
    .first();
  await db('email_threads')
    .where({ id: threadId })
    .update({
      message_count: msgs.length,
      has_attachments: Number(att.n) > 0,
      ...(last
        ? {
            snippet: String(last.text ?? '')
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 300),
            last_message_at:
              last.received_at ?? last.sent_at ?? last.scheduled_at ?? last.created_at,
          }
        : {}),
    });
}

// ---------------------------------------------------------------- serialisers

export function serializeThread(t, extra = {}) {
  return {
    id: t.public_id,
    subject: t.subject || '(no subject)',
    snippet: t.snippet ?? '',
    folder: t.folder,
    counterpart: t.counterpart,
    counterpartName: t.counterpart_name,
    starred: Boolean(t.starred),
    unread: Number(t.unread ?? 0),
    labels: json(t.labels) ?? [],
    hasAttachments: Boolean(t.has_attachments),
    messageCount: Number(t.message_count ?? 0),
    needsApproval: Boolean(t.needs_approval),
    spamReason: t.spam_reason ?? null,
    lastMessageAt: t.last_message_at,
    conversationId: t.conversation_public_id ?? null,
    address: t.address_local ? `${t.address_local}@${t.domain_name}` : null,
    ...extra,
  };
}

export function serializeEmail(m, attachments = [], users = {}) {
  return {
    id: m.public_id,
    direction: m.direction,
    status: m.status,
    from: { address: m.from_addr, name: m.from_name },
    to: json(m.to) ?? [],
    cc: json(m.cc) ?? [],
    bcc: m.direction === 'out' ? (json(m.bcc) ?? []) : [],
    replyTo: m.reply_to,
    subject: m.subject,
    html: m.html,
    text: m.text,
    remoteImages: Boolean(m.remote_images),
    spamScore: m.spam_score,
    auth: json(m.auth),
    warning: m.warning,
    aiGenerated: Boolean(m.ai_generated),
    error: m.error,
    sentBy: m.created_by ? (users[m.created_by] ?? null) : null,
    scheduledAt: m.scheduled_at,
    at: m.received_at ?? m.sent_at ?? m.scheduled_at ?? m.created_at,
    attachments: attachments.map((a) => ({
      id: a.file_public_id ?? null,
      filename: a.filename,
      mime: a.mime,
      size: Number(a.size),
      inline: Boolean(a.inline),
      contentId: a.content_id,
      blocked: a.blocked,
      url: a.storage_key && !a.blocked ? signedUrl(a.storage_key, 3600) : null,
    })),
  };
}

/** Threads a user may see: shared addresses for everyone; personal ones only for their owner (D-092). */
export function visibleThreads(repo, user) {
  return repo
    .table('email_threads')
    .leftJoin('email_addresses', 'email_addresses.id', 'email_threads.address_id')
    .where((q) =>
      q
        .whereNull('email_addresses.user_id')
        .orWhere('email_addresses.kind', '!=', 'personal')
        .orWhere('email_addresses.user_id', user.id),
    );
}

export async function threadFor(repo, user, publicId) {
  const t = await visibleThreads(repo, user)
    .where('email_threads.public_id', publicId)
    .first('email_threads.*');
  if (!t) throw new AppError('NOT_FOUND', 'Email not found', 404);
  return t;
}
