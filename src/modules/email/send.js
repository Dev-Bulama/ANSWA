/**
 * Sending business email (Phase 9B): compose, reply/forward with proper threading headers, drafts,
 * scheduled send, the `email.send` job, replies typed in the unified inbox, and system sends
 * (auto-responder, forward-a-copy, setup test). Every send checks the domain's pause state, the
 * warm-up/plan caps and the suppression list first (deliverability.js).
 */
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { newPublicId } from '../../lib/ids.js';
import { scoped } from '../../lib/tenantRepo.js';
import { enqueue, PermanentJobError } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { readStored } from '../../adapters/storage/index.js';
import { mailDriver } from '../../adapters/mail/index.js';
import { connectionForSender, sendViaConnection } from './connected.js';
import { getSetting } from '../platform/settings.service.js';
import { emitToWorkspace } from '../../realtime/io.js';
import { sanitizeEmailHtml, htmlToText, textToHtml, contentSpamScore } from './sanitize.js';
import { assertCanSend, suppressed, pauseDomain } from './deliverability.js';
import {
  json,
  addressOf,
  contactForEmail,
  ensureConversation,
  mirrorToInbox,
  touchThread,
} from './threads.js';

const lower = (a) => ({
  address: String(a.address ?? a)
    .toLowerCase()
    .trim(),
  name: a.name ?? '',
});
const uniqueAddrs = (list) => {
  const seen = new Set();
  return (list ?? [])
    .map(lower)
    .filter((a) => a.address.includes('@') && !seen.has(a.address) && seen.add(a.address));
};
export const messageIdFor = (publicId, domain) => `${publicId.toLowerCase()}@${domain}`;

/** "Re: …" unless it already is. */
export const reSubject = (s) => (/^\s*re\s*:/i.test(s ?? '') ? s : `Re: ${s ?? ''}`.trim());

/**
 * Create an outgoing email (and its thread if new). Doesn't send: see queueSend.
 * @returns {Promise<object>} the email_messages row
 */
export async function createOutgoing(ws, d, address, input) {
  const repo = scoped(db, Number(ws.id));
  const to = uniqueAddrs(input.to);
  const cc = uniqueAddrs(input.cc);
  const bcc = uniqueAddrs(input.bcc);
  const { html } = sanitizeEmailHtml(input.html ?? textToHtml(input.text ?? ''), {
    keepImages: true,
  });
  const text = input.text ?? htmlToText(html);
  let thread = input.thread ?? null;
  let inReplyTo = null;
  let references = null;
  if (thread) {
    const last = await db('email_messages')
      .where({ thread_id: thread.id })
      .whereNotNull('message_id_header')
      .whereNotIn('status', ['draft', 'pending_approval', 'scheduled', 'failed'])
      .orderBy('id', 'desc')
      .first('message_id_header', 'references', 'in_reply_to');
    if (last && input.mode !== 'forward') {
      inReplyTo = last.message_id_header;
      // Some clients send In-Reply-To without References: keep the chain either way (RFC 5322 §3.6.4).
      const prior = String(last.references ?? '')
        .split(/\s+/)
        .filter(Boolean);
      if (!prior.length && last.in_reply_to) prior.push(last.in_reply_to);
      references = [...prior, last.message_id_header].slice(-20).join(' ');
    }
  }
  if (!thread || input.mode === 'forward') {
    const contact =
      to[0] && address.kind !== 'personal' ? await contactForEmail(ws.id, to[0]) : null;
    const public_id = newPublicId();
    const [id] = await repo.insert('email_threads', {
      public_id,
      domain_id: d.id,
      address_id: address.id,
      contact_id: contact?.id ?? null,
      folder: 'inbox',
      subject: String(input.subject ?? '').slice(0, 255),
      counterpart: to[0]?.address ?? null,
      counterpart_name: to[0]?.name || null,
      last_message_at: new Date(),
    });
    thread = await repo.table('email_threads').where({ id }).first();
  }
  const public_id = newPublicId();
  const [id] = await repo.insert('email_messages', {
    public_id,
    thread_id: thread.id,
    direction: 'out',
    status: input.status ?? 'queued',
    message_id_header: messageIdFor(public_id, d.domain),
    in_reply_to: inReplyTo,
    references,
    from_addr: addressOf(address, d),
    from_name: address.display_name || ws.name,
    to: JSON.stringify(to),
    cc: JSON.stringify(cc),
    bcc: JSON.stringify(bcc),
    subject: String(input.subject ?? '').slice(0, 255),
    html,
    text,
    ai_generated: Boolean(input.aiGenerated),
    list_unsubscribe: input.listUnsubscribe ? String(input.listUnsubscribe).slice(0, 500) : null,
    created_by: input.userId ?? null,
    scheduled_at: input.scheduledAt ?? null,
    size: Buffer.byteLength(html) + Buffer.byteLength(text),
  });
  for (const fileId of input.fileIds ?? []) {
    const f = await repo.table('files').where({ id: fileId }).first();
    if (f)
      await db('email_attachments').insert({
        workspace_id: ws.id,
        email_message_id: id,
        file_id: f.id,
        filename: f.filename,
        mime: f.mime,
        size: f.size,
      });
  }
  return repo.table('email_messages').where({ id }).first();
}

/** Check caps/pause/suppression, then queue (or schedule) the send. */
export async function queueSend(ws, d, em, { userId = null } = {}) {
  await assertCanSend(ws, d);
  const recipients = [...(json(em.to) ?? []), ...(json(em.cc) ?? []), ...(json(em.bcc) ?? [])];
  if (!recipients.length)
    throw new AppError('VALIDATION_FAILED', 'Add at least one recipient', 422, {
      details: { fields: { to: 'Add at least one recipient' } },
    });
  const blocked = await suppressed(
    ws.id,
    recipients.map((r) => r.address),
  );
  if (blocked.size === recipients.length)
    throw new AppError(
      'EMAIL_SUPPRESSED',
      `We won’t send to ${[...blocked].join(', ')}: earlier emails bounced or were marked as spam. Remove the address from your suppression list if it’s fixed.`,
      422,
    );
  const cfg = await getSetting('businessEmail');
  const score = contentSpamScore({ subject: em.subject, text: em.text, html: em.html });
  if (score >= cfg.abuse.spamScore) {
    await db('email_messages')
      .where({ id: em.id })
      .update({ status: 'failed', error: 'Held: looks like spam' });
    await pauseDomain(
      d,
      'An outgoing email looked like spam (bulk marketing language or suspicious links).',
    );
    throw new AppError(
      'EMAIL_LOOKS_LIKE_SPAM',
      'This email looks like bulk marketing or spam, so we didn’t send it and paused sending for review. For newsletters, use Campaigns.',
      422,
    );
  }
  const scheduled = em.scheduled_at && new Date(em.scheduled_at) > new Date(Date.now() + 30_000);
  await db('email_messages')
    .where({ id: em.id })
    .update({ status: scheduled ? 'scheduled' : 'queued', created_by: em.created_by ?? userId });
  await enqueue(
    'email.send',
    { emailId: em.id },
    {
      workspaceId: ws.id,
      runAt: scheduled ? new Date(em.scheduled_at) : undefined,
      maxAttempts: 5,
      uniqueKey: `email.send:${em.id}`,
    },
  );
  const thread = await db('email_threads').where({ id: em.thread_id }).first();
  const fresh = await db('email_messages').where({ id: em.id }).first();
  if (!scheduled && !fresh.message_id && !thread.conversation_id && thread.contact_id) {
    const addr = await db('email_addresses').where({ id: thread.address_id }).first('kind');
    if (addr?.kind !== 'personal') await ensureConversation(thread, d);
  }
  if (!scheduled && !fresh.message_id && thread.conversation_id)
    await mirrorToInbox(thread, fresh, {
      sender: em.ai_generated && !userId ? 'bot' : 'agent',
      userId,
    });
  await touchThread(thread.id);
  return fresh;
}

async function attachmentsOf(emailId) {
  const rows = await db('email_attachments as a')
    .join('files as f', 'f.id', 'a.file_id')
    .where('a.email_message_id', emailId)
    .whereNull('a.blocked')
    .select('a.filename', 'a.mime', 'a.content_id', 'a.inline', 'f.storage_key', 'f.driver');
  if (!rows.length) return [];
  const out = [];
  for (const r of rows) {
    const content = await readStored(r.storage_key, r.driver);
    if (content)
      out.push({ filename: r.filename, contentType: r.mime, content, contentId: r.content_id });
  }
  return out;
}

registerJob('email.send', async ({ emailId }, job) => {
  const em = await db('email_messages').where({ id: emailId }).first();
  if (!em || !['queued', 'scheduled'].includes(em.status)) return;
  const thread = await db('email_threads').where({ id: em.thread_id }).first();
  const d = await db('email_domains').where({ id: thread.domain_id }).first();
  const ws = await db('workspaces').where({ id: em.workspace_id }).first();
  const fail = async (reason) => {
    await db('email_messages')
      .where({ id: em.id })
      .update({ status: 'failed', error: String(reason).slice(0, 500) });
    if (em.message_id)
      await db('messages')
        .where({ id: em.message_id })
        .update({ status: 'failed', error: String(reason).slice(0, 500) });
    emitToWorkspace(em.workspace_id, 'email.updated', { threadId: thread.public_id });
    throw new PermanentJobError(reason);
  };
  if (d.sending_paused_at) return fail('Sending from this domain is paused for review');
  if (em.status === 'scheduled') {
    // Scheduled emails pass the limits again at send time and appear in the inbox now.
    try {
      await assertCanSend(ws, d);
    } catch (err) {
      return fail(err.message);
    }
    if (!em.message_id && thread.conversation_id)
      await mirrorToInbox(
        thread,
        { ...em, status: 'queued' },
        { sender: 'agent', userId: em.created_by },
      );
  }
  const recipients = (k) => json(em[k]) ?? [];
  const blocked = await suppressed(
    ws.id,
    [...recipients('to'), ...recipients('cc'), ...recipients('bcc')].map((r) => r.address),
  );
  const keep = (list) => list.filter((r) => !blocked.has(r.address));
  const to = keep(recipients('to'));
  const cc = keep(recipients('cc'));
  const bcc = keep(recipients('bcc'));
  if (!to.length && !cc.length && !bcc.length)
    return fail('Every recipient is on the suppression list');
  const headers = { 'Message-ID': `<${em.message_id_header}>` };
  if (em.in_reply_to) headers['In-Reply-To'] = `<${em.in_reply_to}>`;
  if (em.references)
    headers.References = String(em.references)
      .split(/\s+/)
      .filter(Boolean)
      .map((r) => `<${r}>`)
      .join(' ');
  // One-click unsubscribe (RFC 8058): Gmail and Yahoo show an Unsubscribe button and expect it from
  // anyone sending in bulk.
  if (em.list_unsubscribe) {
    headers['List-Unsubscribe'] = `<${em.list_unsubscribe}>`;
    headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  }
  try {
    const conn = await connectionForSender(d, em.from_addr);
    const driver = conn
      ? { send: (msg) => sendViaConnection(conn, msg) }
      : await mailDriver(d.sending_provider);
    const r = await driver.send({
      from: { address: em.from_addr, name: em.from_name },
      to,
      cc,
      bcc,
      replyTo: em.reply_to,
      subject: em.subject,
      html: em.html,
      text: em.text,
      headers,
      attachments: await attachmentsOf(em.id),
    });
    await db('email_messages')
      .where({ id: em.id })
      .update({ status: 'sent', sent_at: new Date(), provider_id: r.id ?? null, error: null });
    if (em.message_id)
      await db('messages')
        .where({ id: em.message_id })
        .update({ status: 'sent', external_id: r.id ?? null, error: null });
    await touchThread(thread.id);
    emitToWorkspace(em.workspace_id, 'email.updated', { threadId: thread.public_id });
  } catch (err) {
    const permanent = err.permanent || job.attempts >= job.max_attempts;
    logger.warn({ err: err.message, email: em.public_id, permanent }, 'business email send failed');
    if (permanent)
      return fail(
        String(err.message)
          .replace(/^\d{3}\s/, '')
          .slice(0, 300),
      );
    throw err;
  }
});

/** A reply typed in the unified inbox (messaging.send for an email channel). */
export async function deliverInboxReply(m, conv) {
  const payload = json(m.payload) ?? {};
  if (payload.email) return { handled: true }; // created by the webmail, sent by email.send
  const thread = await db('email_threads').where({ conversation_id: conv.id }).first();
  if (!thread) throw new PermanentJobError('No email thread for this conversation');
  const d = await db('email_domains').where({ id: thread.domain_id }).first();
  const ws = await db('workspaces').where({ id: conv.workspace_id }).first();
  let address = await db('email_addresses')
    .where({ id: thread.address_id })
    .whereNull('deleted_at')
    .first();
  if (!address)
    address = await db('email_addresses').where({ domain_id: d.id, is_default: true }).first();
  const lastIn = await db('email_messages')
    .where({ thread_id: thread.id, direction: 'in' })
    .orderBy('id', 'desc')
    .first();
  const signature = address?.signature_html ? `<br><br>${address.signature_html}` : '';
  const em = await createOutgoing(ws, d, address, {
    thread,
    to: [
      {
        address: lastIn?.reply_to || lastIn?.from_addr || thread.counterpart,
        name: thread.counterpart_name,
      },
    ],
    subject: reSubject(thread.subject),
    html: `${textToHtml(m.body ?? '')}${signature}`,
    userId: m.sender_user_id,
    aiGenerated: m.sender === 'bot',
  });
  await db('email_messages').where({ id: em.id }).update({ message_id: m.id });
  try {
    await queueSend(ws, d, { ...em, message_id: m.id }, { userId: m.sender_user_id });
  } catch (err) {
    await db('email_messages')
      .where({ id: em.id })
      .update({ status: 'failed', error: err.message.slice(0, 500) });
    throw new PermanentJobError(err.message);
  }
  return { handled: true };
}

/** System sends that don't belong to a thread (forward-a-copy, setup test). */
export async function systemSend(
  d,
  { from, to, subject, html, text, replyTo, headers = {}, attachments = [] },
) {
  if (d.sending_paused_at) return null;
  const conn = await connectionForSender(d, from.address);
  if (!conn && (d.option === 'mailbox' || !d.sending_verified_at)) return null;
  const driver = conn
    ? { send: (msg) => sendViaConnection(conn, msg) }
    : await mailDriver(d.sending_provider);
  return driver.send({
    from,
    to: [lower(to)],
    replyTo,
    subject,
    html,
    text: text ?? htmlToText(html),
    headers: { 'Auto-Submitted': 'auto-generated', ...headers },
    attachments,
  });
}

/** Send the setup test from the domain's default address to the person running the wizard. */
export async function sendSetupTest(ws, d, user) {
  const address = await db('email_addresses')
    .where({ domain_id: d.id, is_default: true })
    .whereNull('deleted_at')
    .first();
  if (!address) throw new AppError('NO_ADDRESS', 'Create an address first (step 4).', 409);
  await assertCanSend(ws, d);
  const sent = await systemSend(d, {
    from: { address: addressOf(address, d), name: address.display_name || ws.name },
    to: { address: user.email, name: user.name },
    subject: `Test email from ${addressOf(address, d)}`,
    html: `<p>Hi ${textToHtml(user.name.split(' ')[0])},</p><p>This test was sent from <b>${addressOf(address, d)}</b>. If you can read it, sending works.</p><p>Now reply to this email (or send a new one to ${addressOf(address, d)}) to test receiving.</p>`,
  });
  // Never report a test as sent when nothing went out (paused, or no sending service).
  if (!sent)
    throw new AppError(
      'EMAIL_NOT_READY',
      'The test wasn’t sent: this domain can’t send yet. Finish the DNS step first.',
      409,
    );
  const driverName = d.sending_provider ?? 'mock';
  if (
    driverName === 'mock' &&
    !d.simulated &&
    !(await connectionForSender(d, addressOf(address, d)))
  ) {
    const { providersReady } = await import('../../adapters/mail/index.js');
    if (!(await providersReady()))
      throw new AppError(
        'EMAIL_PROVIDER_NOT_CONFIGURED',
        'The test wasn’t really sent: no email service is connected on this platform yet (Admin → Business Email).',
        503,
      );
  }
  await db('email_domains')
    .where({ id: d.id })
    .update({ test_sent_at: new Date(), setup_step: Math.max(d.setup_step, 5) });
  return { sentTo: user.email };
}
