/**
 * Website Toolkit sites and ownership verification (Phase 9). A site is a domain a workspace wants to
 * audit or watch. Anything beyond a basic one-page SEO check needs the domain verified with:
 *   meta  <meta name="site-verification" content="sv-…"> on the homepage
 *   dns   TXT record  site-verification=sv-…  on the domain
 *   file  /.well-known/site-verification.txt containing sv-…
 * The names are brand-free on purpose: they keep working if the platform is renamed.
 */
import crypto from 'node:crypto';
import net from 'node:net';
import { parse } from 'node-html-parser';
import { db } from '../../db/knex.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { assertSafeUrl } from '../../lib/ssrf.js';
import { getSetting } from '../platform/settings.service.js';
import { webDriver, withSiteDriver } from '../../adapters/web/index.js';
import { emit } from '../../lib/events.js';

export const META_NAME = 'site-verification';
export const TXT_PREFIX = 'site-verification=';
export const FILE_PATH = '/.well-known/site-verification.txt';

const HOST_RE = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** "https://www.Example.com/shop?x" → { domain: 'www.example.com', homeUrl: 'https://www.example.com/' } */
export function normalizeSite(input) {
  let raw = String(input ?? '').trim();
  if (!raw) throw new AppError('INVALID_DOMAIN', 'Enter your website address', 400);
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new AppError('INVALID_DOMAIN', 'That doesn’t look like a website address', 400);
  }
  const domain = url.hostname.toLowerCase().replace(/\.$/, '');
  if (net.isIP(domain) || !HOST_RE.test(domain))
    throw new AppError(
      'INVALID_DOMAIN',
      'Use your website’s domain name, like example.com (not an IP address)',
      400,
    );
  assertSafeUrl(`https://${domain}/`);
  return { domain, homeUrl: `${url.protocol === 'http:' ? 'http' : 'https'}://${domain}/` };
}

/** The apex-ish domain used for email records (drops a leading www.). */
export const mailDomain = (domain) => domain.replace(/^www\./, '');

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

export function serializeSite(s) {
  return {
    id: s.public_id,
    domain: s.domain,
    homeUrl: s.home_url,
    verified: Boolean(s.verified_at),
    simulated: Boolean(s.simulated),
    verifiedAt: s.verified_at,
    verifyMethod: s.verify_method,
    verifyError: s.verify_error,
    verification: {
      token: s.verify_token,
      meta: `<meta name="${META_NAME}" content="${s.verify_token}">`,
      txtName: s.domain,
      txtValue: `${TXT_PREFIX}${s.verify_token}`,
      fileUrl: `${s.home_url.replace(/\/$/, '')}${FILE_PATH}`,
      fileBody: s.verify_token,
    },
    seoSchedule: s.seo_schedule,
    securitySchedule: s.security_schedule,
    seoScore: s.seo_score,
    securityScore: s.security_score,
    createdAt: s.created_at,
  };
}

export async function siteBy(repo, publicId) {
  const s = await repo.table('toolkit_sites').where({ public_id: publicId }).first();
  if (!s) throw notFound('Website');
  return s;
}

export function assertVerified(site, what = 'this check') {
  if (!site.verified_at)
    throw new AppError(
      'SITE_NOT_VERIFIED',
      `Verify that you own ${site.domain} before running ${what}.`,
      409,
      { cta: ['verify'] },
    );
}

export async function addSite(repo, ws, input) {
  const { domain, homeUrl } = normalizeSite(input);
  const cfg = await getSetting('toolkit');
  const n = Number((await repo.table('toolkit_sites').count({ n: '*' }).first()).n);
  if (n >= cfg.maxSites)
    throw new AppError('TOO_MANY_SITES', `You can add up to ${cfg.maxSites} websites.`, 400);
  if (await repo.table('toolkit_sites').where({ domain }).first('id'))
    throw new AppError('DUPLICATE', `${domain} is already in your toolkit.`, 409);
  const public_id = newPublicId();
  await repo.insert('toolkit_sites', {
    public_id,
    domain,
    home_url: homeUrl,
    verify_token: `sv-${crypto.randomBytes(12).toString('hex')}`,
  });
  return repo.table('toolkit_sites').where({ public_id }).first();
}

async function checkMeta(site) {
  const res = await webDriver().fetch(site.home_url, { timeoutMs: 15_000, maxBytes: 2_000_000 });
  if (res.status >= 400) return `Your homepage answered ${res.status}.`;
  const root = parse(res.text());
  const tags = root
    .querySelectorAll('meta')
    .filter((m) => (m.getAttribute('name') ?? '').toLowerCase() === META_NAME);
  if (tags.some((m) => (m.getAttribute('content') ?? '').trim() === site.verify_token)) return null;
  return tags.length
    ? 'We found a verification tag, but its code doesn’t match. Copy the tag again.'
    : 'We couldn’t find the verification tag in your homepage’s <head>. If you use caching, clear it.';
}

async function checkDns(site) {
  const names = [...new Set([site.domain, mailDomain(site.domain)])];
  for (const name of names) {
    const txt = await webDriver().resolveTxt(name);
    if (txt.some((r) => r.trim() === `${TXT_PREFIX}${site.verify_token}`)) return null;
  }
  return 'We couldn’t find the TXT record yet. DNS changes can take up to an hour to appear.';
}

async function checkFile(site) {
  const url = `${site.home_url.replace(/\/$/, '')}${FILE_PATH}`;
  const res = await webDriver().fetch(url, { timeoutMs: 15_000, maxBytes: 4096 });
  if (res.status === 404) return `We couldn’t find ${FILE_PATH} on your website.`;
  if (res.status >= 400) return `${FILE_PATH} answered ${res.status}.`;
  return res.text().trim() === site.verify_token
    ? null
    : 'The file is there, but it should contain only the verification code.';
}

const CHECKS = { meta: checkMeta, dns: checkDns, file: checkFile };

/** Try one method (or all of them). Records the result on the site. */
export async function verifySite(repo, ws, site, method = 'any') {
  const methods = method === 'any' ? ['meta', 'dns', 'file'] : [method];
  const errors = [];
  for (const m of methods) {
    let problem;
    try {
      problem = await withSiteDriver(site, () => CHECKS[m](site));
    } catch (err) {
      problem = err.message;
    }
    if (!problem) {
      await repo.table('toolkit_sites').where({ id: site.id }).update({
        verified_at: new Date(),
        verify_method: m,
        verify_error: null,
        updated_at: new Date(),
      });
      const fresh = await repo.table('toolkit_sites').where({ id: site.id }).first();
      await emit('toolkit.site_verified', { workspaceId: ws.id, siteId: site.id });
      return { verified: true, method: m, site: fresh };
    }
    errors.push(problem);
  }
  const error = errors.join(' ').slice(0, 300);
  await repo.table('toolkit_sites').where({ id: site.id }).update({ verify_error: error });
  return {
    verified: false,
    error,
    site: await repo.table('toolkit_sites').where({ id: site.id }).first(),
  };
}

/** Next run of a weekly/monthly schedule. */
export function nextRun(schedule, from = new Date()) {
  if (schedule === 'weekly') return new Date(from.getTime() + 7 * 86400_000);
  if (schedule === 'monthly') return new Date(from.getTime() + 30 * 86400_000);
  return null;
}

/** Every verified site (used by scheduled re-audits). Unscoped: jobs only. */
export function dueSites(column, now = new Date()) {
  return db('toolkit_sites').whereNotNull('verified_at').where(column, '<=', now).limit(100);
}

export { json };
