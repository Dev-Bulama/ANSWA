/**
 * Receiving business email (Phase 9B). Every provider's webhook ends up in `receiveEmail(normalised)`:
 *
 *   1. route: recipient → address (aliases → target; unknown → catch-all target or dropped)
 *   2. option B built-in forwarding: forward and stop (nothing stored)
 *   3. block/allow lists, provider spam score, our content rules, failed DMARC → spam folder
 *   4. spoofing warnings (our own domain without passing auth, look-alike display names)
 *   5. sanitised HTML (remote images off), attachments to storage within the plan quota
 *   6. threading by Message-ID / In-Reply-To / References, then subject + sender (30 days)
 *   7. shared threads → CRM contact + unified-inbox conversation on the "Email" channel
 *   8. auto-responder, forward-a-copy, AI reply (per address), notifications, outgoing webhook
 */
import { db } from '../../db/knex.js';
import { scoped } from '../../lib/tenantRepo.js';
import { newPublicId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import { emit } from '../../lib/events.js';
import { enqueue } from '../../jobs/queue.js';
import { getSetting } from '../platform/settings.service.js';
import { notify, notifyWorkspace } from '../notifications/service.js';
import { emitToWorkspace } from '../../realtime/io.js';
import { sanitizeEmailHtml, textToHtml, htmlToText, contentSpamScore } from './sanitize.js';
import {
  json,
  normSubject,
  addressOf,
  resolveAddress,
  contactForEmail,
  ensureConversation,
  mirrorToInbox,
  touchThread,
  storeAttachment,
} from './threads.js';
import { systemSend } from './send.js';
import { emailLink } from './links.js';
import { classifyInbound } from './classify.js';
import { suppress } from './deliverability.js';

const lc = (s) => String(s ?? '').toLowerCase();

/** Which of our addresses an email is for. */
async function route(email) {
  const candidates = [
    ...new Set(
      [
        ...email.envelopeTo,
        ...email.to.map((t) => t.address),
        ...email.cc.map((t) => t.address),
      ].map(lc),
    ),
  ];
  for (const rcpt of candidates) {
    const [local, host] = rcpt.split('@');
    if (!host) continue;
    const d = await db('email_domains').where({ domain: host }).first();
    if (!d) continue;
    const plain = local.replace(/\+.*$/, ''); // sales+orders@ → sales@
    let addr = await db('email_addresses')
      .where({ domain_id: d.id, local_part: plain })
      .whereNull('deleted_at')
      .first();
    // Mailbox-provider domains: only mail picked up from a connected mailbox is ours (D-104).
    if (d.option === 'mailbox') {
      const conn = addr
        ? await db('email_mailbox_connections').where({ address_id: addr.id }).first('id')
        : null;
      if (conn) return { d, addr, rcpt };
      continue;
    }
    if (!addr && d.catch_all)
      addr = await db('email_addresses')
        .where({ domain_id: d.id, is_default: true })
        .whereNull('deleted_at')
        .first();
    if (addr) return { d, addr, rcpt };
  }
  return null;
}

export function senderRuleMatch(rules, address) {
  const a = lc(address);
  const domain = a.split('@')[1] ?? '';
  const hit = (kind) =>
    rules.some(
      (r) =>
        r.kind === kind &&
        (lc(r.pattern) === a ||
          (r.pattern.startsWith('@') &&
            (domain === lc(r.pattern).slice(1) || domain.endsWith(lc(r.pattern))))),
    );
  if (hit('allow')) return 'allow';
  if (hit('block')) return 'block';
  return null;
}

/** Warnings shown above a message that might be impersonating someone. */
export function spoofWarning(email, d) {
  const fromDomain = lc(email.from.address.split('@')[1]);
  const passed =
    email.auth.dmarc === 'pass' || email.auth.dkim === 'pass' || email.auth.spf === 'pass';
  if (fromDomain === lc(d.domain) && !passed)
    return `This says it’s from your own domain (${d.domain}), but it didn’t pass sender checks. It may be fake.`;
  const nameEmail = String(email.from.name ?? '').match(/[\w.+-]+@[\w-]+\.[\w.-]+/)?.[0];
  if (nameEmail && lc(nameEmail) !== lc(email.from.address))
    return `The sender’s name shows ${nameEmail}, but it was really sent from ${email.from.address}.`;
  if (email.auth.dmarc === 'fail')
    return `${email.from.address} failed DMARC: the sender’s domain says this message isn’t from them.`;
  if (
    email.replyTo &&
    lc(email.replyTo.split('@')[1]) !== fromDomain &&
    /bank|pay|invoice|password|verify/i.test(email.subject)
  )
    return `Replies go to ${email.replyTo}, a different domain from the sender. Be careful with payment or password requests.`;
  return null;
}

async function findThread(ws, d, email) {
  const ids = [email.inReplyTo, ...email.references].filter(Boolean).map(lc);
  if (ids.length) {
    const m = await db('email_messages')
      .where({ workspace_id: ws.id })
      .where((q) =>
        q.whereIn(db.raw('LOWER(message_id_header)'), ids).orWhereIn('provider_id', ids),
      )
      .orderBy('id', 'desc')
      .first('thread_id');
    if (m) return db('email_threads').where({ id: m.thread_id }).first();
  }
  const subject = normSubject(email.subject);
  if (!subject) return null;
  const recent = await db('email_threads')
    .where({ workspace_id: ws.id, domain_id: d.id, counterpart: lc(email.from.address) })
    .where('last_message_at', '>=', new Date(Date.now() - 30 * 86_400_000))
    .whereNot('folder', 'trash')
    .orderBy('last_message_at', 'desc')
    .limit(20);
  return recent.find((t) => normSubject(t.subject) === subject) ?? null;
}

const isAutomated = (email) =>
  /auto-replied|auto-generated/i.test(email.headers['auto-submitted'] ?? '') ||
  /bulk|list|junk/i.test(email.headers.precedence ?? '') ||
  Boolean(email.headers['list-id'] || email.headers['list-unsubscribe']) ||
  /^(no-?reply|mailer-daemon|postmaster|bounce)/i.test(email.from.address);

async function forwardCopy(d, addr, email, to, { subjectPrefix = 'Fwd: ' } = {}) {
  const html = email.html
    ? sanitizeEmailHtml(email.html, { keepImages: true }).html
    : textToHtml(email.text);
  const header = `<p style="color:#666">From: ${textToHtml(email.from.name ? `${email.from.name} <${email.from.address}>` : email.from.address)}<br>To: ${textToHtml(email.to.map((t) => t.address).join(', '))}<br>Subject: ${textToHtml(email.subject)}</p><hr>`;
  return systemSend(d, {
    from: { address: addressOf(addr, d), name: addr.display_name || d.domain },
    to: { address: to },
    replyTo: email.replyTo || email.from.address,
    subject: `${subjectPrefix}${email.subject}`.slice(0, 255),
    html: `${header}${html}`,
    attachments: email.attachments
      .filter((a) => a.size < 10 * 1_048_576)
      .map((a) => ({ filename: a.filename, contentType: a.contentType, content: a.content })),
  }).catch((err) => logger.warn({ err: err.message, domain: d.domain }, 'email forward failed'));
}

/**
 * A bounce came back by email (not through the provider's webhook): stop writing to those addresses,
 * mark what we sent them as bounced, and tell listeners (the Growth Agent tries another address).
 */
async function recordBounce(ws, failed) {
  for (const address of failed) {
    await suppress(ws.id, address, 'bounce', 'bounce message received');
    await db('email_messages')
      .where({ workspace_id: ws.id, direction: 'out' })
      .whereIn('status', ['sent', 'delivered', 'queued'])
      .where('created_at', '>', new Date(Date.now() - 30 * 86_400_000))
      .whereRaw('LOWER(`to`) LIKE ?', [`%"${address.replace(/[%_"\\]/g, '')}"%`])
      .update({ status: 'bounced' });
  }
  if (failed.length) emit('email.bounced', { workspaceId: ws.id, addresses: failed });
}

/**
 * Store one received email. Returns { status, threadId } or { dropped: reason }.
 * @param {import('../../adapters/mail/inbound.js').InboundEmail} email
 */
export async function receiveEmail(email) {
  const r = await route(email);
  if (!r) return { dropped: 'no_address' };
  const { d } = r;
  const ws = await db('workspaces').where({ id: d.workspace_id }).whereNull('deleted_at').first();
  if (!ws) return { dropped: 'no_workspace' };
  const addr = await resolveAddress(r.addr);
  const repo = scoped(db, Number(ws.id));
  const cfg = await getSetting('businessEmail');

  // Idempotency: providers retry webhooks.
  if (email.messageId) {
    const dup = await repo
      .table('email_messages')
      .where({ direction: 'in' })
      .whereRaw('LOWER(message_id_header) = ?', [lc(email.messageId)])
      .first('thread_id');
    if (dup) return { duplicate: true };
  }

  // Option B, built-in forwarding: pass it on and keep nothing.
  if (d.option === 'forward' && addr.forward_to) {
    await forwardCopy(d, addr, email, addr.forward_to, { subjectPrefix: '' });
    return { forwarded: addr.forward_to };
  }

  // 3. spam
  const rules = await repo.table('email_sender_rules').select('kind', 'pattern');
  const rule = senderRuleMatch(rules, email.from.address);
  if (rule === 'block') return { dropped: 'blocked' };
  const ours = contentSpamScore({
    subject: email.subject,
    text: email.text,
    html: email.html ?? '',
  });
  let spamReason = null;
  if (rule !== 'allow') {
    // Mail read from a connected mailbox (D-104) was already filtered by the business's own mail
    // host and sat in its INBOX: follow that host's decision, not a raw score in another scale.
    const imap = email.provider === 'imap';
    if (imap && email.spamFlag === true) spamReason = 'Your mail host marked this as spam.';
    else if (!imap && email.spamScore != null && email.spamScore >= cfg.inboundSpamScore)
      spamReason = `Spam score ${email.spamScore} from the mail provider.`;
    else if (ours >= cfg.abuse.spamScore)
      spamReason = 'Looks like spam (suspicious wording or links).';
    else if (email.auth.dmarc === 'fail')
      spamReason = 'The sender’s domain says this message isn’t from them (DMARC failed).';
  }
  const spam = Boolean(spamReason);
  // Bounces and automatic replies (D-132): kept in the mailbox, but no contact, no inbox
  // conversation, no AI answer and no notification.
  const cls = classifyInbound(email, [addressOf(addr, d), ...email.to.map((t) => t.address)]);
  const machine = cls.kind !== 'human';

  // 5. content
  const { html, remoteImages } = email.html
    ? sanitizeEmailHtml(email.html)
    : { html: textToHtml(email.text), remoteImages: false };
  const text = email.text || htmlToText(html);
  const warning = spoofWarning(email, d);

  // 6. thread
  let thread = await findThread(ws, d, email);
  const shared = addr.kind !== 'personal';
  const contact = shared && !spam && !machine ? await contactForEmail(ws.id, email.from) : null;
  if (!thread) {
    const public_id = newPublicId();
    const [id] = await repo.insert('email_threads', {
      public_id,
      domain_id: d.id,
      address_id: addr.id,
      contact_id: contact?.id ?? null,
      folder: spam ? 'spam' : 'inbox',
      subject: String(email.subject ?? '').slice(0, 255),
      counterpart: lc(email.from.address),
      counterpart_name: email.from.name || null,
      spam_reason: spamReason,
      last_message_at: email.date,
    });
    thread = await repo.table('email_threads').where({ id }).first();
  } else {
    const patch = {
      ...(thread.folder === 'archive' || thread.folder === 'trash'
        ? { folder: spam ? 'spam' : 'inbox' }
        : {}),
      ...(!thread.contact_id && contact ? { contact_id: contact.id } : {}),
    };
    if (Object.keys(patch).length)
      await repo.table('email_threads').where({ id: thread.id }).update(patch);
    thread = await repo.table('email_threads').where({ id: thread.id }).first();
  }

  const public_id = newPublicId();
  const [emId] = await repo.insert('email_messages', {
    public_id,
    thread_id: thread.id,
    direction: 'in',
    status: 'received',
    message_id_header: email.messageId ?? `${public_id.toLowerCase()}@received`,
    in_reply_to: email.inReplyTo,
    references: email.references.join(' ').slice(0, 60_000) || null,
    from_addr: lc(email.from.address),
    from_name: email.from.name || null,
    reply_to: email.replyTo,
    to: JSON.stringify(email.to),
    cc: JSON.stringify(email.cc),
    subject: String(email.subject ?? '').slice(0, 255),
    html,
    text,
    remote_images: remoteImages,
    spam_score: email.spamScore ?? ours,
    auth: JSON.stringify(email.auth),
    warning,
    provider_id: email.providerId,
    received_at: email.date,
    size: Buffer.byteLength(html) + email.attachments.reduce((n, a) => n + (a.size ?? 0), 0),
  });
  for (const a of email.attachments)
    await storeAttachment(ws, emId, a).catch((err) =>
      logger.warn({ err: err.message }, 'attachment not stored'),
    );
  await repo
    .table('email_threads')
    .where({ id: thread.id })
    .update({
      ...(cls.kind === 'bounce' ? {} : { unread: db.raw('unread + 1') }),
      last_inbound_at: email.date,
    });
  await touchThread(thread.id);
  const em = await repo.table('email_messages').where({ id: emId }).first();
  if (d.test_sent_at && !d.test_received_at)
    await db('email_domains').where({ id: d.id }).update({ test_received_at: new Date() });

  if (spam) {
    emitToWorkspace(ws.id, 'email.updated', { threadId: thread.public_id });
    return { status: 'spam', threadId: thread.public_id };
  }

  if (cls.kind === 'bounce') await recordBounce(ws, cls.failed);

  // 7. unified inbox (shared addresses only)
  if (shared && !machine) {
    // Mailbox-provider domains with a connected mailbox (D-104) get their Email channel lazily.
    if (!d.channel_id && d.option === 'mailbox') {
      const { ensureChannel } = await import('./domains.js');
      d.channel_id = await ensureChannel(d);
    }
    const conv = await ensureConversation(thread, d);
    if (conv) {
      await mirrorToInbox(thread, em, { sender: 'contact' });
      emit('message.received', {
        workspaceId: ws.id,
        conversationId: conv.id,
        contactId: conv.contact_id,
      });
    }
  }
  emitToWorkspace(ws.id, 'email.updated', { threadId: thread.public_id });
  // 8. automation
  const automated = machine || isAutomated(email);
  emit('email.received', {
    workspaceId: ws.id,
    threadId: thread.id,
    emailId: emId,
    automated,
    kind: cls.kind,
    alternates: cls.alternates,
  });
  const auto = json(addr.auto_reply);
  const every = cfg.autoReplyEveryDays * 86_400_000;
  if (
    auto?.enabled &&
    !automated &&
    (!auto.until || new Date(auto.until) > new Date()) &&
    (!thread.auto_replied_at || Date.now() - new Date(thread.auto_replied_at).getTime() > every)
  ) {
    await systemSend(d, {
      from: { address: addressOf(addr, d), name: addr.display_name || ws.name },
      to: { address: email.replyTo || email.from.address },
      subject: auto.subject || `Re: ${email.subject}`,
      html: textToHtml(auto.body || 'Thanks for your email. We’ll get back to you soon.'),
      headers: email.messageId
        ? {
            'In-Reply-To': `<${email.messageId}>`,
            References: `<${email.messageId}>`,
            'Auto-Submitted': 'auto-replied',
          }
        : { 'Auto-Submitted': 'auto-replied' },
    }).catch((err) => logger.warn({ err: err.message }, 'auto-reply failed'));
    await db('email_threads').where({ id: thread.id }).update({ auto_replied_at: new Date() });
  }
  if (addr.forward_copy_to && !automated) await forwardCopy(d, addr, email, addr.forward_copy_to);
  if (addr.ai_mode !== 'off' && !automated && shared)
    await enqueue(
      'email.ai_reply',
      { threadId: thread.id, emailId: emId },
      { workspaceId: ws.id, maxAttempts: 2 },
    );

  const title = `New email from ${email.from.name || email.from.address}`;
  const payload = {
    type: 'email_received',
    title,
    body: email.subject || '(no subject)',
    link: await emailLink(ws.id, `t/${thread.public_id}`),
  };
  if (machine) return { status: cls.kind, threadId: thread.public_id };
  if (!shared && addr.user_id)
    await notify({ ...payload, userId: addr.user_id, workspaceId: ws.id });
  else if (!thread.conversation_id)
    await notifyWorkspace(ws.id, ['owner', 'admin', 'agent'], payload);
  return { status: 'received', threadId: thread.public_id };
}
