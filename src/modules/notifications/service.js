import { db } from '../../db/knex.js';
import { newPublicId } from '../../lib/ids.js';
import { emitToUser } from '../../realtime/io.js';
import { env } from '../../config/env.js';
import { registerJob } from '../../jobs/registry.js';

/**
 * Notification events users can tune (Settings → Notifications). Channels:
 * in-app (always available), email and browser push. Unknown types fall back
 * to in-app only.
 */
export const EVENTS = [
  { key: 'handoff', label: 'A customer needs a person', defaults: ['in_app', 'email', 'push'] },
  { key: 'assigned', label: 'A conversation is assigned to you', defaults: ['in_app', 'push'] },
  { key: 'mention', label: 'A teammate @mentions you', defaults: ['in_app', 'email', 'push'] },
  { key: 'new_lead', label: 'A new lead shares their details', defaults: ['in_app'] },
  { key: 'task_reminder', label: 'Task reminders', defaults: ['in_app', 'email', 'push'] },
  {
    key: 'funding_deadline',
    label: 'A grant deadline is close (NGOs)',
    defaults: ['in_app', 'email'],
  },
  {
    key: 'campaign',
    label: 'A campaign was paused (bounces, spam reports or monthly email allowance)',
    defaults: ['in_app', 'email'],
  },
  {
    key: 'sms_agent',
    label: 'Large SMS sends: progress, pauses and finish',
    defaults: ['in_app', 'email'],
  },
  {
    key: 'funding_outreach',
    label: 'A funder replied, or an email to a funder is ready to send (NGOs)',
    defaults: ['in_app', 'email'],
  },
  { key: 'snooze_ended', label: 'A snoozed conversation comes back', defaults: ['in_app'] },
  {
    key: 'low_rating',
    label: 'A customer rates a chat 1 or 2 stars',
    defaults: ['in_app', 'email', 'push'],
  },
  {
    key: 'form_submitted',
    label: 'A customer fills in a chat form',
    defaults: ['in_app', 'email', 'push'],
  },
  { key: 'deal_won', label: 'A deal is won', defaults: ['in_app'] },
  { key: 'webhook_disabled', label: 'A webhook keeps failing', defaults: ['in_app', 'email'] },
  { key: 'kb.faqs', label: 'New AI FAQ suggestions for your assistant', defaults: ['in_app'] },
  { key: 'order_new', label: 'A new order is placed', defaults: ['in_app', 'email', 'push'] },
  {
    key: 'document_update',
    label: 'A customer opens, accepts, declines or pays a quote or invoice',
    defaults: ['in_app', 'push'],
  },
  {
    key: 'order_paid',
    label: 'A customer pays (an order or a booking deposit)',
    defaults: ['in_app', 'push'],
  },
  {
    key: 'transfer_claimed',
    label: 'A customer says they paid by bank transfer (check and confirm)',
    defaults: ['in_app', 'email', 'push'],
  },
  { key: 'booking_new', label: 'A new booking is made', defaults: ['in_app', 'email', 'push'] },
  {
    key: 'booking_cancelled',
    label: 'A booking is cancelled or rescheduled',
    defaults: ['in_app', 'email'],
  },
  { key: 'campaign_sent', label: 'A campaign finishes sending', defaults: ['in_app', 'email'] },
  { key: 'billing', label: 'Billing: payments, renewals and plan changes', defaults: ['in_app'] },
  {
    key: 'review_new',
    label: 'A customer leaves feedback or a review',
    defaults: ['in_app', 'push'],
  },
  {
    key: 'site_alert',
    label: 'Your website goes down, or an SSL certificate or domain is about to expire',
    defaults: ['in_app', 'email', 'push'],
  },
  {
    key: 'email_received',
    label: 'A new email arrives (or the AI drafts a reply for you to approve)',
    defaults: ['in_app', 'push'],
  },
  {
    key: 'email_ready',
    label: 'Business email setup and sending alerts (DNS ready, sending paused)',
    defaults: ['in_app', 'email'],
  },
  {
    key: 'site_report',
    label: 'A scheduled SEO or security scan finds new problems',
    defaults: ['in_app', 'email'],
  },
  {
    key: 'call_summary',
    label: 'A call to your AI receptionist ends (summary)',
    defaults: ['in_app', 'email', 'push'],
  },
  {
    key: 'new_lead_form',
    label: 'A lead comes in from a form or ad',
    defaults: ['in_app', 'push'],
  },
  {
    key: 'keys_trial',
    label: 'Your free trial of the built-in AI is ending',
    defaults: ['in_app', 'email'],
  },
  {
    key: 'whatsapp_status',
    label: 'Your WhatsApp number goes live or reaches its monthly message limit',
    defaults: ['in_app', 'email'],
  },
  {
    key: 'growth_lead',
    label: 'A business your Growth Agent wrote to replies or clicks your link',
    defaults: ['in_app', 'email', 'push'],
  },
  {
    key: 'restock',
    label: 'Customers are waiting for an out-of-stock product',
    defaults: ['in_app'],
  },
];
export const CHANNELS = ['in_app', 'email', 'push'];

/** Effective prefs for a user in a workspace: stored overrides on top of defaults. */
export async function prefsFor(userId, workspaceId) {
  const rows = await db('notification_prefs')
    .where({ user_id: userId })
    .where((q) =>
      workspaceId ? q.where('workspace_id', workspaceId) : q.whereNull('workspace_id'),
    );
  const out = {};
  for (const e of EVENTS) {
    out[e.key] = {};
    for (const ch of CHANNELS) {
      const r = rows.find((x) => x.event === e.key && x.channel === ch);
      out[e.key][ch] = r ? Boolean(r.enabled) : e.defaults.includes(ch);
    }
  }
  return out;
}

export async function setPrefs(userId, workspaceId, prefs) {
  for (const [event, chans] of Object.entries(prefs)) {
    if (!EVENTS.some((e) => e.key === event)) continue;
    for (const [channel, enabled] of Object.entries(chans)) {
      if (!CHANNELS.includes(channel)) continue;
      await db.raw(
        'INSERT INTO notification_prefs (user_id, workspace_id, event, channel, enabled) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE enabled = VALUES(enabled)',
        [userId, workspaceId, event, channel, Boolean(enabled)],
      );
    }
  }
}

/**
 * Notify one user: in-app row + Socket.IO, then email/push per their prefs.
 * Email is de-duplicated per user/type/link for 10 minutes.
 */
export async function notify({
  userId,
  workspaceId = null,
  type,
  title,
  body = null,
  link = null,
  data = null,
  urgent = false,
}) {
  const known = EVENTS.find((e) => e.key === type);
  const prefs = known
    ? (await prefsFor(userId, workspaceId))[type]
    : { in_app: true, email: false, push: false };
  const row = {
    public_id: newPublicId(),
    user_id: userId,
    workspace_id: workspaceId,
    type,
    title: String(title).slice(0, 255),
    body,
    link,
    data: data ? JSON.stringify(data) : null,
  };
  if (prefs.in_app) {
    await db('notifications').insert(row);
    emitToUser(userId, 'notification', toPublic({ ...row, created_at: new Date(), read_at: null }));
  }
  if (prefs.email || prefs.push) {
    const { enqueue } = await import('../../jobs/queue.js');
    const bucket = Math.floor(Date.now() / 600_000);
    if (prefs.email)
      await enqueue(
        'notify.email',
        { userId, title: row.title, body, link },
        {
          queue: 'email',
          workspaceId,
          uniqueKey: `nmail:${userId}:${type}:${link ?? ''}:${bucket}`.slice(0, 191),
          maxAttempts: 3,
        },
      );
    if (prefs.push)
      await enqueue(
        'notify.push',
        { userId, title: row.title, body, link, tag: `${type}:${link ?? ''}`, urgent },
        { workspaceId, maxAttempts: 2 },
      );
  }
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

// ---- delivery jobs ----
registerJob('notify.email', async ({ userId, title, body, link }) => {
  const u = await db('users').where({ id: userId }).whereNull('deleted_at').first('email', 'name');
  if (!u) return;
  const { sendTemplate } = await import('../mail/mailer.js');
  await sendTemplate('notification', u.email, {
    name: u.name.split(' ')[0],
    title,
    body: body ?? '',
    buttonUrl: link ? `${env.APP_URL}${link}` : `${env.APP_URL}/app`,
    buttonLabel: 'Open',
  });
});
registerJob('notify.push', async ({ userId, title, body, link, tag, urgent = false }) => {
  const { sendPush } = await import('../../adapters/push/index.js');
  const subs = await db('push_subscriptions').where({ user_id: userId });
  for (const s of subs) {
    const r = await sendPush(
      { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
      // Urgent (a customer just paid): delivered right away, stays on screen, vibrates.
      {
        title,
        body: body ?? '',
        url: link ?? '/app',
        tag,
        ...(urgent ? { urgent, urgency: 'high' } : {}),
      },
    );
    if (r.gone) await db('push_subscriptions').where({ id: s.id }).delete();
    else if (r.ok)
      await db('push_subscriptions').where({ id: s.id }).update({ last_used_at: new Date() });
  }
});
