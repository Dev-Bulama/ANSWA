import { db } from '../../db/knex.js';
import { newPublicId } from '../../lib/ids.js';
import { emitToUser } from '../../realtime/io.js';

/**
 * Create an in-app notification and push it over Socket.IO. Email/SMS/push
 * delivery per notification_prefs is added in Phase 4.
 */
export async function notify({
  userId,
  workspaceId = null,
  type,
  title,
  body = null,
  link = null,
  data = null,
}) {
  const row = {
    public_id: newPublicId(),
    user_id: userId,
    workspace_id: workspaceId,
    type,
    title,
    body,
    link,
    data: data ? JSON.stringify(data) : null,
  };
  await db('notifications').insert(row);
  emitToUser(userId, 'notification', toPublic({ ...row, created_at: new Date(), read_at: null }));
  return row.public_id;
}

/** Notify every member of a workspace with one of the given roles. */
export async function notifyWorkspace(workspaceId, roles, payload) {
  const users = await db('workspace_members')
    .where({ workspace_id: workspaceId })
    .whereIn('role', roles)
    .pluck('user_id');
  for (const userId of users) await notify({ ...payload, userId, workspaceId });
}

export function toPublic(n) {
  return {
    id: n.public_id,
    type: n.type,
    title: n.title,
    body: n.body,
    link: n.link,
    data: typeof n.data === 'string' ? JSON.parse(n.data) : n.data,
    readAt: n.read_at,
    createdAt: n.created_at,
  };
}

export async function list(repo, userId, { unreadOnly = false, limit = 30 } = {}) {
  const q = repo
    .table('notifications')
    .where({ user_id: userId })
    .orderBy('created_at', 'desc')
    .limit(limit);
  if (unreadOnly) q.whereNull('read_at');
  const [rows, unread] = await Promise.all([
    q,
    repo
      .table('notifications')
      .where({ user_id: userId })
      .whereNull('read_at')
      .count({ n: '*' })
      .first(),
  ]);
  return { notifications: rows.map(toPublic), unread: Number(unread.n) };
}

export function markRead(repo, userId, publicId) {
  const q = repo.table('notifications').where({ user_id: userId }).whereNull('read_at');
  if (publicId) q.where({ public_id: publicId });
  return q.update({ read_at: new Date() });
}

/** Alert every platform staff member with owner/admin role (in-app + email). */
export async function notifyStaff({ type, title, body, link }) {
  const staff = await db('users')
    .whereIn('platform_role', ['owner', 'admin'])
    .where({ status: 'active' })
    .whereNull('deleted_at');
  for (const u of staff) {
    await notify({ userId: u.id, workspaceId: null, type, title, body, link });
  }
  const { sendTemplate } = await import('../mail/mailer.js');
  for (const u of staff)
    await sendTemplate('admin_alert', u.email, { name: u.name, title, body: body ?? '' });
}
