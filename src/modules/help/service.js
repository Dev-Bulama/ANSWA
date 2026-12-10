/**
 * Help centre (Phase 11): support tickets between a workspace and platform staff, and feature
 * waitlists (Domains & Hosting before the admin opens sales). Staff reply from Admin → Support.
 */
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { sendTemplate } from '../mail/mailer.js';
import { notify } from '../notifications/service.js';
import { getSetting } from '../platform/settings.service.js';
import { aiFirst, alertTeam, escalate, ESCALATION_REASONS, queueAnswer } from './ai.js';

export const CATEGORIES = ['question', 'problem', 'billing', 'feature', 'other'];

export function serializeTicket(t, messages = null) {
  return {
    id: t.public_id,
    number: t.number,
    subject: t.subject,
    category: t.category,
    status: t.status,
    priority: t.priority,
    page: t.page,
    lastReplyAt: t.last_reply_at,
    createdAt: t.created_at,
    handler: t.handler ?? 'team',
    aiPending: Boolean(t.ai_pending),
    escalatedAt: t.escalated_at ?? null,
    escalationReason: t.escalation_reason
      ? (ESCALATION_REASONS[t.escalation_reason] ?? t.escalation_reason)
      : null,
    assignee: t.assignee_name !== undefined ? (t.assignee_name ?? null) : undefined,
    workspace: t.workspace_name ? { id: t.workspace_public_id, name: t.workspace_name } : undefined,
    user: t.user_name !== undefined ? { name: t.user_name, email: t.user_email } : undefined,
    ...(messages
      ? {
          messages: messages.map((m) => ({
            id: m.id,
            author: m.author,
            name: m.author === 'bot' ? 'AI assistant' : (m.user_name ?? null),
            body: m.body,
            createdAt: m.created_at,
          })),
        }
      : {}),
  };
}

async function messagesOf(ticketId) {
  return db('support_ticket_messages as m')
    .leftJoin('users as u', 'u.id', 'm.user_id')
    .where('m.ticket_id', ticketId)
    .orderBy('m.id')
    .select('m.*', 'u.name as user_name');
}

export async function listTickets(repo) {
  const rows = await repo.table('support_tickets').orderBy('id', 'desc').limit(100);
  return rows.map((t) => serializeTicket(t));
}

export async function getTicket(repo, publicId) {
  const t = await repo.table('support_tickets').where({ public_id: publicId }).first();
  if (!t) throw new AppError('NOT_FOUND', 'Ticket not found', 404);
  return serializeTicket(t, await messagesOf(t.id));
}

export async function openTicket(ctx, { subject, category, body, page, priority }) {
  const help = await getSetting('help');
  if (help?.ticketsEnabled === false)
    throw new AppError(
      'TICKETS_OFF',
      'Support tickets are turned off. Please email us instead.',
      409,
    );
  const open = await ctx.repo
    .table('support_tickets')
    .whereNot({ status: 'solved' })
    .count({ n: '*' })
    .first();
  if (Number(open.n) >= 20)
    throw new AppError(
      'TOO_MANY_TICKETS',
      'You have 20 open tickets. Please wait for replies first.',
      429,
    );
  const byAi = await aiFirst();
  const number = await db.transaction(async (trx) => {
    const last = await trx('support_tickets').max({ n: 'number' }).forUpdate().first();
    const n = Number(last?.n ?? 1000) + 1;
    const publicId = newPublicId();
    const [id] = await trx('support_tickets').insert({
      public_id: publicId,
      workspace_id: ctx.workspace.id,
      user_id: ctx.user.id,
      number: n,
      subject,
      category,
      priority: priority ?? 'normal',
      page: page ?? null,
      last_reply_at: new Date(),
      handler: byAi ? 'ai' : 'team',
      ai_pending: byAi,
    });
    await trx('support_ticket_messages').insert({
      ticket_id: id,
      user_id: ctx.user.id,
      author: 'customer',
      body,
    });
    return n;
  });
  let t = await ctx.repo.table('support_tickets').where({ number }).first();
  // AI first (D-117): the assistant answers; people are only alerted if it can't.
  if (byAi) await queueAnswer(t.id);
  else {
    await escalate(t.id, 'no_bot', { say: false });
    t = await ctx.repo.table('support_tickets').where({ number }).first();
  }
  return serializeTicket(t, await messagesOf(t.id));
}

export async function replyAsCustomer(ctx, publicId, body) {
  const t = await ctx.repo.table('support_tickets').where({ public_id: publicId }).first();
  if (!t) throw new AppError('NOT_FOUND', 'Ticket not found', 404);
  await db('support_ticket_messages').insert({
    ticket_id: t.id,
    user_id: ctx.user.id,
    author: 'customer',
    body,
  });
  await db('support_tickets')
    .where({ id: t.id })
    .update({ status: 'open', last_reply_at: new Date() });
  if (t.handler === 'ai') await queueAnswer(t.id);
  else
    await alertTeam(
      { ...t, status: 'open' },
      { headline: `${ctx.workspace.name} replied`, message: body },
    );
  return getTicket(ctx.repo, publicId);
}

/** "Talk to a person": the customer hands an AI-handled ticket to the team. */
export async function escalateByCustomer(ctx, publicId) {
  const t = await ctx.repo.table('support_tickets').where({ public_id: publicId }).first();
  if (!t) throw new AppError('NOT_FOUND', 'Ticket not found', 404);
  if (t.handler === 'ai') await escalate(t.id, 'customer_button');
  return getTicket(ctx.repo, publicId);
}

/** "This solved it": the customer closes their ticket. */
export async function solveByCustomer(ctx, publicId) {
  const t = await ctx.repo.table('support_tickets').where({ public_id: publicId }).first();
  if (!t) throw new AppError('NOT_FOUND', 'Ticket not found', 404);
  await db('support_tickets')
    .where({ id: t.id })
    .update({ status: 'solved', ai_pending: false, last_reply_at: new Date() });
  return getTicket(ctx.repo, publicId);
}

// ---------------- staff side ----------------

export async function adminTickets({ status, handler } = {}) {
  const q = db('support_tickets as t')
    .join('workspaces as w', 'w.id', 't.workspace_id')
    .leftJoin('users as u', 'u.id', 't.user_id')
    .leftJoin('users as a', 'a.id', 't.assigned_to')
    .orderByRaw("FIELD(t.status, 'open', 'waiting', 'solved')")
    .orderBy('t.last_reply_at', 'desc')
    .limit(200)
    .select(
      't.*',
      'w.name as workspace_name',
      'w.public_id as workspace_public_id',
      'u.name as user_name',
      'u.email as user_email',
      'a.name as assignee_name',
    );
  if (status) q.where('t.status', status);
  if (handler) q.where('t.handler', handler);
  return (await q).map((t) => serializeTicket(t));
}

export async function adminTicket(publicId) {
  const t = await db('support_tickets as t')
    .join('workspaces as w', 'w.id', 't.workspace_id')
    .leftJoin('users as u', 'u.id', 't.user_id')
    .leftJoin('users as a', 'a.id', 't.assigned_to')
    .where('t.public_id', publicId)
    .first(
      't.*',
      'w.name as workspace_name',
      'w.public_id as workspace_public_id',
      'u.name as user_name',
      'u.email as user_email',
      'a.name as assignee_name',
    );
  if (!t) throw new AppError('NOT_FOUND', 'Ticket not found', 404);
  return { row: t, ticket: serializeTicket(t, await messagesOf(t.id)) };
}

export async function staffReply(publicId, { body, status }, staffUser) {
  const { row } = await adminTicket(publicId);
  if (body) {
    await db('support_ticket_messages').insert({
      ticket_id: row.id,
      user_id: staffUser.id,
      author: 'staff',
      body,
    });
    if (row.user_email)
      await sendTemplate(
        'support_ticket',
        row.user_email,
        {
          name: row.user_name?.split(' ')[0] || 'there',
          number: row.number,
          subject: row.subject,
          headline: 'We replied to your ticket',
          message: body,
          buttonUrl: `${env.APP_URL}/app/w/${row.workspace_public_id}/help/tickets/${row.public_id}`,
          buttonLabel: 'View and reply',
        },
        { workspaceId: row.workspace_id },
      );
    if (row.user_id)
      await notify({
        userId: row.user_id,
        workspaceId: row.workspace_id,
        type: 'support_reply',
        title: `Support replied: ${row.subject}`,
        body: body.slice(0, 140),
        link: `/app/w/${row.workspace_public_id}/help/tickets/${row.public_id}`,
      });
  }
  await db('support_tickets')
    .where({ id: row.id })
    .update({
      status: status ?? (body ? 'waiting' : row.status),
      last_reply_at: new Date(),
      // A person replying takes the ticket over from the assistant.
      ...(body
        ? { handler: 'team', ai_pending: false, assigned_to: row.assigned_to ?? staffUser.id }
        : {}),
    });
  return (await adminTicket(publicId)).ticket;
}

// ---------------- waitlist ----------------
// One row per workspace and feature in feature_waitlist (shared with the email-reseller waitlist).

export const WAITLIST_FEATURES = { domains: 'Domains & Hosting' };

export async function joinWaitlist({ feature, workspaceId, user, note = null }) {
  if (!WAITLIST_FEATURES[feature]) throw new AppError('NOT_FOUND', 'Unknown feature', 404);
  const existing = await db('feature_waitlist')
    .where({ feature, workspace_id: workspaceId })
    .first();
  if (existing) {
    if (note) await db('feature_waitlist').where({ id: existing.id }).update({ note });
    return { joined: true, already: true };
  }
  await db('feature_waitlist').insert({
    feature,
    workspace_id: workspaceId,
    user_id: user?.id ?? null,
    note,
  });
  if (user?.email)
    await sendTemplate('waitlist_joined', user.email, { feature: WAITLIST_FEATURES[feature] });
  return { joined: true, already: false };
}

export async function onWaitlist(feature, workspaceId) {
  return Boolean(
    await db('feature_waitlist').where({ feature, workspace_id: workspaceId }).first('id'),
  );
}

export async function waitlistEntries(feature) {
  const rows = await db('feature_waitlist as l')
    .join('workspaces as w', 'w.id', 'l.workspace_id')
    .leftJoin('users as u', 'u.id', 'l.user_id')
    .where('l.feature', feature)
    .orderBy('l.id', 'desc')
    .limit(1000)
    .select('u.email', 'u.name', 'l.note', 'l.created_at', 'w.name as workspace');
  const total = await db('feature_waitlist').where({ feature }).count({ n: '*' }).first();
  return { total: Number(total.n), entries: rows };
}
