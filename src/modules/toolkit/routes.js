/** Dashboard API for the Website Toolkit (Phase 9): sites, SEO, monitors, incidents, security, status pages. */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { audit as auditLog } from '../../lib/audit.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { assertSafeUrl } from '../../lib/ssrf.js';
import { assertWithinLimit, planLimits } from '../../lib/planLimits.js';
import { addSite, assertVerified, nextRun, serializeSite, siteBy, verifySite } from './sites.js';
import { buildFix } from './fixes.js';
import {
  MONITOR_TYPES,
  defaultAlerts,
  dailyBars,
  responseSeries,
  runCheck,
  serializeMonitor,
  uptimeStats,
} from './monitors.js';
import {
  serializeAudit,
  serializeIncident,
  serializeScan,
  serializeStatusPage,
  startAudit,
  startScan,
} from './service.js';
import { serializeCheck, startCheck, visibilityDefaults, visibilityStatus } from './visibility.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const SITE = z.object({ ws: ULID, siteId: ULID });
const READ = requirePermission('workspace.read');
const MANAGE = requirePermission('toolkit.manage');
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

const schedule = z.enum(['off', 'weekly', 'monthly']);
const contact = z.object({
  name: z.string().trim().max(80).optional().default(''),
  email: z
    .union([z.email().max(190), z.literal('')])
    .optional()
    .default(''),
  phone: z
    .union([
      z
        .string()
        .trim()
        .regex(/^\+[1-9]\d{6,14}$/, 'Use international format, like +2348012345678'),
      z.literal(''),
    ])
    .optional()
    .default(''),
});
const alertsSchema = z
  .object({
    team: z.boolean(),
    email: z.boolean(),
    sms: z.boolean(),
    whatsapp: z.boolean(),
    webhook: z.boolean(),
    contacts: z.array(contact).max(5),
    escalateAfterMin: z.number().int().min(0).max(1440),
  })
  .partial();

async function by(repo, table, id, what) {
  const r = await repo.table(table).where({ public_id: id }).first();
  if (!r) throw notFound(what);
  return r;
}

const countMonitors = async (repo) =>
  Number((await repo.table('monitors').whereNot('type', 'widget').count({ n: '*' }).first()).n);

export function registerToolkitRoutes(r) {
  // ---------------------------------------------------------------- AI search visibility (D-135)
  r.get('/toolkit/visibility', READ, validate({ params: WS }), async (req, res) => {
    const ws = req.ctx.workspace;
    const rows = await req.ctx.repo.table('visibility_checks').orderBy('id', 'desc').limit(10);
    res.json({
      checks: rows.map(serializeCheck),
      status: await visibilityStatus(ws),
      defaults: await visibilityDefaults(ws),
    });
  });

  r.post(
    '/toolkit/visibility',
    MANAGE,
    validate({
      params: WS,
      body: z.object({
        business: z.string().trim().min(2).max(160),
        category: z.string().trim().min(2).max(80),
        city: z.string().trim().min(2).max(120),
        website: z.string().trim().max(300).optional().default(''),
        siteId: ULID.optional(),
      }),
    }),
    async (req, res) => {
      const row = await startCheck(req.ctx.workspace, req.valid.body);
      await auditLog(req, 'toolkit.visibility.check', {
        targetType: 'visibility_check',
        targetId: row.public_id,
      });
      res.status(202).json({ check: serializeCheck(row) });
    },
  );

  r.get(
    '/toolkit/visibility/:checkId',
    READ,
    validate({ params: z.object({ ws: ULID, checkId: ULID }) }),
    async (req, res) => {
      const row = await by(req.ctx.repo, 'visibility_checks', req.valid.params.checkId, 'Check');
      res.json({ check: serializeCheck(row) });
    },
  );

  // ---------------------------------------------------------------- overview + sites
  r.get('/toolkit', READ, validate({ params: WS }), async (req, res) => {
    const repo = req.ctx.repo;
    const sites = await repo.table('toolkit_sites').orderBy('id');
    const monitors = await repo.table('monitors');
    const open = await repo.table('incidents').whereNull('resolved_at').count({ n: '*' }).first();
    const { limits } = await planLimits(req.ctx.workspace);
    res.json({
      sites: sites.map((s) => {
        const mine = monitors.filter((m) => m.site_id === s.id);
        return {
          ...serializeSite(s),
          monitors: { total: mine.length, down: mine.filter((m) => m.state === 'down').length },
        };
      }),
      openIncidents: Number(open.n),
      limits: {
        monitors: limits.monitors ?? null,
        monitorsUsed: monitors.filter((m) => m.type !== 'widget').length,
        minIntervalMin: limits.scan_interval_min ?? 5,
      },
    });
  });

  r.post(
    '/toolkit/sites',
    MANAGE,
    validate({ params: WS, body: z.object({ url: z.string().trim().min(3).max(300) }) }),
    async (req, res) => {
      const site = await addSite(req.ctx.repo, req.ctx.workspace, req.valid.body.url);
      await auditLog(req, 'toolkit.site.add', {
        targetType: 'toolkit_site',
        targetId: site.public_id,
        meta: { domain: site.domain },
      });
      res.status(201).json({ site: serializeSite(site) });
    },
  );

  r.get('/toolkit/sites/:siteId', READ, validate({ params: SITE }), async (req, res) => {
    const repo = req.ctx.repo;
    const site = await siteBy(repo, req.valid.params.siteId);
    const [audits, scans, monitors] = await Promise.all([
      repo.table('seo_audits').where({ site_id: site.id }).orderBy('id', 'desc').limit(20),
      repo.table('security_scans').where({ site_id: site.id }).orderBy('id', 'desc').limit(20),
      repo.table('monitors').where({ site_id: site.id }).orderBy('id'),
    ]);
    const stats = await uptimeStats(monitors.map((m) => m.id));
    res.json({
      site: serializeSite(site),
      audits: audits.map((a) => serializeAudit(a)),
      scans: scans.map((s) => serializeScan(s)),
      monitors: monitors.map((m) => serializeMonitor(m, stats[m.id])),
    });
  });

  r.patch(
    '/toolkit/sites/:siteId',
    MANAGE,
    validate({
      params: SITE,
      body: z.object({ seoSchedule: schedule, securitySchedule: schedule }).partial(),
    }),
    async (req, res) => {
      const repo = req.ctx.repo;
      const site = await siteBy(repo, req.valid.params.siteId);
      const b = req.valid.body;
      const upd = { updated_at: new Date() };
      if (b.seoSchedule) {
        if (b.seoSchedule !== 'off') assertVerified(site, 'scheduled audits');
        upd.seo_schedule = b.seoSchedule;
        upd.next_seo_at =
          b.seoSchedule === 'off' ? null : (site.next_seo_at ?? nextRun(b.seoSchedule));
      }
      if (b.securitySchedule) {
        if (b.securitySchedule !== 'off') assertVerified(site, 'scheduled scans');
        upd.security_schedule = b.securitySchedule;
        upd.next_security_at =
          b.securitySchedule === 'off'
            ? null
            : (site.next_security_at ?? nextRun(b.securitySchedule));
      }
      await repo.table('toolkit_sites').where({ id: site.id }).update(upd);
      res.json({
        site: serializeSite(await repo.table('toolkit_sites').where({ id: site.id }).first()),
      });
    },
  );

  r.delete('/toolkit/sites/:siteId', MANAGE, validate({ params: SITE }), async (req, res) => {
    const repo = req.ctx.repo;
    const site = await siteBy(repo, req.valid.params.siteId);
    await repo.table('toolkit_sites').where({ id: site.id }).delete();
    await auditLog(req, 'toolkit.site.remove', {
      targetType: 'toolkit_site',
      targetId: site.public_id,
      meta: { domain: site.domain },
    });
    res.status(204).end();
  });

  r.post(
    '/toolkit/sites/:siteId/verify',
    MANAGE,
    validate({
      params: SITE,
      body: z.object({ method: z.enum(['any', 'meta', 'dns', 'file']).default('any') }),
    }),
    async (req, res) => {
      const repo = req.ctx.repo;
      const site = await siteBy(repo, req.valid.params.siteId);
      const r2 = await verifySite(repo, req.ctx.workspace, site, req.valid.body.method);
      res.json({
        verified: r2.verified,
        method: r2.method ?? null,
        error: r2.error ?? null,
        site: serializeSite(r2.site),
      });
    },
  );

  // ---------------------------------------------------------------- SEO
  r.post('/toolkit/sites/:siteId/audits', MANAGE, validate({ params: SITE }), async (req, res) => {
    const site = await siteBy(req.ctx.repo, req.valid.params.siteId);
    const a = await startAudit(site);
    res.status(202).json({ audit: serializeAudit(a) });
  });

  r.get(
    '/toolkit/audits/:auditId',
    READ,
    validate({ params: z.object({ ws: ULID, auditId: ULID }) }),
    async (req, res) => {
      const repo = req.ctx.repo;
      const a = await by(repo, 'seo_audits', req.valid.params.auditId, 'Audit');
      const issues = await repo
        .table('seo_issues')
        .where({ audit_id: a.id })
        .orderByRaw("FIELD(severity,'high','medium','low')")
        .orderBy('id');
      res.json({ audit: serializeAudit(a, issues) });
    },
  );

  r.post(
    '/toolkit/sites/:siteId/fixes',
    MANAGE,
    validate({
      params: SITE,
      body: z.object({
        kind: z.enum(['meta_description', 'alt_text', 'faq_schema', 'local_business']),
        url: z.url().max(500).optional(),
      }),
    }),
    async (req, res) => {
      const repo = req.ctx.repo;
      const site = await siteBy(repo, req.valid.params.siteId);
      const audit = await repo
        .table('seo_audits')
        .where({ site_id: site.id, status: 'done' })
        .orderBy('id', 'desc')
        .first();
      const ws = await db('workspaces').where({ id: req.ctx.workspace.id }).first();
      res.json({ fix: await buildFix(ws, site, audit, req.valid.body) });
    },
  );

  // ---------------------------------------------------------------- security
  r.post('/toolkit/sites/:siteId/scans', MANAGE, validate({ params: SITE }), async (req, res) => {
    const site = await siteBy(req.ctx.repo, req.valid.params.siteId);
    const s = await startScan(site);
    res.status(202).json({ scan: serializeScan(s) });
  });

  r.get(
    '/toolkit/scans/:scanId',
    READ,
    validate({ params: z.object({ ws: ULID, scanId: ULID }) }),
    async (req, res) => {
      const repo = req.ctx.repo;
      const s = await by(repo, 'security_scans', req.valid.params.scanId, 'Scan');
      const findings = await repo
        .table('security_findings')
        .where({ scan_id: s.id })
        .orderByRaw("FIELD(severity,'critical','high','medium','low','info','pass')")
        .orderBy('id');
      res.json({ scan: serializeScan(s, findings) });
    },
  );

  // ---------------------------------------------------------------- monitors
  const monitorBody = z.object({
    name: z.string().trim().min(1).max(120),
    type: z.enum(MONITOR_TYPES),
    url: z.url().max(500),
    keyword: z.string().trim().min(1).max(200).nullable(),
    keywordMode: z.enum(['present', 'absent']),
    intervalMin: z.number().int().min(1).max(1440),
    retries: z.number().int().min(0).max(5),
    thresholdMs: z.number().int().min(100).max(60_000).nullable(),
    alerts: alertsSchema,
  });

  async function checkMonitorInput(req, site, b, existing = null) {
    const type = b.type ?? existing?.type;
    const url = b.url ?? existing?.url;
    assertSafeUrl(url);
    const host = new URL(url).hostname.replace(/^www\./, '');
    if (
      host !== site.domain.replace(/^www\./, '') &&
      !host.endsWith(`.${site.domain.replace(/^www\./, '')}`)
    )
      throw new AppError('WRONG_DOMAIN', `The address must be on ${site.domain}.`, 400);
    if (type === 'keyword' && !(b.keyword ?? existing?.keyword))
      throw new AppError('VALIDATION', 'Enter the word to look for', 400, {
        details: { keyword: 'Required' },
      });
    if (b.intervalMin != null) {
      const { limits } = await planLimits(req.ctx.workspace);
      const min = Number(limits.scan_interval_min ?? 5);
      if (b.intervalMin < min)
        throw new AppError(
          'PLAN_LIMIT',
          `Your plan checks at most every ${min} minute${min === 1 ? '' : 's'}.`,
          402,
          { cta: ['upgrade'], details: { limit: 'scan_interval_min', max: min } },
        );
    }
  }

  r.get('/toolkit/monitors', READ, validate({ params: WS }), async (req, res) => {
    const repo = req.ctx.repo;
    const monitors = await repo.table('monitors').orderBy('id');
    const sites = new Map((await repo.table('toolkit_sites')).map((s) => [s.id, s]));
    const stats = await uptimeStats(monitors.map((m) => m.id));
    res.json({
      monitors: monitors.map((m) => ({
        ...serializeMonitor(m, stats[m.id]),
        site: { id: sites.get(m.site_id)?.public_id, domain: sites.get(m.site_id)?.domain },
      })),
    });
  });

  r.post(
    '/toolkit/monitors',
    MANAGE,
    validate({
      params: WS,
      body: monitorBody.partial().extend({
        siteId: ULID,
        name: monitorBody.shape.name,
        type: monitorBody.shape.type,
        url: monitorBody.shape.url,
      }),
    }),
    async (req, res) => {
      const repo = req.ctx.repo;
      const b = req.valid.body;
      const site = await siteBy(repo, b.siteId);
      assertVerified(site, 'monitoring');
      await checkMonitorInput(req, site, { ...b, intervalMin: b.intervalMin ?? 5 });
      if (b.type !== 'widget')
        await assertWithinLimit(req.ctx.workspace, 'monitors', await countMonitors(repo));
      const public_id = newPublicId();
      const defaultInterval = ['ssl', 'domain'].includes(b.type) ? 720 : 5;
      await repo.insert('monitors', {
        public_id,
        site_id: site.id,
        name: b.name,
        type: b.type,
        url: b.url,
        keyword: b.keyword ?? null,
        keyword_mode: b.keywordMode ?? 'present',
        interval_s: (b.intervalMin ?? defaultInterval) * 60,
        retries: b.retries ?? 2,
        threshold_ms: b.type === 'http' ? (b.thresholdMs ?? null) : null,
        alerts: JSON.stringify({ ...defaultAlerts(), ...(b.alerts ?? {}) }),
        next_check_at: new Date(),
      });
      const m = await repo.table('monitors').where({ public_id }).first();
      await auditLog(req, 'toolkit.monitor.create', {
        targetType: 'monitor',
        targetId: public_id,
        meta: { type: m.type, url: m.url },
      });
      res.status(201).json({ monitor: serializeMonitor(m) });
    },
  );

  const MON = z.object({ ws: ULID, monitorId: ULID });

  r.get(
    '/toolkit/monitors/:monitorId',
    READ,
    validate({
      params: MON,
      query: z.object({ days: z.coerce.number().int().min(1).max(90).default(7) }),
    }),
    async (req, res) => {
      const repo = req.ctx.repo;
      const m = await by(repo, 'monitors', req.valid.params.monitorId, 'Monitor');
      const site = await repo.table('toolkit_sites').where({ id: m.site_id }).first();
      const [stats, series, incidents, checks, bars] = await Promise.all([
        uptimeStats([m.id]),
        responseSeries(m.id, req.valid.query.days),
        repo.table('incidents').where({ monitor_id: m.id }).orderBy('id', 'desc').limit(50),
        repo.table('monitor_checks').where({ monitor_id: m.id }).orderBy('id', 'desc').limit(30),
        dailyBars(m.id, 90),
      ]);
      res.json({
        monitor: {
          ...serializeMonitor(m, stats[m.id]),
          site: { id: site.public_id, domain: site.domain },
        },
        series,
        bars,
        incidents: incidents.map((i) => serializeIncident(i)),
        checks: checks.map((c) => ({
          ok: Boolean(c.ok),
          status: c.status_code,
          ms: c.response_ms,
          error: c.error,
          at: c.checked_at,
        })),
      });
    },
  );

  r.patch(
    '/toolkit/monitors/:monitorId',
    MANAGE,
    validate({
      params: MON,
      body: monitorBody.omit({ type: true }).partial().extend({ paused: z.boolean().optional() }),
    }),
    async (req, res) => {
      const repo = req.ctx.repo;
      const m = await by(repo, 'monitors', req.valid.params.monitorId, 'Monitor');
      const site = await repo.table('toolkit_sites').where({ id: m.site_id }).first();
      const b = req.valid.body;
      await checkMonitorInput(req, site, b, m);
      const upd = { updated_at: new Date() };
      if (b.name) upd.name = b.name;
      if (b.url) upd.url = b.url;
      if (b.keyword !== undefined) upd.keyword = b.keyword;
      if (b.keywordMode) upd.keyword_mode = b.keywordMode;
      if (b.intervalMin) upd.interval_s = b.intervalMin * 60;
      if (b.retries != null) upd.retries = b.retries;
      if (b.thresholdMs !== undefined) upd.threshold_ms = m.type === 'http' ? b.thresholdMs : null;
      if (b.alerts)
        upd.alerts = JSON.stringify({ ...defaultAlerts(), ...(json(m.alerts) ?? {}), ...b.alerts });
      if (b.paused === true) upd.state = 'paused';
      if (b.paused === false && m.state === 'paused')
        Object.assign(upd, { state: 'pending', fail_count: 0, next_check_at: new Date() });
      await repo.table('monitors').where({ id: m.id }).update(upd);
      res.json({
        monitor: serializeMonitor(await repo.table('monitors').where({ id: m.id }).first()),
      });
    },
  );

  r.delete('/toolkit/monitors/:monitorId', MANAGE, validate({ params: MON }), async (req, res) => {
    const repo = req.ctx.repo;
    const m = await by(repo, 'monitors', req.valid.params.monitorId, 'Monitor');
    await repo.table('monitors').where({ id: m.id }).delete();
    res.status(204).end();
  });

  r.post(
    '/toolkit/monitors/:monitorId/check',
    MANAGE,
    validate({ params: MON }),
    async (req, res) => {
      const repo = req.ctx.repo;
      const m = await by(repo, 'monitors', req.valid.params.monitorId, 'Monitor');
      if (m.state === 'paused') throw new AppError('PAUSED', 'Resume the monitor first.', 409);
      if (m.last_checked_at && Date.now() - new Date(m.last_checked_at).getTime() < 30_000)
        throw new AppError(
          'RATE_LIMITED',
          'This monitor was checked a moment ago. Try again in 30 seconds.',
          429,
        );
      const fresh = await runCheck(m.id);
      res.json({ monitor: serializeMonitor(fresh) });
    },
  );

  r.get('/toolkit/incidents', READ, validate({ params: WS }), async (req, res) => {
    const repo = req.ctx.repo;
    const rows = await repo.table('incidents').orderBy('id', 'desc').limit(100);
    const monitors = new Map((await repo.table('monitors')).map((m) => [m.id, m]));
    res.json({ incidents: rows.map((i) => serializeIncident(i, monitors.get(i.monitor_id))) });
  });

  // ---------------------------------------------------------------- status pages
  const pageBody = z.object({
    title: z.string().trim().min(2).max(120),
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .regex(
        /^[a-z0-9](?:[a-z0-9-]{1,58}[a-z0-9])$/,
        'Use 3–60 lowercase letters, numbers and dashes',
      ),
    description: z.string().trim().max(300).nullable(),
    monitorIds: z.array(ULID).max(30),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .nullable(),
    logoUrl: z.union([
      z.url({ protocol: /^https$/ }).max(500),
      z.string().regex(/^\/files\/public\/[\w/.-]+$/),
      z.null(),
    ]),
    enabled: z.boolean(),
  });

  async function pageMonitors(repo) {
    const ms = await repo.table('monitors').orderBy('id');
    return new Map(
      ms.map((m) => [m.public_id, { id: m.public_id, name: m.name, type: m.type, state: m.state }]),
    );
  }
  async function ownMonitorIds(repo, ids) {
    if (!ids?.length) return [];
    const found = await repo.table('monitors').whereIn('public_id', ids).pluck('public_id');
    if (found.length !== new Set(ids).size) throw notFound('Monitor');
    return ids;
  }

  r.get('/toolkit/status-pages', READ, validate({ params: WS }), async (req, res) => {
    const repo = req.ctx.repo;
    const byId = await pageMonitors(repo);
    res.json({
      pages: (await repo.table('status_pages').orderBy('id')).map((p) =>
        serializeStatusPage(p, byId),
      ),
    });
  });

  r.post(
    '/toolkit/status-pages',
    MANAGE,
    validate({
      params: WS,
      body: pageBody.partial().extend({ title: pageBody.shape.title, slug: pageBody.shape.slug }),
    }),
    async (req, res) => {
      const repo = req.ctx.repo;
      const b = req.valid.body;
      if (await db('status_pages').where({ slug: b.slug }).first('id'))
        throw new AppError('SLUG_TAKEN', 'That address is taken. Try another.', 409, {
          details: { slug: 'Taken' },
        });
      const public_id = newPublicId();
      await repo.insert('status_pages', {
        public_id,
        slug: b.slug,
        title: b.title,
        description: b.description ?? null,
        monitor_ids: JSON.stringify(await ownMonitorIds(repo, b.monitorIds)),
        color: b.color ?? null,
        logo_url: b.logoUrl ?? null,
        enabled: b.enabled ?? true,
      });
      res.status(201).json({
        page: serializeStatusPage(
          await repo.table('status_pages').where({ public_id }).first(),
          await pageMonitors(repo),
        ),
      });
    },
  );

  const PAGE = z.object({ ws: ULID, pageId: ULID });
  r.patch(
    '/toolkit/status-pages/:pageId',
    MANAGE,
    validate({ params: PAGE, body: pageBody.partial() }),
    async (req, res) => {
      const repo = req.ctx.repo;
      const p = await by(repo, 'status_pages', req.valid.params.pageId, 'Status page');
      const b = req.valid.body;
      if (
        b.slug &&
        b.slug !== p.slug &&
        (await db('status_pages').where({ slug: b.slug }).first('id'))
      )
        throw new AppError('SLUG_TAKEN', 'That address is taken. Try another.', 409, {
          details: { slug: 'Taken' },
        });
      const upd = { updated_at: new Date() };
      if (b.title) upd.title = b.title;
      if (b.slug) upd.slug = b.slug;
      if (b.description !== undefined) upd.description = b.description;
      if (b.monitorIds) upd.monitor_ids = JSON.stringify(await ownMonitorIds(repo, b.monitorIds));
      if (b.color !== undefined) upd.color = b.color;
      if (b.logoUrl !== undefined) upd.logo_url = b.logoUrl;
      if (b.enabled !== undefined) upd.enabled = b.enabled;
      await repo.table('status_pages').where({ id: p.id }).update(upd);
      res.json({
        page: serializeStatusPage(
          await repo.table('status_pages').where({ id: p.id }).first(),
          await pageMonitors(repo),
        ),
      });
    },
  );

  r.delete(
    '/toolkit/status-pages/:pageId',
    MANAGE,
    validate({ params: PAGE }),
    async (req, res) => {
      const repo = req.ctx.repo;
      const p = await by(repo, 'status_pages', req.valid.params.pageId, 'Status page');
      await repo.table('status_pages').where({ id: p.id }).delete();
      res.status(204).end();
    },
  );
}
