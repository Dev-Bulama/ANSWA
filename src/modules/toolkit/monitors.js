/**
 * Uptime monitoring (Phase 9).
 *   http     status must be < 400 (and under the response-time threshold when one is set)
 *   keyword  page must contain / must not contain a word
 *   ssl      certificate valid; warnings 30/14/7/1 days before expiry
 *   domain   registration expiry via RDAP; same warnings
 *   widget   our chat widget is still on the homepage (created automatically, not counted)
 *
 * A failing check is retried `retries` times (30 s apart) before the monitor goes down, so a single
 * blip doesn't page anyone. Down → incident + alerts (team notification, email/SMS/WhatsApp to
 * escalation contacts, webhook `monitor.down`); up again → incident resolved + `monitor.up`.
 * Raw checks are kept 7 days; hourly rollups 90 days.
 */
import { db } from '../../db/knex.js';
import { logger } from '../../lib/logger.js';
import { newPublicId } from '../../lib/ids.js';
import { AppError } from '../../lib/errors.js';
import { getSetting } from '../platform/settings.service.js';
import { webDriver, withSiteDriver } from '../../adapters/web/index.js';
import { registerJob } from '../../jobs/registry.js';
import { enqueue } from '../../jobs/queue.js';
import { emit, on } from '../../lib/events.js';
import { notifyWorkspace } from '../notifications/service.js';
import { sendTemplate } from '../mail/mailer.js';
import { senders } from '../billing/outreach.js';
import { mailDomain } from './sites.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const DAY = 86400_000;

export const MONITOR_TYPES = ['http', 'keyword', 'ssl', 'domain', 'widget'];

export const defaultAlerts = () => ({
  team: true,
  email: true,
  sms: false,
  whatsapp: false,
  webhook: true,
  contacts: [],
  escalateAfterMin: 15,
});

export function serializeMonitor(m, stats = null) {
  return {
    id: m.public_id,
    name: m.name,
    type: m.type,
    url: m.url,
    keyword: m.keyword,
    keywordMode: m.keyword_mode,
    intervalS: m.interval_s,
    retries: m.retries,
    thresholdMs: m.threshold_ms,
    state: m.state,
    lastCheckedAt: m.last_checked_at,
    lastStatus: m.last_status,
    lastMs: m.last_ms,
    lastError: m.last_error,
    expiresAt: m.expires_at,
    alerts: { ...defaultAlerts(), ...(json(m.alerts) ?? {}) },
    ...(stats ? { stats } : {}),
  };
}

// ---------------------------------------------------------------- checks

async function httpGet(m, cfg) {
  const started = Date.now();
  try {
    const r = await webDriver().fetch(m.url, {
      headers: { 'user-agent': cfg.userAgent, 'cache-control': 'no-cache' },
      timeoutMs: m.timeout_ms,
      maxBytes: m.type === 'http' ? 256 * 1024 : 3_000_000,
    });
    return { status: r.status, ms: r.timingMs ?? Date.now() - started, text: r.text };
  } catch (err) {
    return { status: null, ms: Date.now() - started, error: err.message };
  }
}

/** One check. Returns { ok, status, ms, error, expiresAt? }. */
export async function checkOnce(m, ws) {
  const cfg = await getSetting('toolkit');
  if (m.type === 'http' || m.type === 'keyword' || m.type === 'widget') {
    const r = await httpGet(m, cfg);
    if (r.error) return { ok: false, status: null, ms: r.ms, error: r.error };
    if (r.status >= 400)
      return { ok: false, status: r.status, ms: r.ms, error: `Answered ${r.status}` };
    if (m.type === 'http' && m.threshold_ms && r.ms > m.threshold_ms)
      return {
        ok: false,
        status: r.status,
        ms: r.ms,
        error: `Slow: ${r.ms} ms (limit ${m.threshold_ms} ms)`,
      };
    if (m.type === 'keyword') {
      const has = r
        .text()
        .toLowerCase()
        .includes(String(m.keyword ?? '').toLowerCase());
      const want = m.keyword_mode !== 'absent';
      if (has !== want)
        return {
          ok: false,
          status: r.status,
          ms: r.ms,
          error: want
            ? `“${m.keyword}” is missing from the page`
            : `“${m.keyword}” appeared on the page`,
        };
    }
    if (m.type === 'widget') {
      const keys = await db('bots')
        .where({ workspace_id: ws.id })
        .whereNull('deleted_at')
        .pluck('public_id');
      const html = r.text();
      if (!keys.some((k) => html.includes(k)))
        return {
          ok: false,
          status: r.status,
          ms: r.ms,
          error: 'The chat widget is missing from this page',
        };
    }
    return { ok: true, status: r.status, ms: r.ms, error: null };
  }
  if (m.type === 'ssl') {
    const host = new URL(m.url).hostname;
    const started = Date.now();
    try {
      const t = await webDriver().tls(host);
      const ms = Date.now() - started;
      const left = t.validTo ? Math.floor((t.validTo - Date.now()) / DAY) : null;
      if (!t.authorized)
        return {
          ok: false,
          status: null,
          ms,
          error: `Certificate problem: ${t.error ?? 'not trusted'}`,
          expiresAt: t.validTo,
        };
      if (left != null && left < 0)
        return {
          ok: false,
          status: null,
          ms,
          error: 'The certificate has expired',
          expiresAt: t.validTo,
        };
      return { ok: true, status: null, ms, error: null, expiresAt: t.validTo };
    } catch (err) {
      return { ok: false, status: null, ms: Date.now() - started, error: err.message };
    }
  }
  if (m.type === 'domain') {
    const started = Date.now();
    try {
      const r = await webDriver().rdap(mailDomain(new URL(m.url).hostname), cfg);
      const ms = Date.now() - started;
      if (!r.found)
        return { ok: false, status: null, ms, error: 'The domain registration wasn’t found' };
      if (r.expiresAt && r.expiresAt < new Date())
        return {
          ok: false,
          status: null,
          ms,
          error: 'The domain registration has expired',
          expiresAt: r.expiresAt,
        };
      return { ok: true, status: null, ms, error: null, expiresAt: r.expiresAt };
    } catch (err) {
      // RDAP outages shouldn't mark a domain down: report as ok, keep the previous expiry.
      return { ok: true, status: null, ms: Date.now() - started, error: null, soft: err.message };
    }
  }
  throw new AppError('BAD_TYPE', 'Unknown monitor type', 400);
}

// ---------------------------------------------------------------- recording

async function record(m, r, at) {
  await db('monitor_checks').insert({
    workspace_id: m.workspace_id,
    monitor_id: m.id,
    ok: r.ok,
    status_code: r.status ?? null,
    response_ms: r.ms != null ? Math.min(Math.round(r.ms), 4_000_000) : null,
    error: r.error ? String(r.error).slice(0, 300) : null,
    checked_at: at,
  });
  const hour = new Date(Math.floor(at.getTime() / 3600_000) * 3600_000);
  const ms = Math.round(r.ms ?? 0);
  await db.raw(
    `INSERT INTO monitor_rollups (workspace_id, monitor_id, hour, checks, ok_checks, total_ms, max_ms)
     VALUES (?, ?, ?, 1, ?, ?, ?)
     ON DUPLICATE KEY UPDATE checks = checks + 1, ok_checks = ok_checks + VALUES(ok_checks),
       total_ms = total_ms + VALUES(total_ms), max_ms = GREATEST(max_ms, VALUES(max_ms))`,
    [m.workspace_id, m.id, hour, r.ok ? 1 : 0, ms, ms],
  );
}

/** Run a check and move the state machine. Returns the updated monitor. */
export async function runCheck(monitorId, { now = new Date(), retry = false } = {}) {
  const m = await db('monitors').where({ id: monitorId }).first();
  if (!m || m.state === 'paused') return m;
  const ws = await db('workspaces').where({ id: m.workspace_id }).whereNull('deleted_at').first();
  if (!ws) return m;
  const cfg = await getSetting('toolkit');
  const site = await db('toolkit_sites').where({ id: m.site_id }).first();
  const r = await withSiteDriver(site, () => checkOnce(m, ws));
  await record(m, r, now);
  const upd = {
    last_checked_at: now,
    last_status: r.status ?? null,
    last_ms: r.ms != null ? Math.round(r.ms) : null,
    last_error: r.error ? String(r.error).slice(0, 300) : null,
    next_check_at: new Date(now.getTime() + m.interval_s * 1000),
    updated_at: now,
  };
  if (r.expiresAt) upd.expires_at = r.expiresAt;
  if (r.ok) {
    upd.fail_count = 0;
    upd.state = 'up';
  } else {
    upd.fail_count = Math.min(255, m.fail_count + 1);
    if (m.state !== 'down' && upd.fail_count <= m.retries) {
      // Not down yet: try again soon before alerting.
      upd.next_check_at = new Date(now.getTime() + cfg.retrySeconds * 1000);
      await enqueue(
        'toolkit.monitor.check',
        { monitorId: m.id, retry: true },
        {
          runAt: upd.next_check_at,
          uniqueKey: `mon:${m.id}:retry:${upd.fail_count}:${Math.floor(now.getTime() / 1000)}`,
          workspaceId: m.workspace_id,
          maxAttempts: 1,
        },
      );
    } else upd.state = 'down';
  }
  await db('monitors').where({ id: m.id }).update(upd);
  const fresh = { ...m, ...upd };
  if (m.state !== 'down' && fresh.state === 'down') await wentDown(fresh, ws, now);
  if (m.state === 'down' && fresh.state === 'up') await cameBack(fresh, ws, now);
  if (r.expiresAt && ['ssl', 'domain'].includes(m.type)) await expiryWarning(fresh, ws, cfg, now);
  void retry;
  return fresh;
}

// ---------------------------------------------------------------- incidents + alerts

const label = (m) => `${m.name} (${m.url.replace(/^https?:\/\//, '').replace(/\/$/, '')})`;

async function alertAll(m, ws, { kind, title, body, incident }) {
  const a = { ...defaultAlerts(), ...(json(m.alerts) ?? {}) };
  const sent = [];
  const link = `/app/w/${ws.public_id}/toolkit/monitors/${m.public_id}`;
  if (a.team) {
    await notifyWorkspace(ws.id, ['owner', 'admin'], {
      type: 'site_alert',
      title,
      body,
      link,
      urgent: kind === 'down',
    });
    sent.push('team');
  }
  const contacts = (a.contacts ?? []).filter(Boolean);
  if (a.email)
    for (const c of contacts.filter((c) => c.email)) {
      try {
        await sendTemplate('monitor_alert', c.email, {
          name: c.name || '',
          title,
          body,
          site: label(m),
        });
        sent.push(`email:${c.email}`);
      } catch (err) {
        logger.warn({ err: err.message }, 'monitor alert email failed');
      }
    }
  if (a.sms || a.whatsapp) {
    const s = await senders();
    const text = `${title}. ${body}`.slice(0, 300);
    for (const c of contacts.filter((c) => c.phone)) {
      for (const [k, driver] of [
        ['whatsapp', a.whatsapp && s.whatsapp],
        ['sms', a.sms && s.sms],
      ]) {
        if (!driver) continue;
        try {
          await driver.send(
            k === 'whatsapp'
              ? {
                  to: c.phone,
                  text,
                  template: {
                    name: 'monitor_alert',
                    language: 'en',
                    components: [
                      {
                        type: 'body',
                        parameters: [
                          { type: 'text', text: label(m) },
                          { type: 'text', text: body.slice(0, 200) },
                        ],
                      },
                    ],
                  },
                }
              : { to: c.phone, text },
          );
          sent.push(`${k}:${c.phone}`);
          break; // WhatsApp delivered → skip SMS for this person
        } catch (err) {
          logger.warn({ err: err.message, kind: k }, 'monitor alert text failed');
        }
      }
    }
  }
  if (a.webhook)
    await emit(
      kind === 'down' ? 'monitor.down' : kind === 'up' ? 'monitor.up' : 'monitor.expiring',
      {
        workspaceId: ws.id,
        monitorId: m.id,
        incidentId: incident?.id ?? null,
      },
    );
  return sent;
}

async function wentDown(m, ws, now) {
  const public_id = newPublicId();
  const [id] = await db('incidents').insert({
    public_id,
    workspace_id: m.workspace_id,
    monitor_id: m.id,
    started_at: now,
    cause: m.last_error,
  });
  const incident = await db('incidents').where({ id }).first();
  const sent = await alertAll(m, ws, {
    kind: 'down',
    title: `${m.name} is down`,
    body: `${label(m)}: ${m.last_error ?? 'not responding'}.`,
    incident,
  });
  await db('incidents')
    .where({ id })
    .update({ alerts: JSON.stringify([{ at: now, kind: 'down', sent }]) });
  const a = { ...defaultAlerts(), ...(json(m.alerts) ?? {}) };
  if ((a.contacts ?? []).length && a.escalateAfterMin > 0)
    await enqueue(
      'toolkit.incident.escalate',
      { incidentId: id },
      {
        runAt: new Date(now.getTime() + a.escalateAfterMin * 60_000),
        uniqueKey: `inc:${id}:escalate`,
        workspaceId: m.workspace_id,
      },
    );
}

async function cameBack(m, ws, now) {
  const inc = await db('incidents')
    .where({ monitor_id: m.id })
    .whereNull('resolved_at')
    .orderBy('id', 'desc')
    .first();
  if (!inc) return;
  await db('incidents').where({ id: inc.id }).update({ resolved_at: now });
  const mins = Math.max(1, Math.round((now - new Date(inc.started_at)) / 60_000));
  const sent = await alertAll(m, ws, {
    kind: 'up',
    title: `${m.name} is back up`,
    body: `${label(m)} is working again after ${mins} minute${mins === 1 ? '' : 's'} of downtime.`,
    incident: inc,
  });
  const log = json(inc.alerts) ?? [];
  await db('incidents')
    .where({ id: inc.id })
    .update({ alerts: JSON.stringify([...log, { at: now, kind: 'up', sent }]) });
}

/** Still down after N minutes: tell the escalation contacts again, by every channel they have. */
registerJob('toolkit.incident.escalate', async ({ incidentId }) => {
  const inc = await db('incidents').where({ id: incidentId }).first();
  if (!inc || inc.resolved_at || inc.escalated_at) return;
  const m = await db('monitors').where({ id: inc.monitor_id }).first();
  const ws = m && (await db('workspaces').where({ id: m.workspace_id }).first());
  if (!m || !ws || m.state !== 'down') return;
  const mins = Math.round((Date.now() - new Date(inc.started_at)) / 60_000);
  const a = { ...defaultAlerts(), ...(json(m.alerts) ?? {}) };
  const sent = await alertAll(
    {
      ...m,
      alerts: JSON.stringify({ ...a, email: true, sms: true, whatsapp: true, webhook: false }),
    },
    ws,
    {
      kind: 'escalate',
      title: `Still down: ${m.name}`,
      body: `${label(m)} has been down for ${mins} minutes: ${m.last_error ?? 'not responding'}.`,
      incident: inc,
    },
  );
  const log = json(inc.alerts) ?? [];
  await db('incidents')
    .where({ id: inc.id })
    .update({
      escalated_at: new Date(),
      alerts: JSON.stringify([...log, { at: new Date(), kind: 'escalate', sent }]),
    });
});

async function expiryWarning(m, ws, cfg, now) {
  const days = Math.floor((new Date(m.expires_at) - now) / DAY);
  const steps = [...cfg.expiryWarnDays].sort((a, b) => a - b);
  const step = steps.find((d) => days <= d);
  if (step == null || days < 0) {
    if (m.warned_days != null && days > Math.max(...steps))
      await db('monitors').where({ id: m.id }).update({ warned_days: null });
    return;
  }
  if (m.warned_days != null && m.warned_days <= step) return;
  await db('monitors').where({ id: m.id }).update({ warned_days: step });
  const what = m.type === 'ssl' ? 'SSL certificate' : 'domain registration';
  await alertAll(m, ws, {
    kind: 'expiring',
    title: `${m.type === 'ssl' ? 'SSL certificate' : 'Domain'} expires in ${days} day${days === 1 ? '' : 's'}`,
    body: `The ${what} for ${new URL(m.url).hostname} expires on ${new Date(m.expires_at).toDateString()}. ${m.type === 'ssl' ? 'Most hosts renew automatically: check auto-renew is on in your hosting panel.' : 'Renew it with your registrar so your website and email keep working.'}`,
  });
}

// ---------------------------------------------------------------- stats

export async function uptimeStats(monitorIds, now = new Date()) {
  if (!monitorIds.length) return {};
  const since = new Date(now.getTime() - 90 * DAY);
  const rows = await db('monitor_rollups')
    .whereIn('monitor_id', monitorIds)
    .where('hour', '>=', since)
    .select('monitor_id', 'hour', 'checks', 'ok_checks', 'total_ms');
  const out = {};
  for (const id of monitorIds) {
    const mine = rows.filter((r) => r.monitor_id === id);
    const pct = (days) => {
      const from = now.getTime() - days * DAY;
      const r = mine.filter((x) => new Date(x.hour).getTime() >= from);
      const c = r.reduce((s, x) => s + x.checks, 0);
      return c ? Math.round((r.reduce((s, x) => s + x.ok_checks, 0) / c) * 10000) / 100 : null;
    };
    const day = mine.filter((x) => new Date(x.hour).getTime() >= now.getTime() - DAY);
    const c = day.reduce((s, x) => s + x.checks, 0);
    out[id] = {
      uptime: { d1: pct(1), d7: pct(7), d30: pct(30), d90: pct(90) },
      avgMs24h: c ? Math.round(day.reduce((s, x) => s + x.total_ms, 0) / c) : null,
    };
  }
  return out;
}

/** Response-time series: hourly averages for `days`. */
export async function responseSeries(monitorId, days = 7, now = new Date()) {
  const rows = await db('monitor_rollups')
    .where({ monitor_id: monitorId })
    .where('hour', '>=', new Date(now.getTime() - days * DAY))
    .orderBy('hour');
  return rows.map((r) => ({
    at: r.hour,
    avgMs: r.checks ? Math.round(r.total_ms / r.checks) : null,
    uptime: r.checks ? Math.round((r.ok_checks / r.checks) * 1000) / 10 : null,
  }));
}

/** Daily bars for status pages (90 days): 'up' | 'partial' | 'down' | null. */
export async function dailyBars(monitorId, days = 90, now = new Date()) {
  const rows = await db('monitor_rollups')
    .where({ monitor_id: monitorId })
    .where('hour', '>=', new Date(now.getTime() - days * DAY))
    .select('hour', 'checks', 'ok_checks');
  const byDay = new Map();
  for (const r of rows) {
    const d = new Date(r.hour).toISOString().slice(0, 10);
    const v = byDay.get(d) ?? { c: 0, ok: 0 };
    v.c += r.checks;
    v.ok += r.ok_checks;
    byDay.set(d, v);
  }
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getTime() - i * DAY).toISOString().slice(0, 10);
    const v = byDay.get(d);
    const pct = v && v.c ? v.ok / v.c : null;
    out.push({
      day: d,
      uptime: pct == null ? null : Math.round(pct * 1000) / 10,
      state: pct == null ? null : pct >= 0.999 ? 'up' : pct >= 0.95 ? 'partial' : 'down',
    });
  }
  return out;
}

// ---------------------------------------------------------------- jobs

registerJob('toolkit.monitors', async () => {
  const due = await db('monitors')
    .whereIn('state', ['pending', 'up', 'down'])
    .where((q) => q.whereNull('next_check_at').orWhere('next_check_at', '<=', new Date()))
    .orderBy('next_check_at')
    .limit(300)
    .select('id', 'workspace_id', 'next_check_at');
  for (const m of due)
    await enqueue(
      'toolkit.monitor.check',
      { monitorId: m.id },
      {
        uniqueKey: `mon:${m.id}:${Math.floor(Date.now() / 60_000)}`,
        workspaceId: m.workspace_id,
        maxAttempts: 1,
      },
    );
});

registerJob('toolkit.monitor.check', async ({ monitorId, retry }) => {
  await runCheck(monitorId, { retry: Boolean(retry) });
});

registerJob('toolkit.prune', async () => {
  const cfg = await getSetting('toolkit');
  await db('monitor_checks')
    .where('checked_at', '<', new Date(Date.now() - cfg.checkRetentionDays * DAY))
    .delete();
  await db('monitor_rollups')
    .where('hour', '<', new Date(Date.now() - cfg.rollupRetentionDays * DAY))
    .delete();
});

// Verified site with our widget seen on it: watch the widget automatically.
on('toolkit.site_verified', async ({ workspaceId, siteId }) => {
  const site = await db('toolkit_sites').where({ id: siteId }).first();
  if (!site) return;
  const host = site.domain.replace(/^www\./, '');
  const seen = await db('widget_installs')
    .join('bots', 'bots.id', 'widget_installs.bot_id')
    .where('bots.workspace_id', workspaceId)
    .where((q) =>
      q.where('widget_installs.host', host).orWhere('widget_installs.host', `www.${host}`),
    )
    .first('widget_installs.id');
  if (!seen) return;
  if (await db('monitors').where({ site_id: site.id, type: 'widget' }).first('id')) return;
  await db('monitors').insert({
    public_id: newPublicId(),
    workspace_id: workspaceId,
    site_id: site.id,
    name: 'Chat widget',
    type: 'widget',
    url: site.home_url,
    interval_s: 3600,
    retries: 2,
    alerts: JSON.stringify({ ...defaultAlerts(), email: false }),
  });
});
