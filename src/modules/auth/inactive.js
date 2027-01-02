/**
 * Inactive accounts (D-224).
 *
 * - `isSetUp(userId)`: one of the person's businesses has started: trained its assistant, finished the
 *   setup wizard, added its own products, connected a channel other than the website chat, had a chat,
 *   or paid an invoice. Staff, marketers and invited team members of a started business are never touched.
 * - `runInactive()` (job `auth.inactive.tick`): sends the owner setup reminders on the days in
 *   `security.inactive.remindDays` (counted from sign-up, or from when this shipped for older accounts),
 *   then erases accounts still not set up after `deleteAfterDays` and not signed in for 3 days.
 * - `eraseUser()` deletes a person completely (used by admin "Delete completely" too): every business
 *   they are the only owner of (with its files), their agency, sessions and the user row itself.
 */
import { db } from '../../db/knex.js';
import { getSetting, setSetting, brandName } from '../platform/settings.service.js';
import { registerJob } from '../../jobs/registry.js';
import { logger } from '../../lib/logger.js';
import { env } from '../../config/env.js';
import { sendTemplate } from '../mail/mailer.js';

const DAY = 86_400_000;
const RECENT_LOGIN_MS = 3 * DAY;
const WARNING_MS = 3 * DAY;

/** Settings with defaults. */
export async function inactiveSettings() {
  const s = (await getSetting('security'))?.inactive ?? {};
  let since = s.since ? new Date(s.since) : null;
  if (!since || Number.isNaN(since.getTime())) {
    since = new Date();
    await setSetting('security', { inactive: { since: since.toISOString() } }, null);
  }
  const deleteAfterDays = Number.isFinite(s.deleteAfterDays) ? s.deleteAfterDays : 30;
  const remindDays = (Array.isArray(s.remindDays) ? s.remindDays : [2, 7, 14, 21, 27])
    .map(Number)
    .filter((d) => d > 0 && (!deleteAfterDays || d < deleteAfterDays))
    .sort((a, b) => a - b);
  return { enabled: s.enabled !== false, deleteAfterDays, remindDays, since };
}

const startOf = (user, since) => new Date(Math.max(+new Date(user.created_at), +since));

/** Workspaces this person belongs to (not deleted). */
const workspacesOf = (userId) =>
  db('workspace_members as m')
    .join('workspaces as w', 'w.id', 'm.workspace_id')
    .where('m.user_id', userId)
    .whereNull('w.deleted_at')
    .select('w.id', 'w.onboarding', 'm.role');

/** True when any of the person's businesses has started using the product. */
export async function isSetUp(userId) {
  const wss = await workspacesOf(userId);
  if (!wss.length) return false;
  // Invited team members (not owners) belong to a business someone else runs.
  if (wss.some((w) => w.role !== 'owner')) return true;
  for (const w of wss) {
    let ob;
    try {
      ob = typeof w.onboarding === 'string' ? JSON.parse(w.onboarding) : (w.onboarding ?? {});
    } catch {
      ob = {};
    }
    if ((ob.completed ?? []).includes('wizard') || ob.step === 'done') return true;
  }
  const ids = wss.map((w) => w.id);
  const found = await Promise.all([
    db('kb_sources').whereIn('workspace_id', ids).first('id'),
    db('kb_qa_pairs').whereIn('workspace_id', ids).first('id'),
    db('products')
      .whereIn('workspace_id', ids)
      .where((q) => q.whereNull('external_source').orWhereNot('external_source', 'sample'))
      .first('id'),
    db('channels').whereIn('workspace_id', ids).whereNot('type', 'web').first('id'),
    db('conversations').whereIn('workspace_id', ids).first('id'),
    db('invoices').whereIn('workspace_id', ids).where({ status: 'paid' }).first('id'),
  ]);
  return found.some(Boolean);
}

/** People who are never cleaned up. */
async function exempt(user) {
  if (user.platform_role) return true;
  return Boolean(await db('marketers').where({ user_id: user.id }).first('id'));
}

/**
 * For the dashboard banner: when this account will be deleted if nothing is set up, or null.
 * @returns {Promise<null | { deleteOn: string, daysLeft: number }>}
 */
export async function deletionNotice(user, now = new Date()) {
  const cfg = await inactiveSettings();
  if (!cfg.enabled || !(cfg.deleteAfterDays > 0) || (await exempt(user))) return null;
  if (await isSetUp(user.id)) return null;
  const deleteOn = new Date(+startOf(user, cfg.since) + cfg.deleteAfterDays * DAY);
  const daysLeft = Math.max(1, Math.ceil((+deleteOn - +now) / DAY));
  return { deleteOn: deleteOn.toISOString(), daysLeft };
}

function reminderVars(user, { daysLeft, deleteOn, last, brand }) {
  const first = String(user.name || '').split(/\s+/)[0] || 'there';
  const date = deleteOn.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const when = daysLeft <= 1 ? 'tomorrow' : `in ${daysLeft} days`;
  return {
    name: first,
    brand,
    subject: last
      ? `Last reminder: your ${brand} account will be deleted ${when}`
      : `Finish setting up your ${brand} assistant`,
    headline: last
      ? `Your account will be deleted ${when}`
      : 'Your AI assistant is waiting for you',
    intro: last
      ? `you signed up for ${brand} but haven’t set up your business yet. To keep your account, sign in and set up your assistant before ${date}. It takes about 5 minutes.`
      : `you signed up for ${brand} but haven’t set up your assistant yet. Sign in and tell it about your business (or paste your website), and it will start answering your customers on your website, WhatsApp and more. It takes about 5 minutes.`,
    note: `Accounts that aren’t set up are deleted after ${date} to keep your details safe. Setting up your assistant keeps your account.`,
    deleteOn: date,
    buttonUrl: `${env.APP_URL}/app`,
    buttonLabel: 'Set up my assistant',
  };
}

/** One pass: reminders, then deletions. Returns counts. */
export async function runInactive(now = new Date()) {
  const cfg = await inactiveSettings();
  const out = { reminded: 0, erased: 0 };
  if (!cfg.enabled || (!cfg.remindDays.length && !(cfg.deleteAfterDays > 0))) return out;
  const firstDay = Math.min(...cfg.remindDays, cfg.deleteAfterDays || Infinity);
  const youngest = new Date(+now - firstDay * DAY);
  if (cfg.since > youngest) return out;
  const brand = await brandName();
  const users = await db('users')
    .whereNull('deleted_at')
    .whereNull('platform_role')
    .where('created_at', '<', youngest)
    .orderBy('id')
    .limit(1000)
    .select('*');
  for (const u of users) {
    try {
      if ((await exempt(u)) || (await isSetUp(u.id))) continue;
      const age = (+now - +startOf(u, cfg.since)) / DAY;
      const deleteOn = new Date(+startOf(u, cfg.since) + cfg.deleteAfterDays * DAY);
      if (cfg.deleteAfterDays > 0 && age >= cfg.deleteAfterDays) {
        if (u.last_login_at && +now - +new Date(u.last_login_at) < RECENT_LOGIN_MS) continue;
        // Confirmed addresses get the last warning at least 3 days before anything is deleted.
        const steps = cfg.remindDays.length;
        const warned =
          (u.setup_reminder_step ?? 0) >= steps &&
          u.setup_reminded_at &&
          +now - +new Date(u.setup_reminded_at) >= WARNING_MS;
        if (u.email_verified_at && steps && !warned) {
          if ((u.setup_reminder_step ?? 0) < steps)
            await remind(u, steps, new Date(+now + WARNING_MS));
          continue;
        }
        await eraseUser(u.id);
        out.erased++;
        continue;
      }
      const due = cfg.remindDays.filter((d) => age >= d).length;
      if (due > (u.setup_reminder_step ?? 0)) {
        // Unconfirmed addresses aren't emailed (they may be fake); their step still moves on.
        if (u.email_verified_at) {
          await remind(u, due, deleteOn);
          out.reminded++;
        } else await db('users').where({ id: u.id }).update({ setup_reminder_step: due });
      }
    } catch (err) {
      logger.error({ err, userId: u.id }, 'inactive account check failed');
    }
  }
  if (out.reminded || out.erased) logger.info(out, 'inactive accounts');
  return out;

  async function remind(u, step, deleteOn) {
    const daysLeft = Math.max(1, Math.ceil((+deleteOn - +now) / DAY));
    const last = step >= cfg.remindDays.length;
    await sendTemplate(
      'setup_reminder',
      u.email,
      reminderVars(u, { daysLeft, deleteOn, last, brand }),
    );
    await db('users')
      .where({ id: u.id })
      .update({ setup_reminder_step: step, setup_reminded_at: now });
  }
}

registerJob('auth.inactive.tick', async () => runInactive());

/** What "Delete completely" will remove, for the admin confirmation. */
export async function erasePreview(userId) {
  const wss = await db('workspace_members as m')
    .join('workspaces as w', 'w.id', 'm.workspace_id')
    .where('m.user_id', userId)
    .select('w.id', 'w.public_id', 'w.name', 'w.deleted_at', 'm.role');
  const remove = [];
  const leave = [];
  for (const w of wss) {
    const owners = await db('workspace_members')
      .where({ workspace_id: w.id, role: 'owner' })
      .whereNot({ user_id: userId })
      .count({ n: '*' })
      .first();
    const entry = { id: w.public_id, name: w.name };
    if (w.role === 'owner' && !Number(owners.n)) remove.push({ ...entry, dbId: w.id });
    else leave.push(entry);
  }
  return { remove, leave };
}

async function eraseWorkspace(wsId) {
  const files = await db('files').where({ workspace_id: wsId }).pluck('storage_key');
  // bookings → services is RESTRICT, so bookings go first.
  await db('bookings').where({ workspace_id: wsId }).delete();
  for (const t of ['jobs', 'usage_events', 'usage_counters', 'email_logs', 'audit_logs'])
    await db(t).where({ workspace_id: wsId }).delete();
  await db('workspaces').where({ id: wsId }).delete();
  if (files.length) {
    const { deleteStored } = await import('../../adapters/storage/index.js');
    for (const key of files) await deleteStored(key);
  }
}

/**
 * Delete a person for good: businesses they alone own (and their data and files), agency, sessions,
 * and the user row. Businesses with another owner stay; only the membership goes.
 */
export async function eraseUser(userId) {
  const user = await db('users').where({ id: userId }).first();
  if (!user) return { workspaces: 0 };
  const { remove } = await erasePreview(userId);
  for (const w of remove) await eraseWorkspace(w.dbId);
  await db('agencies').where({ owner_user_id: userId }).delete();
  const own = await db('files')
    .whereNull('workspace_id')
    .where({ created_by: userId })
    .select('id', 'storage_key');
  const { revokeSessions } = await import('./service.js');
  await revokeSessions(userId);
  await db('users').where({ id: userId }).delete();
  if (own.length) {
    const { deleteStored } = await import('../../adapters/storage/index.js');
    await db('files')
      .whereIn(
        'id',
        own.map((f) => f.id),
      )
      .delete();
    for (const f of own) await deleteStored(f.storage_key);
  }
  return { workspaces: remove.length };
}
