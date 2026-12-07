/** Phase 9: Website Toolkit API: verification, SEO audit + fixes, security scan, monitors, status pages. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, getApp, db, drainJobs } from '../helpers/index.js';
import { setWebDriver } from '../../src/adapters/web/index.js';
import { newPublicId } from '../../src/lib/ids.js';
import { setSetting } from '../../src/modules/platform/settings.service.js';
import { runCheck } from '../../src/modules/toolkit/monitors.js';
import { parseRobots, robotsAllows } from '../../src/modules/toolkit/seo.js';
import { parseSpf, parseDmarc, headerFixes } from '../../src/modules/toolkit/security.js';

const DOMAIN = 'bakery-toolkit.example.org';
const HOME = `https://${DOMAIN}/`;

/** A fake website: path → { status, headers, body }. */
const site = {};
const txt = {};
let tlsInfo;
let homeStatus = 200;

const page = (title, body, extra = '') =>
  `<!doctype html><html lang="en"><head><title>${title}</title>${extra}</head><body>${body}</body></html>`;

function resetSite(verifyTag = '') {
  homeStatus = 200;
  for (const k of Object.keys(site)) delete site[k];
  Object.assign(site, {
    '/': {
      headers: {
        'content-type': 'text/html',
        'x-content-type-options': 'nosniff',
        server: 'Apache/2.4.41',
      },
      body: page(
        'Sweet Crumbs Bakery – fresh bread in Ikeja',
        `<h1>Sweet Crumbs</h1><p>${'Fresh bread every morning. '.repeat(40)}</p>
         <img src="/img/sourdough-loaf.jpg"><img src="/img/logo.png" alt="Logo">
         <img src="http://cdn.example.net/banner.jpg" alt="Banner">
         <a href="/about">About</a> <a href="/menu">Menu</a> <a href="/old-page">Old</a>
         <a href="https://partner.example.net/">Partner</a>`,
        `${verifyTag}<meta name="viewport" content="width=device-width"><meta name="description" content="Fresh bread, cakes and pastries baked every morning in Ikeja, Lagos. Order online for pickup or delivery today.">
         <script type="application/ld+json">{"@context":"https://schema.org","@type":"Bakery","name":"Sweet Crumbs"</script>
         <meta name="generator" content="WordPress 6.1.1"><link rel="stylesheet" href="/wp-content/plugins/contact-form-7/style.css">`,
      ),
    },
    '/about': {
      headers: { 'content-type': 'text/html' },
      body: page('About', '<p>Short page.</p><img src="/img/team_photo-2.jpg">'),
    },
    '/menu': {
      headers: { 'content-type': 'text/html' },
      body: page('About', '<h1>Menu</h1><h1>Cakes</h1><p>Bread.</p>'),
    },
    '/robots.txt': {
      headers: { 'content-type': 'text/plain' },
      body: `User-agent: *\nDisallow: /admin\nSitemap: ${HOME}sitemap.xml`,
    },
    '/sitemap.xml': {
      headers: { 'content-type': 'application/xml' },
      body: `<urlset><url><loc>${HOME}</loc></url><url><loc>${HOME}menu</loc></url></urlset>`,
    },
    '/.env': { headers: { 'content-type': 'text/plain', 'content-length': '120' }, body: '' },
  });
}

function fakeFetch(url, opts = {}) {
  const u = new URL(url);
  const res = (status, headers = {}, body = '', extra = {}) => ({
    status,
    headers,
    url,
    redirects: [],
    body: Buffer.from(body),
    truncated: false,
    text: () => body,
    timingMs: 120,
    ...extra,
  });
  if (u.hostname === 'api.wordpress.org')
    return res(200, {}, JSON.stringify({ offers: [{ current: '6.7.1' }] }));
  if (u.hostname === 'partner.example.net')
    return res(200, { 'content-type': 'text/html' }, '<html></html>');
  if (u.hostname !== DOMAIN) throw new Error(`unexpected fetch ${url}`);
  if (u.protocol === 'http:')
    return res(200, { 'content-type': 'text/html' }, 'plain', { redirects: [] });
  if (u.pathname === '/' && homeStatus !== 200) return res(homeStatus, {}, 'error');
  const hit = site[u.pathname];
  if (!hit) return res(404, { 'content-type': 'text/html' }, 'Not found');
  return res(hit.status ?? 200, hit.headers, opts.method === 'HEAD' ? '' : hit.body);
}

describe('website toolkit', () => {
  let owner;
  let a;
  let pub;
  let siteId;
  let otherSiteId;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
  const runJobs = async () => {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  };

  beforeAll(async () => {
    await setSetting('toolkit', { crawl: { delayMs: 0 } });
    resetSite();
    tlsInfo = {
      authorized: true,
      protocol: 'TLSv1.3',
      issuer: 'Test CA',
      validTo: new Date(Date.now() + 90 * 86400_000),
      chain: ['x'],
    };
    setWebDriver({
      fetch: async (url, opts) => fakeFetch(url, opts),
      resolveTxt: async (name) => txt[name] ?? [],
      tls: async () => tlsInfo,
      rdap: async () => ({ found: true, expiresAt: new Date(Date.now() + 200 * 86400_000) }),
    });
    owner = await makeUser({ name: 'Crumbs Bakery', plan: 'growth' });
    a = await loginAs(owner);
    pub = request(await getApp());
    await db('workspaces')
      .where({ id: owner.ws.id })
      .update({
        settings: JSON.stringify({
          city: 'Ikeja',
          profile: { phone: '+2348035550123', description: 'Fresh bread daily.' },
        }),
      });
  });

  afterAll(async () => {
    setWebDriver();
    await db('platform_settings').where({ key: 'toolkit' }).delete();
    const { invalidateSettings } = await import('../../src/modules/platform/settings.service.js');
    invalidateSettings();
  });

  it('parses robots.txt, SPF and DMARC', () => {
    const r = parseRobots(
      'User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin\nAllow: /admin/public\nSitemap: https://x.test/s.xml',
    );
    expect(r.sitemaps).toEqual(['https://x.test/s.xml']);
    expect(robotsAllows(r.rules, '/admin/x')).toBe(false);
    expect(robotsAllows(r.rules, '/admin/public/y')).toBe(true);
    expect(robotsAllows(r.rules, '/shop')).toBe(true);
    expect(parseSpf(['v=spf1 include:a include:b ~all'])).toMatchObject({
      found: true,
      lookups: 2,
      all: '~',
    });
    expect(parseSpf(['google-site-verification=x'])).toEqual({ found: false });
    expect(parseDmarc(['v=DMARC1; p=quarantine; rua=mailto:d@x.test'])).toMatchObject({
      policy: 'quarantine',
    });
    const fx = headerFixes(['strict-transport-security', 'x-frame-options']);
    expect(fx.apache).toContain(
      'Header always set Strict-Transport-Security "max-age=31536000; includeSubDomains"',
    );
    expect(fx.nginx).toContain('add_header X-Frame-Options "SAMEORIGIN" always;');
  });

  it('adds sites: rejects IPs, private hosts and duplicates', async () => {
    expect((await a.post(W('/toolkit/sites')).send({ url: '10.0.0.1' })).status).toBe(400);
    expect((await a.post(W('/toolkit/sites')).send({ url: 'intranet.local' })).status).toBe(400);
    const r = await a
      .post(W('/toolkit/sites'))
      .send({ url: `https://${DOMAIN.toUpperCase()}/shop?x=1` });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.site).toMatchObject({ domain: DOMAIN, homeUrl: HOME, verified: false });
    expect(r.body.site.verification.meta).toMatch(
      /<meta name="site-verification" content="sv-[0-9a-f]{24}">/,
    );
    siteId = r.body.site.id;
    expect((await a.post(W('/toolkit/sites')).send({ url: DOMAIN })).status).toBe(409);
    otherSiteId = (await a.post(W('/toolkit/sites')).send({ url: 'dns-verify.example.org' })).body
      .site.id;
  });

  it('allows a basic homepage audit before verification, nothing more', async () => {
    const r = await a.post(W(`/toolkit/sites/${siteId}/audits`));
    expect(r.status).toBe(202);
    expect(r.body.audit.scope).toBe('basic');
    await runJobs();
    const d = await a.get(W(`/toolkit/audits/${r.body.audit.id}`));
    expect(d.body.audit).toMatchObject({ status: 'done', scope: 'basic', pagesScanned: 1 });
    expect((await a.post(W(`/toolkit/sites/${siteId}/scans`))).body.error.code).toBe(
      'SITE_NOT_VERIFIED',
    );
    const m = await a
      .post(W('/toolkit/monitors'))
      .send({ siteId, name: 'Home', type: 'http', url: HOME });
    expect(m.body.error.code).toBe('SITE_NOT_VERIFIED');
    // Manual runs are rate limited per site.
    expect((await a.post(W(`/toolkit/sites/${siteId}/audits`))).status).toBe(429);
  });

  it('verifies ownership by meta tag and by DNS TXT', async () => {
    let r = await a.post(W(`/toolkit/sites/${siteId}/verify`)).send({ method: 'meta' });
    expect(r.body).toMatchObject({ verified: false });
    expect(r.body.error).toMatch(/couldn’t find the verification tag/);
    const token = r.body.site.verification.token;
    resetSite(`<meta name="site-verification" content="${token}">`);
    r = await a.post(W(`/toolkit/sites/${siteId}/verify`)).send({});
    expect(r.body).toMatchObject({ verified: true, method: 'meta' });

    const other = (await a.get(W(`/toolkit/sites/${otherSiteId}`))).body.site;
    txt['dns-verify.example.org'] = ['v=spf1 -all', other.verification.txtValue];
    r = await a.post(W(`/toolkit/sites/${otherSiteId}/verify`)).send({ method: 'dns' });
    expect(r.body).toMatchObject({ verified: true, method: 'dns' });
  });

  it('runs a full SEO audit with categories, issues and PageSpeed', async () => {
    await db('seo_audits')
      .where({ workspace_id: owner.ws.id })
      .update({ created_at: new Date(Date.now() - 3600_000) });
    const r = await a.post(W(`/toolkit/sites/${siteId}/audits`));
    expect(r.body.audit.scope).toBe('full');
    await runJobs();
    const d = (await a.get(W(`/toolkit/audits/${r.body.audit.id}`))).body.audit;
    expect(d.status).toBe('done');
    expect(d.pagesScanned).toBe(3);
    expect(d.vitals.demo).toBe(true);
    expect(Object.keys(d.scores)).toEqual(
      expect.arrayContaining([
        'content',
        'technical',
        'links',
        'structured',
        'social',
        'mobile',
        'speed',
      ]),
    );
    expect(d.score).toBeGreaterThan(0);
    expect(d.score).toBeLessThan(100);
    const codes = d.issues.map((i) => i.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'description_missing',
        'img_alt',
        'broken_links',
        'jsonld_invalid',
        'title_duplicate',
        'h1_multiple',
        'og_missing',
      ]),
    );
    expect(codes).not.toContain('sitemap_missing');
    expect(codes).not.toContain('robots_missing');
    const broken = d.issues.find((i) => i.code === 'broken_links');
    expect(broken.urls).toContain(`${HOME}old-page`);
    expect(d.issues.find((i) => i.code === 'img_alt').count).toBe(2);
    const s = (await a.get(W(`/toolkit/sites/${siteId}`))).body;
    expect(s.site.seoScore).toBe(d.score);
    expect(s.audits).toHaveLength(2);
  });

  it('builds ready-to-paste fixes from the business’s own data', async () => {
    let r = await a.post(W(`/toolkit/sites/${siteId}/fixes`)).send({ kind: 'local_business' });
    expect(r.status).toBe(200);
    const schema = JSON.parse(r.body.fix.code.replace(/^<script[^>]*>|<\/script>$/g, ''));
    expect(schema).toMatchObject({
      '@type': 'LocalBusiness',
      name: 'Crumbs Bakery Co',
      telephone: '+2348035550123',
    });
    expect(schema.address.addressLocality).toBe('Ikeja');
    r = await a
      .post(W(`/toolkit/sites/${siteId}/fixes`))
      .send({ kind: 'meta_description', url: `${HOME}about` });
    expect(r.body.fix.text.length).toBeLessThanOrEqual(158);
    expect(r.body.fix.code).toMatch(/^<meta name="description" content="/);
    r = await a.post(W(`/toolkit/sites/${siteId}/fixes`)).send({ kind: 'alt_text' });
    expect(r.body.fix.items).toEqual([{ src: '/img/sourdough-loaf.jpg', alt: 'Sourdough loaf' }]);
    r = await a.post(W(`/toolkit/sites/${siteId}/fixes`)).send({ kind: 'faq_schema' });
    expect(r.status).toBe(400); // no Q&A trained, no AI in demo
  });

  it('runs a passive security scan with per-server fixes', async () => {
    txt[`_dmarc.${DOMAIN}`] = ['v=DMARC1; p=none'];
    txt[`google._domainkey.${DOMAIN}`] = [
      'v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC',
    ];
    const r = await a.post(W(`/toolkit/sites/${siteId}/scans`));
    expect(r.status).toBe(202);
    await runJobs();
    const d = (await a.get(W(`/toolkit/scans/${r.body.scan.id}`))).body.scan;
    expect(d.status).toBe('done');
    const by = Object.fromEntries(d.findings.map((f) => [f.code, f]));
    expect(by.headers_missing.fixes.hpanel).toContain('Strict-Transport-Security');
    expect(by.exposed_files).toMatchObject({ severity: 'critical' });
    expect(by.exposed_files.detail).toContain('/.env');
    expect(by.exposed_files.detail).not.toContain('/.git/HEAD');
    expect(by.no_https_redirect.severity).toBe('high');
    expect(by.mixed_content.detail).toContain('http://cdn.example.net/banner.jpg');
    expect(by.wp_outdated.title).toMatch(/WordPress 6\.1\.1 is out of date \(latest 6\.7\.1\)/);
    expect(by.wp_plugins.detail).toBe('contact-form-7');
    expect(by.version_disclosure).toBeTruthy();
    expect(by.spf_missing.severity).toBe('high');
    expect(by.dmarc_none).toBeTruthy();
    expect(by.dkim_ok.title).toContain('google');
    expect(by.not_blacklisted).toBeTruthy();
    expect(d.grade).toBe('F');
    expect(d.plan).toMatch(/^1\. /);
    expect((await a.post(W(`/toolkit/sites/${siteId}/scans`))).status).toBe(429);
  });

  let monitorId;
  it('creates monitors within plan limits', async () => {
    const tooFast = await a
      .post(W('/toolkit/monitors'))
      .send({ siteId, name: 'Home', type: 'http', url: HOME, intervalMin: 1 });
    expect(tooFast.status).toBe(402);
    const wrong = await a
      .post(W('/toolkit/monitors'))
      .send({ siteId, name: 'X', type: 'http', url: 'https://elsewhere.example.org/' });
    expect(wrong.body.error.code).toBe('WRONG_DOMAIN');
    const r = await a.post(W('/toolkit/monitors')).send({
      siteId,
      name: 'Homepage',
      type: 'http',
      url: HOME,
      intervalMin: 5,
      retries: 2,
      alerts: {
        contacts: [{ name: 'Tolu', email: 'tolu@crumbs.example.org', phone: '' }],
        sms: false,
      },
    });
    expect(r.status).toBe(201);
    monitorId = r.body.monitor.id;
    expect(r.body.monitor.alerts).toMatchObject({ team: true, email: true, escalateAfterMin: 15 });
  });

  it('retries before going down, opens and resolves an incident with alerts', async () => {
    const m = await db('monitors').where({ public_id: monitorId }).first();
    let r = await runCheck(m.id);
    expect(r.state).toBe('up');
    homeStatus = 503;
    r = await runCheck(m.id);
    expect(r).toMatchObject({ state: 'up', fail_count: 1 });
    r = await runCheck(m.id);
    expect(r).toMatchObject({ state: 'up', fail_count: 2 });
    r = await runCheck(m.id);
    expect(r).toMatchObject({ state: 'down', fail_count: 3 });
    const inc = await db('incidents').where({ monitor_id: m.id }).first();
    expect(inc.cause).toBe('Answered 503');
    expect(inc.resolved_at).toBeNull();
    const note = await db('notifications')
      .where({ user_id: owner.user.id, type: 'site_alert' })
      .orderBy('id', 'desc')
      .first();
    expect(note.title).toBe('Homepage is down');
    const mail = await db('jobs').where({ name: 'mail.send' }).orderBy('id', 'desc').limit(20);
    expect(
      mail.some(
        (j) =>
          (typeof j.payload === 'string' ? JSON.parse(j.payload) : j.payload).to ===
          'tolu@crumbs.example.org',
      ),
    ).toBe(true);
    expect(await db('jobs').where({ name: 'toolkit.incident.escalate' }).first()).toBeTruthy();
    // Still down: stays one incident
    await runCheck(m.id);
    expect(
      await db('incidents').where({ monitor_id: m.id }).count({ n: '*' }).first(),
    ).toMatchObject({ n: 1 });
    homeStatus = 200;
    r = await runCheck(m.id);
    expect(r.state).toBe('up');
    expect((await db('incidents').where({ id: inc.id }).first()).resolved_at).not.toBeNull();
    const d = (await a.get(W(`/toolkit/monitors/${monitorId}`))).body;
    expect(d.monitor.stats.uptime.d1).toBeCloseTo(33.33, 1);
    expect(d.checks).toHaveLength(6);
    expect(d.incidents[0].durationMin).toBeGreaterThanOrEqual(0);
    expect(d.bars).toHaveLength(90);
    expect(d.bars.at(-1).state).toBe('down');
    // The escalation job does nothing for a resolved incident
    await runJobs();
    expect((await db('incidents').where({ id: inc.id }).first()).escalated_at).toBeNull();
  });

  it('keyword and SSL monitors: missing words and expiry warnings', async () => {
    const k = await a.post(W('/toolkit/monitors')).send({
      siteId,
      name: 'Order button',
      type: 'keyword',
      url: HOME,
      keyword: 'Order now',
      retries: 0,
    });
    const km = await db('monitors').where({ public_id: k.body.monitor.id }).first();
    const r = await runCheck(km.id);
    expect(r).toMatchObject({ state: 'down', last_error: '“Order now” is missing from the page' });

    tlsInfo = { ...tlsInfo, validTo: new Date(Date.now() + 10 * 86400_000) };
    const s = await a
      .post(W('/toolkit/monitors'))
      .send({ siteId, name: 'Certificate', type: 'ssl', url: HOME });
    const sm = await db('monitors').where({ public_id: s.body.monitor.id }).first();
    const r2 = await runCheck(sm.id);
    expect(r2.state).toBe('up');
    expect((await db('monitors').where({ id: sm.id }).first()).warned_days).toBe(14);
    const note = await db('notifications')
      .where({ user_id: owner.user.id, type: 'site_alert' })
      .orderBy('id', 'desc')
      .first();
    expect(note.title).toMatch(/SSL certificate expires in (9|10) days/);
    await runCheck(sm.id); // no second warning at the same step
    expect(
      await db('notifications')
        .where({ user_id: owner.user.id, title: note.title })
        .count({ n: '*' })
        .first(),
    ).toMatchObject({ n: 1 });
    // Pause stops checks
    await a.patch(W(`/toolkit/monitors/${s.body.monitor.id}`)).send({ paused: true });
    expect((await a.post(W(`/toolkit/monitors/${s.body.monitor.id}/check`))).status).toBe(409);
  });

  it('publishes a status page without internal details', async () => {
    const bad = await a
      .post(W('/toolkit/status-pages'))
      .send({ title: 'Status', slug: 'Bad Slug!' });
    expect(bad.status).toBe(422);
    const r = await a
      .post(W('/toolkit/status-pages'))
      .send({ title: 'Sweet Crumbs status', slug: 'crumbs-status', monitorIds: [monitorId] });
    expect(r.status).toBe(201);
    expect(r.body.page.monitors).toEqual([
      expect.objectContaining({ id: monitorId, name: 'Homepage' }),
    ]);
    const html = (await pub.get('/status/crumbs-status')).text;
    expect(html).toContain('Sweet Crumbs status');
    expect(html).toContain('All systems are working normally.');
    expect(html).toContain('Resolved after');
    expect(html).not.toContain('Answered 503');
    expect(html).not.toContain(HOME);
    expect(html).not.toMatch(/style="/);
    const other = await makeUser({ name: 'Other' });
    const oa = await loginAs(other);
    const taken = await oa
      .post(`/api/w/${other.ws.public_id}/toolkit/status-pages`)
      .send({ title: 'Mine', slug: 'crumbs-status' });
    expect(taken.status).toBe(409);
    const foreign = await oa
      .post(`/api/w/${other.ws.public_id}/toolkit/status-pages`)
      .send({ title: 'Mine', slug: 'other-status', monitorIds: [monitorId] });
    expect(foreign.status).toBe(404);
    await a.patch(W(`/toolkit/status-pages/${r.body.page.id}`)).send({ enabled: false });
    expect((await pub.get('/status/crumbs-status')).status).toBe(404);
  });

  it('schedules re-audits and prunes old checks', async () => {
    expect(
      (await a.patch(W(`/toolkit/sites/${siteId}`)).send({ seoSchedule: 'weekly' })).body.site
        .seoSchedule,
    ).toBe('weekly');
    await db('toolkit_sites')
      .where({ public_id: siteId })
      .update({ next_seo_at: new Date(Date.now() - 1000) });
    const before = await db('seo_audits')
      .where({ workspace_id: owner.ws.id })
      .count({ n: '*' })
      .first();
    const { enqueue } = await import('../../src/jobs/queue.js');
    await enqueue('toolkit.schedules', {});
    await runJobs();
    const after = await db('seo_audits')
      .where({ workspace_id: owner.ws.id })
      .count({ n: '*' })
      .first();
    expect(Number(after.n)).toBe(Number(before.n) + 1);
    const last = await db('seo_audits')
      .where({ workspace_id: owner.ws.id })
      .orderBy('id', 'desc')
      .first();
    expect(last).toMatchObject({ trigger: 'schedule', status: 'done' });
    const s = await db('toolkit_sites').where({ public_id: siteId }).first();
    expect(new Date(s.next_seo_at).getTime()).toBeGreaterThan(Date.now() + 6 * 86400_000);

    const m = await db('monitors').where({ public_id: monitorId }).first();
    await db('monitor_checks').insert({
      workspace_id: m.workspace_id,
      monitor_id: m.id,
      ok: true,
      checked_at: new Date(Date.now() - 10 * 86400_000),
    });
    await enqueue('toolkit.prune', {});
    await runJobs();
    expect(
      await db('monitor_checks')
        .where({ monitor_id: m.id })
        .where('checked_at', '<', new Date(Date.now() - 8 * 86400_000))
        .first(),
    ).toBeUndefined();
  });

  it('lists everything on the overview and removes a site with its data', async () => {
    const o = (await a.get(W('/toolkit'))).body;
    expect(o.sites.map((s) => s.domain)).toEqual([DOMAIN, 'dns-verify.example.org']);
    expect(o.limits.monitorsUsed).toBe(3);
    expect((await a.get(W('/toolkit/incidents'))).body.incidents.length).toBeGreaterThanOrEqual(2);
    expect((await a.delete(W(`/toolkit/sites/${otherSiteId}`))).status).toBe(204);
    expect((await a.get(W(`/toolkit/sites/${otherSiteId}`))).status).toBe(404);
  });

  it('audits, scans and monitors simulated demo sites without touching the network', async () => {
    const calls = [];
    const trap = (name) => async (x) => {
      calls.push(`${name} ${x}`);
      throw new Error('real network used');
    };
    setWebDriver({
      fetch: trap('fetch'),
      resolveTxt: trap('dns'),
      tls: trap('tls'),
      rdap: trap('rdap'),
    });
    try {
      const [id] = await db('toolkit_sites').insert({
        public_id: newPublicId(),
        workspace_id: owner.ws.id,
        domain: 'sim-shop.example.org',
        home_url: 'https://sim-shop.example.org/',
        verify_token: 'sv-sim',
        verified_at: new Date(),
        simulated: true,
      });
      const site = await db('toolkit_sites').where({ id }).first();
      expect((await a.post(W(`/toolkit/sites/${site.public_id}/audits`))).status).toBe(202);
      expect((await a.post(W(`/toolkit/sites/${site.public_id}/scans`))).status).toBe(202);
      await runJobs();
      const audit = await db('seo_audits').where({ site_id: id }).first();
      expect(audit).toMatchObject({ status: 'done' });
      expect(audit.pages_scanned).toBeGreaterThan(3);
      expect(await db('security_scans').where({ site_id: id }).first()).toMatchObject({
        status: 'done',
      });
      const r = await a.post(W('/toolkit/monitors')).send({
        siteId: site.public_id,
        type: 'keyword',
        name: 'Cart',
        url: 'https://sim-shop.example.org/shop',
        keyword: 'Add to cart',
        intervalMin: 5,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      const m = await db('monitors').where({ public_id: r.body.monitor.id }).first();
      expect((await runCheck(m.id)).state).toBe('up');
      expect(calls).toEqual([]);
      await db('toolkit_sites').where({ id }).delete();
    } finally {
      setWebDriver({
        fetch: async (url, opts) => fakeFetch(url, opts),
        resolveTxt: async (name) => txt[name] ?? [],
        tls: async () => tlsInfo,
        rdap: async () => ({ found: true, expiresAt: new Date(Date.now() + 200 * 86400_000) }),
      });
    }
  });
});
