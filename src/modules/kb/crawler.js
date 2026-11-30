/**
 * Website discovery for knowledge sources: robots.txt, sitemaps, same-site
 * link crawling. All requests go through safeFetch (SSRF-safe); tests inject
 * a fake fetcher with setFetcher().
 */
import { safeFetch } from '../../lib/ssrf.js';

export const CRAWLER_UA = 'Mozilla/5.0 (compatible; KnowledgeBot/1.0; +knowledge-base crawler)';

let fetcher = (url, opts = {}) =>
  safeFetch(url, {
    timeoutMs: 15_000,
    maxBytes: 3 * 1024 * 1024,
    ...opts,
    headers: {
      'user-agent': CRAWLER_UA,
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.5',
      ...(opts.headers ?? {}),
    },
  });

export const getFetcher = () => fetcher;
export function setFetcher(fn) {
  fetcher = fn;
}

/** Parse robots.txt rules that apply to us (group "*" or our bot name). */
export function parseRobots(text) {
  const groups = [];
  let current = null;
  const sitemaps = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const [k, ...rest] = line.split(':');
    const key = k.trim().toLowerCase();
    const value = rest.join(':').trim();
    if (key === 'sitemap') sitemaps.push(value);
    else if (key === 'user-agent') {
      if (!current || current.rules.length) groups.push((current = { agents: [], rules: [] }));
      current.agents.push(value.toLowerCase());
    } else if ((key === 'allow' || key === 'disallow') && current)
      current.rules.push({ allow: key === 'allow', path: value });
  }
  const mine =
    groups.find((g) => g.agents.some((a) => a.includes('answabot'))) ??
    groups.find((g) => g.agents.includes('*'));
  return { rules: mine?.rules ?? [], sitemaps };
}

/** Longest-match robots.txt evaluation (supports * and $). */
export function robotsAllows(robots, url) {
  const path = (() => {
    const u = new URL(url);
    return u.pathname + u.search;
  })();
  let best = null;
  for (const r of robots.rules) {
    if (!r.path) continue;
    const re = new RegExp(
      `^${r.path
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*')
        .replace(/\\\$$/, '$')}`,
    );
    if (
      re.test(path) &&
      (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))
    )
      best = r;
  }
  return !best || best.allow;
}

export async function fetchRobots(origin) {
  try {
    const res = await fetcher(`${origin}/robots.txt`);
    if (res.status >= 400) return { rules: [], sitemaps: [] };
    return parseRobots(res.text());
  } catch {
    return { rules: [], sitemaps: [] };
  }
}

/** URLs from sitemap(s), following sitemap indexes (bounded). */
export async function sitemapUrls(sitemapList, { limit = 1000, maxSitemaps = 6 } = {}) {
  const urls = [];
  const queue = [...sitemapList];
  const seen = new Set();
  while (queue.length && seen.size < maxSitemaps && urls.length < limit) {
    const sm = queue.shift();
    if (seen.has(sm)) continue;
    seen.add(sm);
    let res;
    try {
      res = await fetcher(sm);
    } catch {
      continue;
    }
    if (res.status >= 400) continue;
    const xml = res.text();
    const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) =>
      m[1].replace(/&amp;/g, '&'),
    );
    if (/<sitemapindex/i.test(xml)) queue.push(...locs);
    else urls.push(...locs);
  }
  return [...new Set(urls)].slice(0, limit);
}

const SKIP_EXT =
  /\.(jpg|jpeg|png|gif|webp|svg|ico|pdf|zip|rar|mp4|mp3|mov|avi|css|js|json|xml|woff2?|ttf|eot|docx?|xlsx?|pptx?)$/i;

/** Normalise a URL for de-duplication and decide if it belongs to the site. */
export function normalizeUrl(url, origin) {
  try {
    const u = new URL(url);
    u.hash = '';
    for (const p of [...u.searchParams.keys()])
      if (/^(utm_|fbclid|gclid|ref$)/.test(p)) u.searchParams.delete(p);
    if (
      u.origin !== origin &&
      u.origin.replace('://www.', '://') !== origin.replace('://www.', '://')
    )
      return null;
    if (SKIP_EXT.test(u.pathname)) return null;
    if (
      /\/(wp-admin|wp-login|cart|checkout|account|login|logout|signin|register)\b/i.test(u.pathname)
    )
      return null;
    return u.toString().replace(/\/$/, u.pathname === '/' ? '/' : '');
  } catch {
    return null;
  }
}
