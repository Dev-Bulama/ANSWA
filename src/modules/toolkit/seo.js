/**
 * SEO audit (Phase 9). Crawls a site politely (robots.txt, page cap, delay between requests), checks
 * on-page basics, links, sitemap/robots, structured data, social cards, mobile and page speed
 * (PageSpeed Insights), then scores each category and writes plain-English fixes.
 *
 *   basic  homepage only, allowed before the domain is verified
 *   full   crawl + link checks + PageSpeed, verified domains only
 */
import { parse } from 'node-html-parser';
import { db } from '../../db/knex.js';
import { logger } from '../../lib/logger.js';
import { getSetting, getSecret } from '../platform/settings.service.js';
import { webDriver, demoPsi, withSiteDriver } from '../../adapters/web/index.js';
import { env } from '../../config/env.js';
import { nextRun } from './sites.js';
import { emit } from '../../lib/events.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- robots + sitemap

/** Minimal robots.txt reader: the `*` group's Disallow/Allow rules and Sitemap lines. */
export function parseRobots(text) {
  const rules = [];
  const sitemaps = [];
  let applies = false;
  let sawAgent = false;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (key === 'sitemap') sitemaps.push(val);
    else if (key === 'user-agent') {
      if (!sawAgent) applies = false;
      sawAgent = true;
      if (val === '*') applies = true;
    } else {
      sawAgent = false;
      if (applies && (key === 'disallow' || key === 'allow'))
        rules.push({ allow: key === 'allow', path: val });
    }
  }
  return { rules, sitemaps };
}

export function robotsAllows(rules, path) {
  let best = null;
  for (const r of rules) {
    if (!r.path) continue;
    if (path.startsWith(r.path.replace(/\*.*$/, '').replace(/\$$/, '')))
      if (!best || r.path.length > best.path.length) best = r;
  }
  return !best || best.allow;
}

// ---------------------------------------------------------------- page analysis

export function analyzePage(url, html) {
  const root = parse(html, { comment: false });
  const meta = (attr, name) =>
    root
      .querySelectorAll('meta')
      .find((m) => (m.getAttribute(attr) ?? '').toLowerCase() === name)
      ?.getAttribute('content')
      ?.trim() ?? null;
  const title = root.querySelector('title')?.text.trim() || null;
  const base = new URL(url);
  const links = [];
  for (const a of root.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    if (!href || /^(mailto:|tel:|javascript:|#)/i.test(href)) continue;
    try {
      const u = new URL(href, base);
      if (!['http:', 'https:'].includes(u.protocol)) continue;
      u.hash = '';
      links.push(u.toString());
    } catch {
      /* ignore bad hrefs */
    }
  }
  const imgs = root.querySelectorAll('img');
  const jsonld = root.querySelectorAll('script[type="application/ld+json"]').map((s) => {
    try {
      const j = JSON.parse(s.text);
      const items = Array.isArray(j) ? j : j['@graph'] ? j['@graph'] : [j];
      return {
        valid: true,
        types: items
          .map((x) => x?.['@type'])
          .flat()
          .filter(Boolean),
      };
    } catch {
      return { valid: false, types: [] };
    }
  });
  const body = root.querySelector('body');
  const text = (body ?? root).text.replace(/\s+/g, ' ').trim();
  const robots = (meta('name', 'robots') ?? '').toLowerCase();
  const canonical = root
    .querySelectorAll('link')
    .find((l) => (l.getAttribute('rel') ?? '').toLowerCase() === 'canonical')
    ?.getAttribute('href');
  return {
    url,
    title,
    description: meta('name', 'description'),
    h1: root.querySelectorAll('h1').map((h) => h.text.trim()),
    canonical: canonical ? new URL(canonical, base).toString() : null,
    imgsMissingAlt: imgs
      .filter((i) => i.getAttribute('alt') == null)
      .map((i) => i.getAttribute('src'))
      .filter(Boolean),
    imgCount: imgs.length,
    og: {
      title: meta('property', 'og:title'),
      description: meta('property', 'og:description'),
      image: meta('property', 'og:image'),
    },
    twitter: meta('name', 'twitter:card'),
    jsonld,
    viewport: meta('name', 'viewport'),
    lang: root.querySelector('html')?.getAttribute('lang') ?? null,
    noindex: robots.includes('noindex'),
    words: text ? text.split(' ').length : 0,
    snippet: text.slice(0, 600),
    links,
  };
}

// ---------------------------------------------------------------- crawl

async function get(url, cfg, opts = {}) {
  try {
    return await webDriver().fetch(url, {
      headers: { 'user-agent': cfg.userAgent, accept: 'text/html,*/*;q=0.8' },
      timeoutMs: 15_000,
      maxBytes: 3_000_000,
      ...opts,
    });
  } catch (err) {
    return { status: 0, error: err.message, headers: {}, redirects: [], text: () => '' };
  }
}

async function linkStatus(url, cfg) {
  let r = await get(url, cfg, { method: 'HEAD', maxBytes: 1024, timeoutMs: 10_000 });
  if ([403, 405, 501].includes(r.status) || r.status === 0)
    r = await get(url, cfg, { maxBytes: 16_384, timeoutMs: 10_000 });
  return { status: r.status, error: r.error ?? null, redirects: r.redirects?.length ?? 0 };
}

const isHtml = (r) =>
  /text\/html|application\/xhtml/i.test(String(r.headers?.['content-type'] ?? ''));

export async function crawl(site, { scope, cfg }) {
  const home = new URL(site.home_url);
  const sameSite = (u) => u.hostname.replace(/^www\./, '') === home.hostname.replace(/^www\./, '');
  const robotsRes = await get(new URL('/robots.txt', home).toString(), cfg, { maxBytes: 200_000 });
  const robots =
    robotsRes.status === 200 ? parseRobots(robotsRes.text()) : { rules: [], sitemaps: [] };
  const robotsInfo = {
    found: robotsRes.status === 200,
    blocksAll: robots.rules.some((r) => !r.allow && r.path === '/'),
    sitemaps: robots.sitemaps,
  };
  // Sitemap
  const sitemapUrl = robots.sitemaps[0] ?? new URL('/sitemap.xml', home).toString();
  const smRes = await get(sitemapUrl, cfg, { maxBytes: 5_000_000 });
  const locs =
    smRes.status === 200
      ? [...smRes.text().matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1])
      : [];
  const sitemap = {
    url: sitemapUrl,
    found: smRes.status === 200 && /<(urlset|sitemapindex)/i.test(smRes.text()),
    urls: locs.length,
    index: /<sitemapindex/i.test(smRes.status === 200 ? smRes.text() : ''),
  };

  const max = scope === 'basic' ? 1 : cfg.crawl.maxPages;
  const queue = [home.toString()];
  const seen = new Set(queue);
  const pages = [];
  const failures = [];
  const allLinks = new Map(); // url → first page it was found on
  while (queue.length && pages.length + failures.length < max) {
    const url = queue.shift();
    if (pages.length + failures.length > 0) await sleep(cfg.crawl.delayMs);
    const r = await get(url, cfg);
    if (r.status === 0 || r.status >= 400) {
      failures.push({ url, status: r.status, error: r.error ?? null });
      continue;
    }
    if (!isHtml(r)) continue;
    const p = analyzePage(r.url ?? url, r.text());
    p.status = r.status;
    p.redirects = r.redirects ?? [];
    p.https = (r.url ?? url).startsWith('https:');
    p.timingMs = r.timingMs ?? null;
    pages.push(p);
    for (const l of p.links) {
      if (!allLinks.has(l)) allLinks.set(l, p.url);
      const u = new URL(l);
      if (
        sameSite(u) &&
        !seen.has(l) &&
        !/\.(jpe?g|png|gif|webp|svg|pdf|zip|mp4|mp3|css|js|xml|ico)$/i.test(u.pathname) &&
        robotsAllows(robots.rules, u.pathname)
      ) {
        seen.add(l);
        queue.push(l);
      }
    }
  }

  // Link checks (full scope): links we didn't crawl, internal first.
  const broken = [];
  const chains = [];
  if (scope === 'full') {
    const crawled = new Set(pages.map((p) => p.url).concat(failures.map((f) => f.url)));
    const toCheck = [...allLinks.keys()]
      .filter((l) => !crawled.has(l))
      .sort((a, b) => Number(!sameSite(new URL(a))) - Number(!sameSite(new URL(b))))
      .slice(0, cfg.crawl.linkChecks);
    for (const l of toCheck) {
      await sleep(Math.min(cfg.crawl.delayMs, 150));
      const s = await linkStatus(l, cfg);
      if (s.status === 0 || s.status >= 400)
        broken.push({ url: l, on: allLinks.get(l), status: s.status, error: s.error });
      else if (s.redirects >= 2) chains.push({ url: l, hops: s.redirects });
    }
    for (const f of failures)
      broken.push({
        url: f.url,
        on: allLinks.get(f.url) ?? null,
        status: f.status,
        error: f.error,
      });
  } else {
    for (const f of failures)
      broken.push({ url: f.url, on: null, status: f.status, error: f.error });
  }
  for (const p of pages)
    if (p.redirects.length >= 2) chains.push({ url: p.url, hops: p.redirects.length });
  return { pages, robots: robotsInfo, sitemap, broken, chains, linkCount: allLinks.size };
}

// ---------------------------------------------------------------- issues + score

export const CATEGORIES = {
  content: 'Content',
  technical: 'Technical',
  links: 'Links',
  structured: 'Structured data',
  social: 'Social sharing',
  mobile: 'Mobile',
  speed: 'Speed',
};

const PENALTY = { high: 25, medium: 12, low: 5 };

function issue(category, severity, code, title, detail, fix, urls = [], count = null) {
  return {
    category,
    severity,
    code,
    title,
    detail,
    fix,
    urls: urls.slice(0, 20),
    count: count ?? (urls.length || 1),
  };
}

export function buildIssues(result, { vitals = null } = {}) {
  const { pages, robots, sitemap, broken, chains } = result;
  const out = [];
  const n = pages.length || 1;
  const where = (fn) => pages.filter(fn).map((p) => p.url);

  if (!pages.length) {
    out.push(
      issue(
        'technical',
        'high',
        'unreachable',
        'We couldn’t load your homepage',
        broken[0]?.error ?? `It answered ${broken[0]?.status ?? 'nothing'}.`,
        'Check the website is online and not blocking visitors, then run the audit again.',
      ),
    );
    return out;
  }
  // Content
  const noTitle = where((p) => !p.title);
  if (noTitle.length)
    out.push(
      issue(
        'content',
        'high',
        'title_missing',
        'Pages without a title',
        'Search engines show the title as the blue link.',
        'Give every page a unique <title> of 30–60 characters that says what the page is about.',
        noTitle,
      ),
    );
  const badTitle = where((p) => p.title && (p.title.length < 10 || p.title.length > 65));
  if (badTitle.length)
    out.push(
      issue(
        'content',
        'low',
        'title_length',
        'Titles that are too short or too long',
        'Very short titles waste the space; long ones get cut off in search results.',
        'Aim for 30–60 characters, with your main keyword and business name.',
        badTitle,
      ),
    );
  const noDesc = where((p) => !p.description);
  if (noDesc.length)
    out.push(
      issue(
        'content',
        'medium',
        'description_missing',
        'Pages without a meta description',
        'Google writes its own snippet when there’s no description, often a poor one.',
        'Add a 120–155 character description that makes people want to click. Use “Write it for me” below.',
        noDesc,
      ),
    );
  const badDesc = where(
    (p) => p.description && (p.description.length < 50 || p.description.length > 170),
  );
  if (badDesc.length)
    out.push(
      issue(
        'content',
        'low',
        'description_length',
        'Meta descriptions that are too short or too long',
        'Descriptions over ~160 characters are cut off.',
        'Keep descriptions between 120 and 155 characters.',
        badDesc,
      ),
    );
  const noH1 = where((p) => p.h1.length === 0);
  if (noH1.length)
    out.push(
      issue(
        'content',
        'medium',
        'h1_missing',
        'Pages without a main heading (H1)',
        'The H1 tells visitors and search engines what the page is about.',
        'Add one H1 near the top of each page.',
        noH1,
      ),
    );
  const manyH1 = where((p) => p.h1.length > 1);
  if (manyH1.length)
    out.push(
      issue(
        'content',
        'low',
        'h1_multiple',
        'Pages with more than one H1',
        'Several H1s make the main topic unclear.',
        'Keep one H1 and turn the others into H2 subheadings.',
        manyH1,
      ),
    );
  const dupGroups = (key) => {
    const m = new Map();
    for (const p of pages) if (p[key]) m.set(p[key], [...(m.get(p[key]) ?? []), p.url]);
    return [...m.values()].filter((g) => g.length > 1);
  };
  const dupTitles = dupGroups('title');
  if (dupTitles.length)
    out.push(
      issue(
        'content',
        'medium',
        'title_duplicate',
        'Pages share the same title',
        `${dupTitles.length} title${dupTitles.length > 1 ? 's are' : ' is'} used on more than one page.`,
        'Make each title unique so search engines know which page to show.',
        dupTitles.flat(),
      ),
    );
  const dupDesc = dupGroups('description');
  if (dupDesc.length)
    out.push(
      issue(
        'content',
        'low',
        'description_duplicate',
        'Pages share the same meta description',
        'Duplicate descriptions look like duplicate content.',
        'Write a unique description for each page.',
        dupDesc.flat(),
      ),
    );
  const thin = where((p) => p.words < 150);
  if (thin.length)
    out.push(
      issue(
        'content',
        'low',
        'thin_content',
        'Pages with very little text',
        'Pages under ~150 words rarely rank.',
        'Add useful detail: what you offer, prices, location, FAQs.',
        thin,
      ),
    );
  const altMissing = pages.flatMap((p) => p.imgsMissingAlt.map(() => p.url));
  if (altMissing.length)
    out.push(
      issue(
        'content',
        altMissing.length > 5 ? 'medium' : 'low',
        'img_alt',
        'Images without alt text',
        `${altMissing.length} image${altMissing.length > 1 ? 's have' : ' has'} no alt text, which also hurts screen-reader users.`,
        'Describe each image in a few words in its alt attribute. Use “Write it for me” below.',
        [...new Set(altMissing)],
        altMissing.length,
      ),
    );

  // Technical
  const home = pages[0];
  if (!home.https)
    out.push(
      issue(
        'technical',
        'high',
        'no_https',
        'Your site doesn’t use HTTPS',
        'Browsers mark it “Not secure” and Google ranks it lower.',
        'Turn on a free SSL certificate in your hosting panel and redirect http:// to https://.',
        [home.url],
      ),
    );
  const noCanon = where((p) => !p.canonical);
  if (noCanon.length)
    out.push(
      issue(
        'technical',
        'low',
        'canonical_missing',
        'Pages without a canonical tag',
        'Without it, the same page under different addresses can count as duplicates.',
        'Add <link rel="canonical" href="…"> pointing to the page’s preferred address.',
        noCanon,
      ),
    );
  const noindex = where((p) => p.noindex);
  if (noindex.length)
    out.push(
      issue(
        'technical',
        noindex.includes(home.url) ? 'high' : 'medium',
        'noindex',
        'Pages hidden from search engines (noindex)',
        'These pages ask Google not to list them.',
        'Remove the noindex robots meta tag unless you really want them hidden. (WordPress: Settings → Reading → uncheck “Discourage search engines”.)',
        noindex,
      ),
    );
  if (!robots.found)
    out.push(
      issue(
        'technical',
        'low',
        'robots_missing',
        'No robots.txt file',
        'It isn’t required, but it’s where you point search engines at your sitemap.',
        'Create /robots.txt with “User-agent: *”, “Allow: /” and a “Sitemap:” line.',
      ),
    );
  else if (robots.blocksAll)
    out.push(
      issue(
        'technical',
        'high',
        'robots_blocks_all',
        'robots.txt blocks your whole site',
        '“Disallow: /” stops search engines crawling every page.',
        'Change it to “Allow: /” unless the site is still under construction.',
      ),
    );
  if (!sitemap.found)
    out.push(
      issue(
        'technical',
        'medium',
        'sitemap_missing',
        'No sitemap.xml found',
        'A sitemap helps search engines find all your pages.',
        'Most website builders create one automatically (WordPress: Yoast or Rank Math). Submit it in Google Search Console.',
        [sitemap.url],
      ),
    );
  else if (sitemap.urls === 0)
    out.push(
      issue(
        'technical',
        'low',
        'sitemap_empty',
        'Your sitemap lists no pages',
        '',
        'Regenerate the sitemap in your website builder or SEO plugin.',
        [sitemap.url],
      ),
    );

  // Links
  if (broken.length)
    out.push(
      issue(
        'links',
        broken.length > 3 ? 'high' : 'medium',
        'broken_links',
        'Broken links',
        `${broken.length} link${broken.length > 1 ? 's lead' : ' leads'} to an error page.`,
        'Fix or remove these links; for moved pages, add a 301 redirect to the new address.',
        broken.map((b) => b.url),
      ),
    );
  if (chains.length)
    out.push(
      issue(
        'links',
        'low',
        'redirect_chains',
        'Redirect chains',
        'Links that bounce through 2+ redirects slow visitors down and leak ranking.',
        'Point links straight at the final address.',
        chains.map((c) => c.url),
      ),
    );

  // Structured data
  const badLd = where((p) => p.jsonld.some((j) => !j.valid));
  if (badLd.length)
    out.push(
      issue(
        'structured',
        'high',
        'jsonld_invalid',
        'Structured data with errors',
        'The JSON-LD on these pages can’t be read, so search engines ignore it.',
        'Fix the JSON syntax (missing commas or quotes are common), or regenerate it below.',
        badLd,
      ),
    );
  const types = new Set(pages.flatMap((p) => p.jsonld.flatMap((j) => j.types)));
  if (!types.size)
    out.push(
      issue(
        'structured',
        'medium',
        'jsonld_missing',
        'No structured data',
        'Structured data can earn rich results like star ratings, opening hours and FAQs.',
        'Add LocalBusiness schema to your homepage. We can build it from your business profile below.',
        [home.url],
      ),
    );
  else if (![...types].some((t) => /LocalBusiness|Organization|Restaurant|Store|Service/i.test(t)))
    out.push(
      issue(
        'structured',
        'low',
        'jsonld_no_business',
        'No business details in structured data',
        '',
        'Add LocalBusiness (or Organization) schema with your name, address, phone and hours.',
        [home.url],
      ),
    );

  // Social
  const noOg = where((p) => !p.og.title || !p.og.image);
  if (noOg.length)
    out.push(
      issue(
        'social',
        noOg.includes(home.url) ? 'medium' : 'low',
        'og_missing',
        'Missing OpenGraph tags',
        'Links shared on WhatsApp, Facebook and LinkedIn show without a proper title or picture.',
        'Add og:title, og:description and og:image (1200×630) to each page.',
        noOg,
      ),
    );
  const noTw = where((p) => !p.twitter);
  if (noTw.length)
    out.push(
      issue(
        'social',
        'low',
        'twitter_missing',
        'Missing Twitter/X card',
        '',
        'Add <meta name="twitter:card" content="summary_large_image">.',
        noTw,
      ),
    );

  // Mobile
  const noVp = where((p) => !p.viewport);
  if (noVp.length)
    out.push(
      issue(
        'mobile',
        'high',
        'viewport_missing',
        'Not set up for phones',
        'Without a viewport tag, phones show a tiny desktop page.',
        'Add <meta name="viewport" content="width=device-width, initial-scale=1"> to the <head>.',
        noVp,
      ),
    );
  const noLang = where((p) => !p.lang);
  if (noLang.length)
    out.push(
      issue(
        'mobile',
        'low',
        'lang_missing',
        'Page language not set',
        'Helps browsers translate and screen readers pronounce correctly.',
        'Add lang="en" (or your language) to the <html> tag.',
        noLang,
      ),
    );

  // Speed
  if (vitals) {
    if (vitals.performance != null && vitals.performance < 50)
      out.push(
        issue(
          'speed',
          'high',
          'slow',
          'Your homepage is slow on phones',
          `PageSpeed performance score ${vitals.performance}/100.`,
          'Compress and resize images (WebP), remove unused plugins/scripts, and turn on caching.',
          [home.url],
        ),
      );
    else if (vitals.performance != null && vitals.performance < 90)
      out.push(
        issue(
          'speed',
          'medium',
          'could_be_faster',
          'Your homepage could load faster',
          `PageSpeed performance score ${vitals.performance}/100.`,
          'Compress images, lazy-load images below the fold, and use caching or a CDN.',
          [home.url],
        ),
      );
    const lcp = vitals.field?.lcpMs ?? vitals.lab?.lcpMs;
    if (lcp != null && lcp > 2500)
      out.push(
        issue(
          'speed',
          lcp > 4000 ? 'high' : 'medium',
          'lcp',
          'Main content appears slowly (LCP)',
          `Largest Contentful Paint is ${(lcp / 1000).toFixed(1)} s; good is under 2.5 s.`,
          'Make the main hero image smaller, preload it, and avoid sliders at the top of the page.',
          [home.url],
        ),
      );
    const cls = vitals.field?.cls ?? vitals.lab?.cls;
    if (cls != null && cls > 0.1)
      out.push(
        issue(
          'speed',
          cls > 0.25 ? 'high' : 'medium',
          'cls',
          'Page jumps around while loading (CLS)',
          `Layout shift is ${cls.toFixed(2)}; good is under 0.1.`,
          'Give images and embeds a fixed width and height, and avoid inserting banners above content.',
          [home.url],
        ),
      );
    if (vitals.field?.inpMs != null && vitals.field.inpMs > 200)
      out.push(
        issue(
          'speed',
          vitals.field.inpMs > 500 ? 'high' : 'medium',
          'inp',
          'Slow to respond to taps (INP)',
          `Interaction to Next Paint is ${vitals.field.inpMs} ms; good is under 200 ms.`,
          'Reduce heavy JavaScript (chat widgets, trackers, sliders) and defer what isn’t needed right away.',
          [home.url],
        ),
      );
  }
  // Fraction of pages affected scales page-level penalties.
  for (const i of out) i.weight = Math.max(0.4, Math.min(1, i.urls.length ? i.urls.length / n : 1));
  return out;
}

const WEIGHTS = {
  content: 3,
  technical: 3,
  links: 2,
  speed: 2,
  mobile: 2,
  structured: 1,
  social: 1,
};

export function scoreIssues(issues, { hasSpeed }) {
  const scores = {};
  for (const c of Object.keys(CATEGORIES)) {
    if (c === 'speed' && !hasSpeed) continue;
    const pen = issues
      .filter((i) => i.category === c)
      .reduce((s, i) => s + PENALTY[i.severity] * (i.weight ?? 1), 0);
    scores[c] = Math.max(0, Math.round(100 - pen));
  }
  // Weighted toward what moves rankings most, and pulled down by the weakest area so one bad
  // category can't hide behind six good ones (D-090).
  const keys = Object.keys(scores);
  const total = keys.reduce((s, k) => s + (WEIGHTS[k] ?? 1), 0) || 1;
  const weighted = keys.reduce((s, k) => s + scores[k] * (WEIGHTS[k] ?? 1), 0) / total;
  const min = keys.length ? Math.min(...keys.map((k) => scores[k])) : 100;
  return { scores, score: Math.round(0.6 * weighted + 0.4 * min) };
}

// ---------------------------------------------------------------- PageSpeed

export async function pageSpeed(url) {
  const cfg = await getSetting('toolkit');
  if (!cfg.psi.enabled) return null;
  const key = await getSecret('toolkit.psi.apiKey');
  if (key && env.DEMO_MODE !== 'on') {
    try {
      return await webDriver().psi(url, key, cfg);
    } catch (err) {
      logger.warn({ err: err.message }, 'PageSpeed failed');
      return null;
    }
  }
  return env.DEMO_MODE !== 'off' ? demoPsi(url) : null;
}

// ---------------------------------------------------------------- run

export async function runAudit(auditId) {
  const audit = await db('seo_audits').where({ id: auditId }).first();
  if (!audit || audit.status === 'done') return;
  const site = await db('toolkit_sites').where({ id: audit.site_id }).first();
  if (!site) return;
  const cfg = await getSetting('toolkit');
  await db('seo_audits')
    .where({ id: audit.id })
    .update({ status: 'running', started_at: new Date() });
  try {
    const { result, vitals } = await withSiteDriver(site, async () => {
      const crawled = await crawl(site, { scope: audit.scope, cfg });
      return {
        result: crawled,
        vitals:
          audit.scope === 'full' && crawled.pages.length ? await pageSpeed(site.home_url) : null,
      };
    });
    const issues = buildIssues(result, { vitals });
    const { scores, score } = scoreIssues(issues, { hasSpeed: Boolean(vitals) });
    await db.transaction(async (trx) => {
      if (issues.length)
        await trx('seo_issues').insert(
          issues.map((i) => ({
            workspace_id: audit.workspace_id,
            audit_id: audit.id,
            category: i.category,
            severity: i.severity,
            code: i.code,
            title: i.title,
            detail: i.detail || null,
            fix: i.fix,
            urls: JSON.stringify(i.urls),
            count: i.count,
          })),
        );
      await trx('seo_audits')
        .where({ id: audit.id })
        .update({
          status: 'done',
          finished_at: new Date(),
          pages_scanned: result.pages.length,
          score,
          scores: JSON.stringify(scores),
          vitals: vitals ? JSON.stringify(vitals) : null,
          summary: JSON.stringify({
            issues: {
              high: issues.filter((i) => i.severity === 'high').length,
              medium: issues.filter((i) => i.severity === 'medium').length,
              low: issues.filter((i) => i.severity === 'low').length,
            },
            links: result.linkCount,
            broken: result.broken.length,
            robots: result.robots,
            sitemap: result.sitemap,
            pages: result.pages
              .map((p) => ({
                url: p.url,
                title: p.title,
                description: p.description,
                words: p.words,
                status: p.status,
                imgsMissingAlt: p.imgsMissingAlt.slice(0, 20),
                snippet: p.snippet.slice(0, 300),
              }))
              .slice(0, 50),
          }),
        });
      const upd = { seo_score: score, updated_at: new Date() };
      if (audit.trigger === 'schedule' || site.seo_schedule !== 'off')
        upd.next_seo_at = nextRun(site.seo_schedule);
      await trx('toolkit_sites').where({ id: site.id }).update(upd);
    });
    await emit('toolkit.audit_done', {
      workspaceId: audit.workspace_id,
      siteId: site.id,
      auditId: audit.id,
      score,
      previous: site.seo_score,
      trigger: audit.trigger,
    });
  } catch (err) {
    logger.warn({ err: err.message, auditId }, 'SEO audit failed');
    await db('seo_audits')
      .where({ id: audit.id })
      .update({
        status: 'failed',
        finished_at: new Date(),
        error: String(err.message).slice(0, 300),
      });
  }
}
