/**
 * DNS lookups for the email DNS checker (Phase 9B). Each question is asked to several public resolvers
 * so the checker can tell "propagating" (some resolvers already see the new record) from "missing".
 *
 *   lookup(type, fqdn) → [{ server, answers: string[] }] (the public resolvers, plus the domain's own
 *   authoritative nameserver when reachable)
 *     TXT  answers are the joined strings of each record
 *     MX   answers are "priority host" (host lower-case, no trailing dot)
 *     CNAME answers are target hosts
 *     A     answers are IPv4 addresses (used to spot Cloudflare-proxied CNAMEs)
 *
 * Seeded demo domains (D-091 pattern) answer from their stored `sim_dns` map inside `withSimulatedDns`.
 * Tests swap the network with `setDnsLookup(fn)`.
 */
import dns from 'node:dns';
import { AsyncLocalStorage } from 'node:async_hooks';
import { dohAsk, DOH_ENDPOINTS } from './doh.js';

export const RESOLVERS = ['1.1.1.1', '8.8.8.8', '9.9.9.9'];

const clean = (h) =>
  String(h ?? '')
    .toLowerCase()
    .replace(/\.$/, '');

async function ask(server, type, fqdn) {
  const r = new dns.promises.Resolver({ timeout: 3000, tries: 1 });
  if (server) r.setServers([server]);
  try {
    if (type === 'TXT') return (await r.resolveTxt(fqdn)).map((chunks) => chunks.join(''));
    if (type === 'MX')
      return (await r.resolveMx(fqdn)).map((m) => `${m.priority} ${clean(m.exchange)}`);
    if (type === 'CNAME') return (await r.resolveCname(fqdn)).map(clean);
    if (type === 'NS') return (await r.resolveNs(fqdn)).map(clean);
    if (type === 'A') return await r.resolve4(fqdn);
    return [];
  } catch (err) {
    if (['ENODATA', 'ENOTFOUND', 'ENOTIMP', 'EREFUSED'].includes(err.code)) return [];
    throw err;
  }
}

// The zone's own nameservers (IPs), cached for a few minutes per zone.
const authCache = new Map();
const AUTH_TTL = 10 * 60_000;

/** IPs of the authoritative nameservers for the zone that holds `fqdn` (walks up the labels). */
async function authoritativeIps(fqdn) {
  const labels = fqdn.split('.');
  for (let i = 0; i < labels.length - 1; i++) {
    const zone = labels.slice(i).join('.');
    const hit = authCache.get(zone);
    if (hit && hit.at > Date.now() - AUTH_TTL) return hit.ips;
    let ns = [];
    try {
      ns = await dohAsk(DOH_ENDPOINTS['8.8.8.8'], 'NS', zone);
    } catch {
      for (const server of [RESOLVERS[0], null]) {
        try {
          ns = await ask(server, 'NS', zone);
          break;
        } catch {
          // try the next resolver
        }
      }
    }
    if (!ns.length) continue;
    const ips = [];
    for (const host of ns.slice(0, 2)) {
      try {
        const v4 = await dohAsk(DOH_ENDPOINTS['8.8.8.8'], 'A', host).catch(() =>
          dns.promises.resolve4(host),
        );
        ips.push(...v4.slice(0, 1));
      } catch {
        // skip this nameserver
      }
    }
    authCache.set(zone, { at: Date.now(), ips });
    return ips;
  }
  return [];
}

// A transport that just failed for a resolver is skipped for a few minutes, so a blocked route costs one
// timeout, not one per record.
const down = new Map();
const DOWN_MS = 5 * 60_000;
const isDown = (k) => (down.get(k) ?? 0) > Date.now();

async function askResolver(server, type, fqdn) {
  const endpoint = DOH_ENDPOINTS[server];
  if (endpoint && !isDown(`https ${server}`)) {
    try {
      return { server, via: 'https', answers: await dohAsk(endpoint, type, fqdn) };
    } catch {
      down.set(`https ${server}`, Date.now() + DOWN_MS);
    }
  }
  if (!isDown(`udp ${server}`)) {
    try {
      return { server, via: 'udp', answers: await ask(server, type, fqdn) };
    } catch (err) {
      if (err.code === 'ETIMEOUT' || err.code === 'ECONNREFUSED')
        down.set(`udp ${server}`, Date.now() + DOWN_MS);
    }
  }
  return { server, answers: [], error: true };
}

async function realLookup(type, fqdn) {
  // Each public resolver over HTTPS first (shared hosts often block or intercept plain DNS and answer
  // from a stale cache), then over plain DNS if HTTPS can't reach it. All resolvers are asked at once.
  const out = await Promise.all(RESOLVERS.map((server) => askResolver(server, type, fqdn)));
  // Ask the domain's own nameservers too (no caches in between): a record the owner just added shows as
  // "propagating" right away instead of "missing" while public resolvers still remember the old answer.
  try {
    const [ip] = await authoritativeIps(fqdn);
    const answers = ip ? await ask(ip, type, fqdn) : [];
    // Only positive answers count: an empty one could come from a parent zone's referral.
    if (answers.length) out.push({ server: `authoritative ${ip}`, answers });
  } catch {
    // not reachable from this server: public resolvers decide alone
  }
  // If no public resolver answered (egress blocked), fall back to the system resolver.
  if (out.every((o) => o.error)) {
    try {
      return [{ server: 'system', answers: await ask(null, type, fqdn) }];
    } catch {
      return [{ server: 'system', answers: [], error: true }];
    }
  }
  return out.filter((o) => !o.error);
}

let impl = realLookup;
const scope = new AsyncLocalStorage();

export function setDnsLookup(fn) {
  impl = fn ?? realLookup;
}

export function dnsLookup(type, fqdn) {
  return (scope.getStore() ?? impl)(type, clean(fqdn));
}

/**
 * A simulated resolver for a demo domain. `map` is { "TXT _dmarc.example.ng": ["v=DMARC1; p=none"], … };
 * keys listed in `map._partial` are only visible to the first resolver (shown as "propagating").
 */
export function simulatedLookup(map = {}) {
  const partial = new Set(map._partial ?? []);
  return async (type, fqdn) => {
    const key = `${type} ${clean(fqdn)}`;
    const answers = map[key] ?? [];
    return RESOLVERS.map((server, i) => ({
      server,
      answers: partial.has(key) && i > 0 ? [] : answers,
    }));
  };
}

/** Run `fn` with the right DNS for `domain` (simulated demo domains never touch real DNS). */
export function withDomainDns(domain, fn) {
  if (!domain?.simulated) return fn();
  const map =
    typeof domain.sim_dns === 'string' ? JSON.parse(domain.sim_dns) : (domain.sim_dns ?? {});
  return scope.run(simulatedLookup(map), fn);
}
