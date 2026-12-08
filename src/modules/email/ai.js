/**
 * AI email assistant (Phase 9B): draft a reply from the knowledge base, summarise a long thread,
 * translate or fix the tone of a draft (reusing the inbox copilot), and the optional FAQ auto-reply
 * per address: 'approve' leaves a draft waiting for a person, 'auto' sends it only when the answer is
 * grounded in the knowledge base (otherwise it also waits for approval).
 */
import { db } from '../../db/knex.js';
import { emailLink } from './links.js';
import { scoped } from '../../lib/tenantRepo.js';
import { logger } from '../../lib/logger.js';
import { registerJob } from '../../jobs/registry.js';
import { copilot } from '../inbox/copilot.js';
import { notifyWorkspace } from '../notifications/service.js';
import { emitToWorkspace } from '../../realtime/io.js';
import { stripQuoted, textToHtml } from './sanitize.js';
import { createOutgoing, queueSend, reSubject } from './send.js';

/** The thread as a transcript the copilot understands. */
export async function threadRows(thread) {
  const msgs = await db('email_messages')
    .where({ thread_id: thread.id })
    .whereIn('status', ['received', 'sent', 'delivered', 'queued'])
    .orderBy('id')
    .limit(30);
  return msgs.map((m) => ({
    sender: m.direction === 'in' ? 'contact' : 'agent',
    body: `${m.direction === 'in' && m.subject ? `Subject: ${m.subject}\n` : ''}${stripQuoted(m.text ?? '')}`.slice(
      0,
      4000,
    ),
  }));
}

export async function emailAssist(ctx, thread, { action, text, language, tone }) {
  const conv = { bot_id: null, contact_id: thread.contact_id };
  const rows = await threadRows(thread);
  return copilot(ctx, conv, { action, text, language, tone, rows });
}

const failedAt = new Map();

registerJob('email.ai_reply', async ({ threadId, emailId }) => {
  const thread = await db('email_threads').where({ id: threadId }).first();
  if (!thread || thread.folder === 'spam') return;
  const address = await db('email_addresses').where({ id: thread.address_id }).first();
  if (!address || address.ai_mode === 'off') return;
  // Growth Agent prospects get the agent's sales answer instead (D-108), when it answers replies.
  const prospect = await db('growth_prospects as p')
    .join('growth_agents as a', 'a.id', 'p.agent_id')
    .where('p.thread_id', thread.id)
    .first('a.settings', 'a.status');
  if (prospect) {
    const gs =
      typeof prospect.settings === 'string' ? JSON.parse(prospect.settings) : prospect.settings;
    if (gs?.aiReplies !== false && prospect.status === 'running') return;
  }
  const d = await db('email_domains').where({ id: thread.domain_id }).first();
  const ws = await db('workspaces').where({ id: thread.workspace_id }).first();
  const owner = await db('workspace_members as m')
    .join('users as u', 'u.id', 'm.user_id')
    .where({ 'm.workspace_id': ws.id, 'm.role': 'owner' })
    .first('u.*');
  const ctx = { workspace: ws, user: owner ?? { name: ws.name }, repo: scoped(db, Number(ws.id)) };
  const incoming = await db('email_messages').where({ id: emailId }).first();
  let r;
  try {
    r = await emailAssist(ctx, thread, { action: 'suggest' });
  } catch (err) {
    logger.warn({ err: err.message, thread: thread.public_id }, 'email AI reply skipped');
    // Say why (no AI key, quota reached…), at most every 6 hours per address.
    const last = failedAt.get(address.id) ?? 0;
    if (Date.now() - last > 6 * 3_600_000) {
      failedAt.set(address.id, Date.now());
      await notifyWorkspace(ws.id, ['owner', 'admin'], {
        type: 'email_received',
        title: `AI couldn’t reply to ${incoming.from_name || incoming.from_addr}`,
        body: err.message,
        link: await emailLink(ws.id, `t/${thread.public_id}`),
      }).catch(() => {});
    }
    return;
  }
  const signature = address.signature_html ? `<br><br>${address.signature_html}` : '';
  const send = address.ai_mode === 'auto' && r.grounded;
  const em = await createOutgoing(ws, d, address, {
    thread,
    to: [{ address: incoming.reply_to || incoming.from_addr, name: incoming.from_name }],
    subject: reSubject(thread.subject),
    html: `${textToHtml(r.text)}${signature}`,
    aiGenerated: true,
    status: 'pending_approval',
  });
  if (send) {
    try {
      await queueSend(ws, d, em);
      return;
    } catch (err) {
      logger.warn({ err: err.message }, 'email AI auto-reply not sent; left for approval');
      await db('email_messages')
        .where({ id: em.id })
        .update({ status: 'pending_approval', error: null });
    }
  }
  await db('email_threads').where({ id: thread.id }).update({ needs_approval: true });
  emitToWorkspace(ws.id, 'email.updated', { threadId: thread.public_id });
  await notifyWorkspace(ws.id, ['owner', 'admin', 'agent'], {
    type: 'email_received',
    title: `AI drafted a reply to ${incoming.from_name || incoming.from_addr}`,
    body:
      address.ai_mode === 'auto'
        ? 'Your knowledge base doesn’t clearly answer this one, so it waits in Needs approval: send it, or edit it first.'
        : 'It waits in Needs approval: send it, or edit it first.',
    link: await emailLink(ws.id, `t/${thread.public_id}`),
  });
});
