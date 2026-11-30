/** Tasks and reminders (on a contact, a deal or on their own). */
import { db } from '../../db/knex.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { registerJob } from '../../jobs/registry.js';
import { notify } from '../notifications/service.js';
import { logActivity } from './activity.js';

export function tasksQuery(repo) {
  return repo
    .table('tasks')
    .leftJoin('users as a', 'a.id', 'tasks.assignee_id')
    .leftJoin('contacts as c', 'c.id', 'tasks.contact_id')
    .leftJoin('deals as d', 'd.id', 'tasks.deal_id')
    .select(
      'tasks.*',
      'a.public_id as assignee_public_id',
      'a.name as assignee_name',
      'c.public_id as contact_public_id',
      'c.name as contact_name',
      'd.public_id as deal_public_id',
      'd.title as deal_title',
    );
}

export function publicTask(t) {
  return {
    id: t.public_id,
    title: t.title,
    notes: t.notes,
    dueAt: t.due_at,
    remindAt: t.remind_at,
    completedAt: t.completed_at,
    overdue: Boolean(!t.completed_at && t.due_at && new Date(t.due_at) < new Date()),
    assignee: t.assignee_public_id ? { id: t.assignee_public_id, name: t.assignee_name } : null,
    contact: t.contact_public_id ? { id: t.contact_public_id, name: t.contact_name } : null,
    deal: t.deal_public_id ? { id: t.deal_public_id, title: t.deal_title } : null,
    createdAt: t.created_at,
  };
}

export async function listTasks(
  repo,
  userId,
  { status = 'open', mine = false, contactId, dealId, limit = 200 } = {},
) {
  let q = tasksQuery(repo);
  if (status === 'open') q = q.whereNull('tasks.completed_at');
  if (status === 'done') q = q.whereNotNull('tasks.completed_at');
  if (mine) q = q.where('tasks.assignee_id', userId);
  if (contactId) q = q.where('tasks.contact_id', contactId);
  if (dealId) q = q.where('tasks.deal_id', dealId);
  q =
    status === 'done'
      ? q.orderBy('tasks.completed_at', 'desc')
      : q.orderByRaw('tasks.due_at IS NULL, tasks.due_at asc').orderBy('tasks.id', 'desc');
  return (await q.limit(limit)).map(publicTask);
}

async function refs(ctx, input) {
  const out = {};
  const one = async (table, publicId, field, label) => {
    if (publicId === undefined) return;
    if (publicId === null) {
      out[field] = null;
      return;
    }
    const r = await ctx.repo.table(table).where({ public_id: publicId }).first('id');
    if (!r)
      throw new AppError('VALIDATION_FAILED', `Unknown ${label}`, 422, {
        details: { fields: { [label + 'Id']: `Unknown ${label}` } },
      });
    out[field] = r.id;
  };
  await one('contacts', input.contactId, 'contact_id', 'contact');
  await one('deals', input.dealId, 'deal_id', 'deal');
  await one('conversations', input.conversationId, 'conversation_id', 'conversation');
  if (input.assigneeId !== undefined) {
    if (input.assigneeId === null) out.assignee_id = null;
    else {
      const m = await db('users as u')
        .join('workspace_members as wm', 'wm.user_id', 'u.id')
        .where({ 'wm.workspace_id': ctx.workspace.id, 'u.public_id': input.assigneeId })
        .first('u.id');
      if (!m)
        throw new AppError('VALIDATION_FAILED', 'Choose a teammate', 422, {
          details: { fields: { assigneeId: 'Not a teammate' } },
        });
      out.assignee_id = m.id;
    }
  }
  return out;
}

export async function getTask(repo, publicId) {
  const t = await tasksQuery(repo).where('tasks.public_id', publicId).first();
  if (!t) throw notFound('Task');
  return t;
}

export async function createTask(ctx, input) {
  const id = newPublicId();
  const r = await refs(ctx, input);
  await ctx.repo.insert('tasks', {
    public_id: id,
    title: input.title,
    notes: input.notes ?? null,
    due_at: input.dueAt ? new Date(input.dueAt) : null,
    remind_at: input.remindAt ? new Date(input.remindAt) : null,
    created_by: ctx.user.id,
    assignee_id: ctx.user.id,
    ...r,
  });
  const t = await getTask(ctx.repo, id);
  if (t.contact_id)
    await logActivity({
      workspaceId: ctx.workspace.id,
      contactId: t.contact_id,
      dealId: t.deal_id,
      userId: ctx.user.id,
      type: 'task_created',
      summary: `Task: ${t.title}`,
    });
  return t;
}

export async function updateTask(ctx, t, patch) {
  const row = { ...(await refs(ctx, patch)) };
  if (patch.title) row.title = patch.title;
  if (patch.notes !== undefined) row.notes = patch.notes || null;
  if (patch.dueAt !== undefined) row.due_at = patch.dueAt ? new Date(patch.dueAt) : null;
  if (patch.remindAt !== undefined) {
    row.remind_at = patch.remindAt ? new Date(patch.remindAt) : null;
    row.reminded_at = null;
  }
  if (patch.completed !== undefined) row.completed_at = patch.completed ? new Date() : null;
  if (Object.keys(row).length) await ctx.repo.table('tasks').where({ id: t.id }).update(row);
  if (patch.completed && !t.completed_at && t.contact_id)
    await logActivity({
      workspaceId: ctx.workspace.id,
      contactId: t.contact_id,
      dealId: t.deal_id,
      userId: ctx.user.id,
      type: 'task_done',
      summary: `Completed: ${t.title}`,
    });
  return getTask(ctx.repo, t.public_id);
}

/** Send due reminders (scheduled every minute). */
export async function sendReminders(now = new Date()) {
  const due = await db('tasks')
    .whereNull('completed_at')
    .whereNull('reminded_at')
    .whereNotNull('remind_at')
    .where('remind_at', '<=', now)
    .limit(200);
  for (const t of due) {
    await db('tasks').where({ id: t.id }).update({ reminded_at: now });
    const userId = t.assignee_id ?? t.created_by;
    if (!userId) continue;
    const ws = await db('workspaces').where({ id: t.workspace_id }).first('public_id');
    await notify({
      userId,
      workspaceId: t.workspace_id,
      type: 'task_reminder',
      title: `Reminder: ${t.title}`,
      body: t.due_at
        ? `Due ${new Date(t.due_at).toISOString().slice(0, 16).replace('T', ' ')} UTC`
        : null,
      link: `/app/w/${ws.public_id}/tasks`,
    });
  }
  return due.length;
}
registerJob('crm.reminders', async () => {
  await sendReminders();
});
