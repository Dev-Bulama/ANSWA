/**
 * Phase 9 demo data (Website Toolkit) for GreenBasket Supermarket:
 *  - greenbasket.ng (verified): three SEO audits (the latest is a real audit of a simulated copy of the
 *    site, so titles, fixes and scores come from the same code customers get), a security scan,
 *    four monitors with 90 days of hourly rollups, the last day of raw checks, three past
 *    incidents and a public status page at /status/greenbasket.
 *  - blog.greenbasket.ng: added but not verified yet (shows the verification step).
 * Both sites are `simulated` (src/adapters/web/simulated.js): seeding, the scheduler and the dashboard
 * never contact the real domains.
 * Fictional business only. Idempotent: skipped when the workspace already has toolkit sites.
 */
import crypto from 'node:crypto';
import { newPublicId } from '../../lib/ids.js';

const DAY = 86400_000;
const HOUR = 3600_000;
const DOMAIN = 'greenbasket.ng';
const HOME = `https://${DOMAIN}/`;

/** Run the real audit and scan code against the simulated site. */
async function simulate(siteRow) {
  const { withSiteDriver, demoPsi } = await import('../../adapters/web/index.js');
  const { crawl, buildIssues, scoreIssues } = await import('../../modules/toolkit/seo.js');
  const { scanSite, scoreFindings } = await import('../../modules/toolkit/security.js');
  const { getSetting } = await import('../../modules/platform/settings.service.js');
  return withSiteDriver(siteRow, async () => {
    const cfg = await getSetting('toolkit');
    const result = await crawl(siteRow, {
      scope: 'full',
      cfg: { ...cfg, crawl: { ...cfg.crawl, delayMs: 0 } },
    });
    const vitals = demoPsi(HOME);
    const issues = buildIssues(result, { vitals });
    const { scores, score } = scoreIssues(issues, { hasSpeed: true });
    const { findings, facts } = await scanSite(siteRow);
    const sec = scoreFindings(findings);
    return {
      result,
      vitals,
      issues,
      scores,
      score,
      findings,
      facts,
      secScore: sec.score,
      grade: sec.grade,
    };
  });
}

const rng = (seed) => () => {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
};

async function seedMonitorHistory(knex, ws, m, { base, spread, outages = [] }) {
  const rand = rng(m.id * 7919 + 13);
  const now = Date.now();
  const hour0 = Math.floor(now / HOUR) * HOUR;
  const perHour = Math.max(1, Math.round(3600 / m.interval_s));
  const rollups = [];
  for (let h = 90 * 24; h >= 0; h--) {
    const hour = hour0 - h * HOUR;
    const down = outages.find((o) => hour >= o.start - HOUR && hour < o.end);
    const failed = down
      ? Math.min(perHour, Math.ceil(((down.end - down.start) / HOUR) * perHour))
      : 0;
    const ok = perHour - failed;
    const ms = Math.round(
      base + rand() * spread + (new Date(hour).getUTCHours() === 19 ? spread : 0),
    );
    rollups.push({
      workspace_id: ws.id,
      monitor_id: m.id,
      hour: new Date(hour),
      checks: perHour,
      ok_checks: ok,
      total_ms: ms * ok,
      max_ms: Math.round(ms * 1.8),
    });
  }
  for (let i = 0; i < rollups.length; i += 500)
    await knex('monitor_rollups').insert(rollups.slice(i, i + 500));
  const checks = [];
  for (let t = now - DAY; t <= now; t += m.interval_s * 1000) {
    const ms = Math.round(base + rand() * spread);
    checks.push({
      workspace_id: ws.id,
      monitor_id: m.id,
      ok: true,
      status_code: m.type === 'http' || m.type === 'keyword' ? 200 : null,
      response_ms: ms,
      error: null,
      checked_at: new Date(t),
    });
  }
  for (let i = 0; i < checks.length; i += 500)
    await knex('monitor_checks').insert(checks.slice(i, i + 500));
  const last = checks.at(-1);
  await knex('monitors')
    .where({ id: m.id })
    .update({
      state: 'up',
      last_checked_at: last?.checked_at ?? null,
      last_status: last?.status_code ?? null,
      last_ms: last?.response_ms ?? null,
      next_check_at: new Date(now + m.interval_s * 1000),
    });
}

export async function seedToolkit(knex, { log = () => {} } = {}) {
  const ws = await knex('workspaces')
    .where({ slug: 'greenbasket-supermarket' })
    .whereNull('deleted_at')
    .first();
  if (!ws) return;
  if (await knex('toolkit_sites').where({ workspace_id: ws.id }).first('id')) return;
  const now = Date.now();
  const token = () => crypto.randomBytes(12).toString('hex');

  const [siteId] = await knex('toolkit_sites').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    domain: DOMAIN,
    home_url: HOME,
    verify_method: 'meta',
    simulated: true,
    verify_token: token(),
    verified_at: new Date(now - 34 * DAY),
    seo_schedule: 'weekly',
    security_schedule: 'monthly',
    next_seo_at: new Date(now + 3 * DAY),
    next_security_at: new Date(now + 19 * DAY),
    created_at: new Date(now - 35 * DAY),
  });
  await knex('toolkit_sites').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    domain: `blog.${DOMAIN}`,
    home_url: `https://blog.${DOMAIN}/`,
    simulated: true,
    verify_token: token(),
    created_at: new Date(now - 2 * DAY),
  });
  const site = await knex('toolkit_sites').where({ id: siteId }).first();
  const sim = await simulate(site);

  // SEO: two earlier audits (score history) and the latest real one.
  const issueRows = (auditId, list) =>
    list.map((i) => ({
      workspace_id: ws.id,
      audit_id: auditId,
      category: i.category,
      severity: i.severity,
      code: i.code,
      title: i.title,
      detail: i.detail || null,
      fix: i.fix,
      urls: JSON.stringify(i.urls),
      count: i.count,
    }));
  const pagesSummary = sim.result.pages.map((p) => ({
    url: p.url,
    title: p.title,
    description: p.description,
    words: p.words,
    status: p.status,
    imgsMissingAlt: p.imgsMissingAlt.slice(0, 20),
    snippet: p.snippet.slice(0, 300),
  }));
  const history = [
    { days: 21, delta: -17 },
    { days: 14, delta: -8 },
    { days: 4, delta: 0 },
  ];
  for (const h of history) {
    const at = new Date(now - h.days * DAY);
    const score = Math.max(0, sim.score + h.delta);
    const list = sim.issues;
    const [auditId] = await knex('seo_audits').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      site_id: site.id,
      status: 'done',
      scope: 'full',
      trigger: h.days === 21 ? 'manual' : 'schedule',
      pages_scanned: sim.result.pages.length,
      score,
      scores: JSON.stringify(
        Object.fromEntries(
          Object.entries(sim.scores).map(([k, v]) => [k, Math.max(0, v + h.delta)]),
        ),
      ),
      vitals: JSON.stringify(sim.vitals),
      summary: JSON.stringify({
        issues: {
          high: list.filter((i) => i.severity === 'high').length,
          medium: list.filter((i) => i.severity === 'medium').length,
          low: list.filter((i) => i.severity === 'low').length,
        },
        links: sim.result.linkCount,
        broken: sim.result.broken.length,
        robots: sim.result.robots,
        sitemap: sim.result.sitemap,
        pages: pagesSummary,
      }),
      started_at: at,
      finished_at: new Date(at.getTime() + 70_000),
      created_at: at,
    });
    if (list.length) await knex('seo_issues').insert(issueRows(auditId, list));
  }
  await knex('toolkit_sites').where({ id: site.id }).update({ seo_score: sim.score });

  // Security scan.
  const scanAt = new Date(now - 11 * DAY);
  const todo = sim.findings
    .filter((x) => ['critical', 'high', 'medium'].includes(x.severity))
    .slice(0, 6);
  const counts = {};
  for (const x of sim.findings) counts[x.severity] = (counts[x.severity] ?? 0) + 1;
  const [scanId] = await knex('security_scans').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    site_id: site.id,
    status: 'done',
    trigger: 'manual',
    score: sim.secScore,
    grade: sim.grade,
    summary: JSON.stringify({ counts, facts: sim.facts }),
    plan: todo.length
      ? todo.map((x, i) => `${i + 1}. ${x.title}. ${x.fix ?? ''}`.trim()).join('\n')
      : 'Nothing urgent. Keep your website software updated and re-scan monthly.',
    started_at: scanAt,
    finished_at: new Date(scanAt.getTime() + 40_000),
    created_at: scanAt,
  });
  await knex('security_findings').insert(
    sim.findings.map((x) => ({
      workspace_id: ws.id,
      scan_id: scanId,
      category: x.category,
      severity: x.severity,
      code: x.code,
      title: x.title.slice(0, 200),
      detail: x.detail,
      fix: x.fix,
      fixes: x.fixes ? JSON.stringify(x.fixes) : null,
    })),
  );
  await knex('toolkit_sites').where({ id: site.id }).update({ security_score: sim.secScore });

  // Monitors.
  const alerts = (extra = {}) =>
    JSON.stringify({
      team: true,
      email: true,
      sms: false,
      whatsapp: true,
      webhook: true,
      contacts: [
        { name: 'Chiamaka Eze', email: 'chiamaka@greenbasket.ng', phone: '+2348035550142' },
      ],
      escalateAfterMin: 15,
      ...extra,
    });
  const specs = [
    {
      name: 'Homepage',
      type: 'http',
      url: HOME,
      interval_s: 300,
      threshold_ms: 3000,
      base: 320,
      spread: 260,
    },
    {
      name: 'Shop “Add to cart”',
      type: 'keyword',
      url: `${HOME}shop`,
      keyword: 'Add to cart',
      interval_s: 900,
      base: 480,
      spread: 300,
    },
    {
      name: 'SSL certificate',
      type: 'ssl',
      url: HOME,
      interval_s: 43200,
      expires: 61,
      base: 90,
      spread: 40,
    },
    {
      name: 'Domain expiry',
      type: 'domain',
      url: HOME,
      interval_s: 86400,
      expires: 47,
      base: 600,
      spread: 200,
    },
  ];
  const monitors = [];
  for (const s of specs) {
    const [id] = await knex('monitors').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      site_id: site.id,
      name: s.name,
      type: s.type,
      url: s.url,
      keyword: s.keyword ?? null,
      interval_s: s.interval_s,
      retries: 2,
      threshold_ms: s.threshold_ms ?? null,
      state: 'pending',
      expires_at: s.expires ? new Date(now + s.expires * DAY) : null,
      alerts: alerts(),
      created_at: new Date(now - 34 * DAY),
    });
    monitors.push({ ...(await knex('monitors').where({ id }).first()), spec: s });
  }
  const [home, shop] = monitors;
  const outage = (daysAgo, hourOfDay, minutes) => {
    const start = Math.floor((now - daysAgo * DAY) / DAY) * DAY + hourOfDay * HOUR;
    return { start, end: start + minutes * 60_000 };
  };
  const homeOutages = [outage(27, 2, 42), outage(9, 14, 18)];
  const shopOutages = [outage(16, 20, 95)];
  for (const m of monitors)
    await seedMonitorHistory(knex, ws, m, {
      base: m.spec.base,
      spread: m.spec.spread,
      outages: m === home ? homeOutages : m === shop ? shopOutages : [],
    });
  const incident = async (m, o, cause, escalated = false) => {
    const sent = ['team', 'email:chiamaka@greenbasket.ng', 'whatsapp:+2348035550142'];
    const log = [
      { at: new Date(o.start), kind: 'down', sent },
      ...(escalated
        ? [
            {
              at: new Date(o.start + 15 * 60_000),
              kind: 'escalate',
              sent: [...sent, 'sms:+2348035550142'],
            },
          ]
        : []),
      { at: new Date(o.end), kind: 'up', sent: ['team'] },
    ];
    await knex('incidents').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      monitor_id: m.id,
      started_at: new Date(o.start),
      resolved_at: new Date(o.end),
      cause,
      alerts: JSON.stringify(log),
      escalated_at: escalated ? new Date(o.start + 15 * 60_000) : null,
    });
  };
  await incident(home, homeOutages[0], 'HTTP 503 Service Unavailable', true);
  await incident(home, homeOutages[1], 'Timed out after 15 s', true);
  await incident(shop, shopOutages[0], '“Add to cart” is missing from the page', true);

  await knex('status_pages').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    slug: 'greenbasket',
    title: 'GreenBasket status',
    description: 'Live status of our website and online shop.',
    monitor_ids: JSON.stringify([home.public_id, shop.public_id, monitors[2].public_id]),
    color: '#16a34a',
    enabled: true,
  });
  log(`  toolkit: ${DOMAIN} (SEO ${sim.score}, security ${sim.grade}), 4 monitors, status page`);
}
