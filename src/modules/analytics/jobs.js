/**
 * Weekly digest (Phase 11): Monday from 07:00 in the workspace's timezone, owners and admins get the
 * last 7 days by email, at most once every 6 days. Workspaces with no activity that week are skipped.
 */
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { registerJob } from '../../jobs/registry.js';
import { logger } from '../../lib/logger.js';
import { formatMoney } from '../../lib/money.js';
import { sendTemplate } from '../mail/mailer.js';
import { digestSettings, overview, questions, setDigestSettings } from './service.js';

function localParts(now, tz) {
  try {
    const f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
      hour: 'numeric',
      hourCycle: 'h23',
    });
    const parts = Object.fromEntries(f.formatToParts(now).map((p) => [p.type, p.value]));
    return { weekday: parts.weekday, hour: Number(parts.hour) };
  } catch {
    return { weekday: now.toUTCString().slice(0, 3), hour: now.getUTCHours() };
  }
}

export function digestDue(ws, now = new Date()) {
  const s = digestSettings(ws);
  if (!s.weeklyDigest) return false;
  if (s.digestSentAt && now - new Date(s.digestSentAt) < 6 * 86400000) return false;
  const { weekday, hour } = localParts(now, ws.timezone || 'Africa/Lagos');
  return weekday === 'Mon' && hour >= 7;
}

const row = (label, value, note = '') =>
  `<tr><td style="padding:6px 0;color:#374151">${label}</td><td style="padding:6px 0;text-align:right;font-weight:600">${value}</td><td style="padding:6px 0 6px 10px;color:#6b7280;font-size:12px">${note}</td></tr>`;
const ch = (n) => (n ? `${n > 0 ? '▲' : '▼'} ${Math.abs(n)}% vs last week` : '');

export async function sendDigest(ws, now = new Date()) {
  const o = await overview(ws, { range: '7d' });
  const q = await questions(ws, { range: '7d' });
  const k = o.kpis;
  if (!o.revenue.total && !k.conversations.value && !k.leads.value && !k.bookings.value) {
    await setDigestSettings(ws, { digestSentAt: now.toISOString() });
    return 0;
  }
  const html = (s) =>
    String(s).replace(
      /[&<>"]/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
    );
  const details = `<table style="width:100%;border-collapse:collapse;margin:12px 0">${[
    row('Revenue', formatMoney(o.revenue.total, o.currency), ch(o.revenue.change)),
    row('Conversations', k.conversations.value, ch(k.conversations.change)),
    row('Handled fully by AI', `${k.aiResolved.rate}%`),
    row('New contacts', k.leads.value, ch(k.leads.change)),
    row('Bookings', k.bookings.value, ch(k.bookings.change)),
  ].join('')}</table>${
    q.unanswered.length
      ? `<p style="margin:16px 0 6px;font-weight:600">Teach your assistant these (asked but not answered):</p><ul>${q.unanswered
          .slice(0, 5)
          .map((u) => `<li>${html(u.question)}</li>`)
          .join('')}</ul>`
      : ''
  }`;
  const members = await db('workspace_members as m')
    .join('users as u', 'u.id', 'm.user_id')
    .where('m.workspace_id', ws.id)
    .whereIn('m.role', ['owner', 'admin'])
    .whereNotNull('u.email')
    .select('u.email', 'u.name');
  for (const m of members)
    await sendTemplate(
      'weekly_digest',
      m.email,
      {
        name: m.name?.split(' ')[0] || 'there',
        business: ws.name,
        details,
        buttonUrl: `${env.APP_URL}/app/w/${ws.public_id}/analytics`,
        buttonLabel: 'Open analytics',
      },
      { workspaceId: ws.id },
    );
  await setDigestSettings(ws, { digestSentAt: now.toISOString() });
  return members.length;
}

registerJob('analytics.digest', async () => {
  const now = new Date();
  const list = await db('workspaces')
    .whereNull('deleted_at')
    .where({ status: 'active' })
    .select('*');
  for (const ws of list) {
    if (!digestDue(ws, now)) continue;
    try {
      await sendDigest(ws, now);
    } catch (err) {
      logger.warn({ err: err.message, ws: ws.id }, 'weekly digest failed');
    }
  }
});
