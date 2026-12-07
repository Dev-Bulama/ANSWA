/**
 * Website Toolkit orchestration (Phase 9): starting audits and scans (rate limited per site), the
 * scheduled re-audits, result notifications and the serializers the API returns.
 */
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { on } from '../../lib/events.js';
import { getSetting } from '../platform/settings.service.js';
import { notifyWorkspace } from '../notifications/service.js';
import { assertVerified, dueSites } from './sites.js';
import { runAudit } from './seo.js';
import { runScan } from './security.js';
import './monitors.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

async function assertGap(table, site, minutes, what) {
  const last = await db(table)
    .where({ site_id: site.id })
    .orderBy('id', 'desc')
    .first('status', 'created_at');
  if (last && ['queued', 'running'].includes(last.status))
    throw new AppError('SCAN_RUNNING', `A ${what} is already running for ${site.domain}.`, 409);
  if (last && Date.now() - new Date(last.created_at).getTime() < minutes * 60_000) {
    const wait = Math.ceil(
      (minutes * 60_000 - (Date.now() - new Date(last.created_at).getTime())) / 60_000,
    );
    throw new AppError(
      'RATE_LIMITED',
      `You can run another ${what} in ${wait} minute${wait === 1 ? '' : 's'}.`,
      429,
    );
  }
}

export async function startAudit(site, { trigger = 'manual' } = {}) {
  const cfg = await getSetting('toolkit');
  if (trigger === 'manual')
    await assertGap('seo_audits', site, cfg.manualGapMinutes.seo, 'SEO audit');
  const public_id = newPublicId();
  const [id] = await db('seo_audits').insert({
    public_id,
    workspace_id: site.workspace_id,
    site_id: site.id,
    scope: site.verified_at ? 'full' : 'basic',
    trigger,
  });
  await enqueue(
    'toolkit.seo.audit',
    { auditId: id },
    { workspaceId: site.workspace_id, maxAttempts: 1, uniqueKey: `seo:${id}` },
  );
  return db('seo_audits').where({ id }).first();
}

export async function startScan(site, { trigger = 'manual' } = {}) {
  assertVerified(site, 'a security scan');
  const cfg = await getSetting('toolkit');
  if (trigger === 'manual')
    await assertGap('security_scans', site, cfg.manualGapMinutes.security, 'security scan');
  const public_id = newPublicId();
  const [id] = await db('security_scans').insert({
    public_id,
    workspace_id: site.workspace_id,
    site_id: site.id,
    trigger,
  });
  await enqueue(
    'toolkit.security.scan',
    { scanId: id },
    { workspaceId: site.workspace_id, maxAttempts: 1, uniqueKey: `sec:${id}` },
  );
  return db('security_scans').where({ id }).first();
}

registerJob('toolkit.seo.audit', ({ auditId }) => runAudit(auditId));
registerJob('toolkit.security.scan', ({ scanId }) => runScan(scanId));

/** Scheduled re-audits and re-scans (weekly/monthly per site). */
registerJob('toolkit.schedules', async () => {
  for (const site of await dueSites('next_seo_at')) {
    if (site.seo_schedule === 'off') {
      await db('toolkit_sites').where({ id: site.id }).update({ next_seo_at: null });
      continue;
    }
    await db('toolkit_sites')
      .where({ id: site.id })
      .update({ next_seo_at: new Date(Date.now() + 86400_000) });
    await startAudit(site, { trigger: 'schedule' });
  }
  for (const site of await dueSites('next_security_at')) {
    if (site.security_schedule === 'off') {
      await db('toolkit_sites').where({ id: site.id }).update({ next_security_at: null });
      continue;
    }
    await db('toolkit_sites')
      .where({ id: site.id })
      .update({ next_security_at: new Date(Date.now() + 86400_000) });
    await startScan(site, { trigger: 'schedule' });
  }
});

// Scheduled results: tell the team when the score drops or serious problems appear.
on('toolkit.audit_done', async ({ workspaceId, siteId, score, previous, trigger }) => {
  if (trigger !== 'schedule' || previous == null || score >= previous - 5) return;
  const site = await db('toolkit_sites').where({ id: siteId }).first();
  const ws = await db('workspaces').where({ id: workspaceId }).first('public_id');
  await notifyWorkspace(workspaceId, ['owner', 'admin'], {
    type: 'site_report',
    title: `SEO score for ${site.domain} dropped to ${score}`,
    body: `It was ${previous} last time. Open the audit to see what changed.`,
    link: `/app/w/${ws.public_id}/toolkit/sites/${site.public_id}/seo`,
  });
});
on('toolkit.scan_done', async ({ workspaceId, siteId, score, previous, trigger, critical }) => {
  if (trigger !== 'schedule' || (!critical && (previous == null || score >= previous))) return;
  const site = await db('toolkit_sites').where({ id: siteId }).first();
  const ws = await db('workspaces').where({ id: workspaceId }).first('public_id');
  await notifyWorkspace(workspaceId, ['owner', 'admin'], {
    type: 'site_report',
    title: `Security scan of ${site.domain}: ${critical ? `${critical} serious problem${critical > 1 ? 's' : ''}` : `score ${score}`}`,
    body: 'Open the scan for step-by-step fixes.',
    link: `/app/w/${ws.public_id}/toolkit/sites/${site.public_id}/security`,
  });
});

// ---------------------------------------------------------------- serializers

export function serializeAudit(a, issues = null) {
  const s = json(a.summary) ?? {};
  return {
    id: a.public_id,
    status: a.status,
    scope: a.scope,
    trigger: a.trigger,
    score: a.score,
    scores: json(a.scores),
    vitals: json(a.vitals),
    pagesScanned: a.pages_scanned,
    counts: s.issues ?? null,
    robots: s.robots ?? null,
    sitemap: s.sitemap ?? null,
    links: s.links ?? null,
    pages: issues
      ? (s.pages ?? []).map((p) => ({
          url: p.url,
          title: p.title,
          words: p.words,
          imgsMissingAlt: p.imgsMissingAlt?.length ?? 0,
          hasDescription: Boolean(p.description),
        }))
      : undefined,
    error: a.error,
    createdAt: a.created_at,
    finishedAt: a.finished_at,
    ...(issues
      ? {
          issues: issues.map((i) => ({
            category: i.category,
            severity: i.severity,
            code: i.code,
            title: i.title,
            detail: i.detail,
            fix: i.fix,
            urls: json(i.urls) ?? [],
            count: i.count,
          })),
        }
      : {}),
  };
}

export function serializeScan(s, findings = null) {
  const sum = json(s.summary) ?? {};
  return {
    id: s.public_id,
    status: s.status,
    trigger: s.trigger,
    score: s.score,
    grade: s.grade,
    counts: sum.counts ?? null,
    facts: findings ? (sum.facts ?? null) : undefined,
    plan: findings ? s.plan : undefined,
    error: s.error,
    createdAt: s.created_at,
    finishedAt: s.finished_at,
    ...(findings
      ? {
          findings: findings.map((x) => ({
            category: x.category,
            severity: x.severity,
            code: x.code,
            title: x.title,
            detail: x.detail,
            fix: x.fix,
            fixes: json(x.fixes),
          })),
        }
      : {}),
  };
}

export function serializeIncident(i, monitor = null) {
  return {
    id: i.public_id,
    monitor: monitor
      ? { id: monitor.public_id, name: monitor.name, type: monitor.type }
      : undefined,
    startedAt: i.started_at,
    resolvedAt: i.resolved_at,
    durationMin: Math.max(
      0,
      Math.round(
        ((i.resolved_at ? new Date(i.resolved_at) : new Date()) - new Date(i.started_at)) / 60_000,
      ),
    ),
    cause: i.cause,
    alerts: json(i.alerts) ?? [],
    escalatedAt: i.escalated_at,
  };
}

export function serializeStatusPage(p, monitorsById = new Map()) {
  return {
    id: p.public_id,
    slug: p.slug,
    title: p.title,
    description: p.description,
    monitors: (json(p.monitor_ids) ?? []).map((id) => monitorsById.get(id)).filter(Boolean),
    color: p.color,
    logoUrl: p.logo_url,
    enabled: Boolean(p.enabled),
  };
}
