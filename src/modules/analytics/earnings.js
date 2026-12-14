/**
 * D-136: the monthly "what we earned you" report. On the 1st (from 09:00 in the workspace's timezone) the
 * owner gets last month in one glance: money that came in through the AI (paid orders that started in a
 * chat, booking deposits), customers it served, leads, bookings, calls answered, reviews answered on
 * Google, hours of typing saved, and what the plan cost, so the return is plain to see.
 *
 * Sent by email to owners and admins, plus one short WhatsApp/SMS to the owner through the platform sender
 * (`sendAlert`, reason `monthly_report`, quiet hours respected). Stored in `earnings_reports`, one row per
 * workspace per month. Months with no activity are stored but not sent.
 */
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { registerJob } from '../../jobs/registry.js';
import { logger } from '../../lib/logger.js';
import { newPublicId } from '../../lib/ids.js';
import { formatMoney } from '../../lib/money.js';
import { getSetting } from '../platform/settings.service.js';
import { sendTemplate } from '../mail/mailer.js';
import { sendAlert } from '../billing/outreach.js';
import { digestSettings } from './service.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** UTC bounds of a YYYY-MM month. */
export function monthBounds(month) {
  if (!MONTH.test(month)) throw new Error(`Bad month ${month}`);
  const [y, m] = month.split('-').map(Number);
  return { from: new Date(Date.UTC(y, m - 1, 1)), to: new Date(Date.UTC(y, m, 1) - 1) };
}

/** The month before `now` in the workspace's timezone, as YYYY-MM. */
export function previousMonth(now = new Date(), tz = 'Africa/Lagos') {
  const { y, m } = local(now, tz);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

function local(now, tz) {
  try {
    const f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      hourCycle: 'h23',
    });
    const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, Number(x.value)]));
    return { y: p.year, m: p.month, d: p.day, h: p.hour };
  } catch {
    return {
      y: now.getUTCFullYear(),
      m: now.getUTCMonth() + 1,
      d: now.getUTCDate(),
      h: now.getUTCHours(),
    };
  }
}

const n = async (q) => Number((await q.count({ n: '*' }).first())?.n ?? 0);

/** Last month's numbers for one workspace. Amounts are minor units in the workspace currency. */
export async function computeEarnings(ws, month) {
  const cfg = (await getSetting('analytics'))?.earnings ?? {};
  const { from, to } = monthBounds(month);
  const currency = ws.currency ?? 'NGN';
  const id = ws.id;
  const between = (q, col = 'created_at') => q.whereBetween(col, [from, to]);

  const orders = await between(
    db('orders').where({ workspace_id: id, payment_status: 'paid', currency }),
    'paid_at',
  ).select('total', 'conversation_id');
  const chatOrders = orders.filter((o) => o.conversation_id);
  const deposits = await between(
    db('payments').where({
      workspace_id: id,
      status: 'succeeded',
      purpose: 'booking_deposit',
      currency,
    }),
    'paid_at',
  ).select('amount');
  const sum = (rows, k) => rows.reduce((s, r) => s + Number(r[k] ?? 0), 0);
  const viaAi = sum(chatOrders, 'total') + sum(deposits, 'amount');

  const conversations = await n(between(db('conversations').where({ workspace_id: id })));
  const aiHandled = await n(
    between(
      db('conversations as c').where('c.workspace_id', id).whereNull('c.handoff_reason'),
      'c.created_at',
    ).whereNotExists(
      db('messages as m').whereRaw('m.conversation_id = c.id').where('m.sender', 'agent'),
    ),
  );
  const aiReplies = await n(between(db('messages').where({ workspace_id: id, sender: 'bot' })));
  const leads = await n(
    between(db('contacts').where({ workspace_id: id }).whereNull('deleted_at')),
  );
  const bookings = await n(
    between(db('bookings').where({ workspace_id: id }).whereNot('status', 'cancelled')),
  );
  const chatBookings = await n(
    between(
      db('bookings')
        .where({ workspace_id: id })
        .whereNot('status', 'cancelled')
        .whereNotNull('conversation_id'),
    ),
  );
  const callsAnswered = await n(
    between(
      db('calls')
        .where({ workspace_id: id, direction: 'inbound' })
        .whereNot('engine', 'simulator')
        .whereIn('engine', ['realtime', 'ivr']),
    ),
  );
  const reviewsAnswered = await n(
    between(db('reviews').where({ workspace_id: id }).whereNotNull('replied_at'), 'replied_at'),
  );
  // While the business was closed: conversations started 20:00-07:59 local time.
  const tz = ws.timezone || 'Africa/Lagos';
  const starts = await between(db('conversations').where({ workspace_id: id })).pluck('created_at');
  const afterHours = starts.filter((d) => {
    const h = local(new Date(d), tz).h;
    return h >= 20 || h < 8;
  }).length;

  const minutes =
    aiReplies * (cfg.minutesPerReply ?? 2) + callsAnswered * (cfg.minutesPerCall ?? 4);
  const paid = await between(
    db('invoices').where({ workspace_id: id, status: 'paid', currency }),
    'paid_at',
  ).select('total');
  const planCost = sum(paid, 'total');

  return {
    month,
    currency,
    earned: viaAi,
    earnedFormatted: formatMoney(viaAi, currency),
    orders: chatOrders.length,
    allOrders: orders.length,
    revenue: sum(orders, 'total') + sum(deposits, 'amount'),
    conversations,
    aiHandled,
    aiRate: conversations ? Math.round((aiHandled / conversations) * 100) : 0,
    aiReplies,
    afterHours,
    leads,
    bookings,
    chatBookings,
    callsAnswered,
    reviewsAnswered,
    hoursSaved: Math.round((minutes / 60) * 10) / 10,
    planCost,
    planCostFormatted: planCost ? formatMoney(planCost, currency) : null,
    roi: planCost && viaAi ? Math.round((viaAi / planCost) * 10) / 10 : null,
  };
}

const isEmpty = (d) => !d.earned && !d.conversations && !d.leads && !d.bookings && !d.callsAnswered;

/** Compute and store (or refresh) a month's report. */
export async function buildReport(ws, month) {
  const data = await computeEarnings(ws, month);
  const existing = await db('earnings_reports').where({ workspace_id: ws.id, month }).first();
  if (existing)
    await db('earnings_reports')
      .where({ id: existing.id })
      .update({ data: JSON.stringify(data) });
  else
    await db('earnings_reports').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      month,
      data: JSON.stringify(data),
    });
  return db('earnings_reports').where({ workspace_id: ws.id, month }).first();
}

export const monthLabel = (month) =>
  new Date(`${month}-15T00:00:00Z`).toLocaleDateString('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

/** The headline, used by the email, the text and the dashboard. */
export function headline(d, business) {
  if (d.earned)
    return `Your AI front desk brought ${business} ${d.earnedFormatted} in ${monthLabel(d.month)}`;
  if (d.conversations)
    return `Your AI front desk served ${d.conversations} customer${d.conversations === 1 ? '' : 's'} for ${business} in ${monthLabel(d.month)}`;
  return `${business} in ${monthLabel(d.month)}`;
}

const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
  );
const row = (label, value) =>
  `<tr><td style="padding:6px 0;color:#374151">${esc(label)}</td><td style="padding:6px 0;text-align:right;font-weight:600">${esc(value)}</td></tr>`;

export function reportLines(d) {
  return [
    d.earned ? ['Money in through the AI', d.earnedFormatted] : null,
    d.orders ? ['Orders that started in a chat', d.orders] : null,
    d.chatBookings ? ['Bookings made in a chat', d.chatBookings] : null,
    ['Customers served', d.conversations],
    d.conversations ? ['Handled fully by AI', `${d.aiRate}%`] : null,
    d.afterHours ? ['Customers served after hours', d.afterHours] : null,
    ['New leads', d.leads],
    d.callsAnswered ? ['Calls answered by AI', d.callsAnswered] : null,
    d.reviewsAnswered ? ['Reviews answered', d.reviewsAnswered] : null,
    d.hoursSaved ? ['Hours of replies saved', d.hoursSaved] : null,
    d.planCostFormatted ? ['Your plan cost', d.planCostFormatted] : null,
  ].filter(Boolean);
}

/** Email owners/admins and text the owner. Returns the channels used. */
export async function sendReport(ws, report) {
  const d = json(report.data);
  const url = `${env.APP_URL}/app/w/${ws.public_id}/analytics`;
  const via = [];
  const details = `<p style="font-size:18px;font-weight:600;margin:12px 0">${esc(headline(d, ws.name))}</p>${
    d.roi && d.roi >= 1
      ? `<p style="margin:0 0 12px;color:#047857">That is ${d.roi}× what you paid for your plan.</p>`
      : ''
  }<table style="width:100%;border-collapse:collapse;margin:12px 0">${reportLines(d)
    .map(([l, v]) => row(l, v))
    .join('')}</table>`;
  const members = await db('workspace_members as m')
    .join('users as u', 'u.id', 'm.user_id')
    .where('m.workspace_id', ws.id)
    .whereIn('m.role', ['owner', 'admin'])
    .whereNotNull('u.email')
    .select('u.email', 'u.name');
  for (const m of members)
    await sendTemplate(
      'monthly_earnings',
      m.email,
      {
        name: m.name?.split(' ')[0] || 'there',
        business: ws.name,
        month: monthLabel(d.month),
        details,
        buttonUrl: url,
        buttonLabel: 'See the details',
      },
      { workspaceId: ws.id },
    );
  if (members.length) via.push('email');
  const summary = [
    d.earned ? `${d.earnedFormatted} in through the AI` : null,
    `${d.conversations} customer${d.conversations === 1 ? '' : 's'} served`,
    d.leads ? `${d.leads} new lead${d.leads === 1 ? '' : 's'}` : null,
    d.callsAnswered ? `${d.callsAnswered} calls answered` : null,
    d.hoursSaved ? `${d.hoursSaved} hours saved` : null,
  ]
    .filter(Boolean)
    .join(', ');
  try {
    const sent = await sendAlert(
      ws,
      'monthly_report',
      { workspace: ws.name, month: monthLabel(d.month), summary, url },
      { issueKey: `earnings:${ws.id}:${d.month}` },
    );
    if (sent?.status === 'sent') via.push(sent.kind);
    else if (sent?.deferred) via.push('text-later');
  } catch (err) {
    logger.warn({ err: err.message, ws: ws.id }, 'monthly report text failed');
  }
  await db('earnings_reports')
    .where({ id: report.id })
    .update({ sent_at: new Date(), sent_via: via.join(',').slice(0, 40) || null });
  return via;
}

/** Due on the 1st–3rd of the month from 09:00 local time, once per month. */
export function reportDue(ws, now = new Date()) {
  const { d, h } = local(now, ws.timezone || 'Africa/Lagos');
  return d <= 3 && (d > 1 || h >= 9);
}

export async function runMonthly(now = new Date()) {
  const cfg = (await getSetting('analytics'))?.earnings ?? {};
  if (cfg.enabled === false) return 0;
  const list = await db('workspaces')
    .whereNull('deleted_at')
    .where({ status: 'active' })
    .select('*');
  let sent = 0;
  for (const ws of list) {
    if (!reportDue(ws, now) || digestSettings(ws).monthlyReport === false) continue;
    const month = previousMonth(now, ws.timezone || 'Africa/Lagos');
    const done = await db('earnings_reports')
      .where({ workspace_id: ws.id, month })
      .whereNotNull('sent_at')
      .first('id');
    if (done) continue;
    try {
      const report = await buildReport(ws, month);
      if (isEmpty(json(report.data))) {
        await db('earnings_reports')
          .where({ id: report.id })
          .update({ sent_at: new Date(), sent_via: 'skipped' });
        continue;
      }
      await sendReport(ws, report);
      sent += 1;
    } catch (err) {
      logger.warn({ err: err.message, ws: ws.id }, 'monthly report failed');
    }
  }
  return sent;
}

registerJob('analytics.earnings', () => runMonthly());

/** For the dashboard: this month so far plus the last stored reports. */
export async function earningsOverview(ws, now = new Date()) {
  const { y, m } = local(now, ws.timezone || 'Africa/Lagos');
  const current = `${y}-${String(m).padStart(2, '0')}`;
  const past = await db('earnings_reports')
    .where({ workspace_id: ws.id })
    .whereNot('month', current)
    .orderBy('month', 'desc')
    .limit(6);
  const soFar = await computeEarnings(ws, current);
  return {
    current: { ...soFar, headline: headline(soFar, ws.name), partial: true },
    reports: past.map((r) => {
      const d = json(r.data);
      return { ...d, headline: headline(d, ws.name), sentAt: r.sent_at, sentVia: r.sent_via };
    }),
    monthlyReport: digestSettings(ws).monthlyReport !== false,
  };
}
