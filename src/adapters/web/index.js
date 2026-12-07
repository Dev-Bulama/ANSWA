/**
 * Network layer of the Website Toolkit (Phase 9). Everything that touches a customer's website or a
 * Google API goes through `webDriver()`, so tests can swap any part with `setWebDriver({...})`.
 *
 *   fetch(url, opts)          safeFetch (SSRF-safe, pinned IPs, size + time caps)
 *   resolveTxt(host)          DNS TXT records → string[] (joined chunks); [] when none
 *   tls(host)                 certificate + protocol of host:443 (connects to a vetted public IP)
 *   rdap(domain, cfg)         registration expiry via RDAP
 *   psi(url, key, cfg)        PageSpeed Insights v5 (lab score + CrUX field data)
 *   safeBrowsing(urls, key, cfg)  Safe Browsing Lookup API → [{ url, threat }]
 *
 * PageSpeed and Safe Browsing need an admin API key; without one Demo Mode answers with
 * deterministic sample data (marked `demo`), otherwise the check is skipped.
 */
import dns from 'node:dns/promises';
import { AsyncLocalStorage } from 'node:async_hooks';
import tlsLib from 'node:tls';
import crypto from 'node:crypto';
import { safeFetch, resolvePublic, assertSafeUrl } from '../../lib/ssrf.js';
import { providerFetch } from '../http.js';
import { AppError } from '../../lib/errors.js';
import { simulatedDriver } from './simulated.js';

function tlsInspect(host, { timeoutMs = 10_000 } = {}) {
  assertSafeUrl(`https://${host}/`);
  return resolvePublic(host).then(
    ({ address }) =>
      new Promise((resolve, reject) => {
        const socket = tlsLib.connect({
          host: address,
          port: 443,
          servername: host,
          rejectUnauthorized: false,
          timeout: timeoutMs,
        });
        const done = (fn) => {
          socket.removeAllListeners();
          socket.destroy();
          fn();
        };
        socket.once('secureConnect', () => {
          const cert = socket.getPeerCertificate(true);
          const chain = [];
          for (let c = cert, i = 0; c && i < 6; c = c.issuerCertificate, i++) {
            chain.push(c.subject?.CN ?? c.subject?.O ?? '?');
            if (c.issuerCertificate === c) break;
          }
          const info = {
            authorized: socket.authorized,
            error: socket.authorizationError ? String(socket.authorizationError) : null,
            protocol: socket.getProtocol(),
            cipher: socket.getCipher()?.name ?? null,
            validFrom: cert.valid_from ? new Date(cert.valid_from) : null,
            validTo: cert.valid_to ? new Date(cert.valid_to) : null,
            issuer: cert.issuer?.O ?? cert.issuer?.CN ?? null,
            subject: cert.subject?.CN ?? null,
            altNames: String(cert.subjectaltname ?? '')
              .split(',')
              .map((s) => s.trim().replace(/^DNS:/, ''))
              .filter(Boolean),
            chain,
          };
          done(() => resolve(info));
        });
        socket.once('timeout', () =>
          done(() => reject(new AppError('TLS_TIMEOUT', 'The secure connection timed out', 504))),
        );
        socket.once('error', (err) =>
          done(() =>
            reject(new AppError('TLS_FAILED', `Secure connection failed: ${err.message}`, 502)),
          ),
        );
      }),
  );
}

async function resolveTxt(host) {
  try {
    return (await dns.resolveTxt(host)).map((chunks) => chunks.join(''));
  } catch (err) {
    if (['ENODATA', 'ENOTFOUND', 'NXDOMAIN'].includes(err.code)) return [];
    throw new AppError('DNS_FAILED', `DNS lookup failed for ${host}`, 502);
  }
}

async function rdap(domain, cfg) {
  const res = await safeFetch(`${cfg.rdapBase}${encodeURIComponent(domain)}`, {
    headers: { accept: 'application/rdap+json, application/json' },
    timeoutMs: 15_000,
    maxBytes: 512 * 1024,
  });
  if (res.status === 404) return { found: false };
  if (res.status >= 400) throw new AppError('RDAP_FAILED', `RDAP answered ${res.status}`, 502);
  let j;
  try {
    j = JSON.parse(res.text());
  } catch {
    throw new AppError('RDAP_FAILED', 'RDAP answered something unreadable', 502);
  }
  const ev = (name) => j.events?.find((e) => e.eventAction === name)?.eventDate ?? null;
  const registrar = j.entities
    ?.find((e) => e.roles?.includes('registrar'))
    ?.vcardArray?.[1]?.find((v) => v[0] === 'fn')?.[3];
  return {
    found: true,
    expiresAt: ev('expiration') ? new Date(ev('expiration')) : null,
    registeredAt: ev('registration') ? new Date(ev('registration')) : null,
    registrar: registrar ?? null,
  };
}

const num = (v) => (v == null ? null : Number(v));

async function psi(url, key, cfg) {
  const q = new URLSearchParams({ url, key, strategy: cfg.psi.strategy || 'mobile' });
  for (const c of ['PERFORMANCE', 'SEO', 'ACCESSIBILITY', 'BEST_PRACTICES'])
    q.append('category', c);
  const r = await providerFetch(`${cfg.psi.apiBase}?${q}`, { timeoutMs: 90_000 });
  if (!r.ok)
    throw new AppError('PSI_FAILED', r.json?.error?.message ?? `PageSpeed ${r.status}`, 502);
  const j = r.json ?? {};
  const cats = j.lighthouseResult?.categories ?? {};
  const audits = j.lighthouseResult?.audits ?? {};
  const field = j.loadingExperience?.metrics ?? {};
  const pct = (k) => num(field[k]?.percentile);
  const cls = pct('CUMULATIVE_LAYOUT_SHIFT_SCORE');
  return {
    performance: cats.performance ? Math.round(cats.performance.score * 100) : null,
    seo: cats.seo ? Math.round(cats.seo.score * 100) : null,
    accessibility: cats.accessibility ? Math.round(cats.accessibility.score * 100) : null,
    bestPractices: cats['best-practices'] ? Math.round(cats['best-practices'].score * 100) : null,
    lab: {
      lcpMs: num(audits['largest-contentful-paint']?.numericValue),
      cls: num(audits['cumulative-layout-shift']?.numericValue),
      tbtMs: num(audits['total-blocking-time']?.numericValue),
    },
    // CrUX percentiles (p75). CLS comes as an integer ×100.
    field: Object.keys(field).length
      ? {
          lcpMs: pct('LARGEST_CONTENTFUL_PAINT_MS'),
          inpMs: pct('INTERACTION_TO_NEXT_PAINT'),
          cls: cls == null ? null : cls / 100,
          category: j.loadingExperience?.overall_category ?? null,
        }
      : null,
  };
}

async function safeBrowsing(urls, key, cfg) {
  const r = await providerFetch(`${cfg.safeBrowsing.apiBase}?key=${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client: { clientId: 'site-toolkit', clientVersion: '1.0' },
      threatInfo: {
        threatTypes: [
          'MALWARE',
          'SOCIAL_ENGINEERING',
          'UNWANTED_SOFTWARE',
          'POTENTIALLY_HARMFUL_APPLICATION',
        ],
        platformTypes: ['ANY_PLATFORM'],
        threatEntryTypes: ['URL'],
        threatEntries: urls.map((url) => ({ url })),
      },
    }),
  });
  if (!r.ok)
    throw new AppError(
      'SAFE_BROWSING_FAILED',
      r.json?.error?.message ?? `Safe Browsing ${r.status}`,
      502,
    );
  return (r.json?.matches ?? []).map((m) => ({ url: m.threat?.url, threat: m.threatType }));
}

/** Deterministic sample PageSpeed numbers for Demo Mode (same domain → same numbers). */
export function demoPsi(url) {
  const h = crypto.createHash('sha256').update(new URL(url).hostname).digest();
  const perf = 55 + (h[0] % 40);
  return {
    demo: true,
    performance: perf,
    seo: 70 + (h[1] % 30),
    accessibility: 65 + (h[2] % 35),
    bestPractices: 70 + (h[3] % 30),
    lab: { lcpMs: 4200 - perf * 30, cls: (h[4] % 20) / 100, tbtMs: 600 - perf * 5 },
    field: null,
  };
}

const REAL = { fetch: safeFetch, resolveTxt, tls: tlsInspect, rdap, psi, safeBrowsing };
let driver = { ...REAL };

const scoped = new AsyncLocalStorage();

export const webDriver = () => scoped.getStore() ?? driver;

/** Run `fn` against the right network for `site`: simulated demo sites never touch the internet. */
export function withSiteDriver(site, fn) {
  if (!site?.simulated) return fn();
  return scoped.run(
    { ...driver, psi: async (url) => demoPsi(url), ...simulatedDriver(site.domain) },
    fn,
  );
}

/** Tests replace parts of the network layer; `setWebDriver()` restores the real one. */
export function setWebDriver(overrides) {
  driver = overrides ? { ...REAL, ...overrides } : { ...REAL };
}
