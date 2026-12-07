/**
 * Where is a domain's DNS managed? Read its nameservers and name the company (D-101), so the setup wizard
 * can show that company's steps (and the Cloudflare one-click only where it applies) instead of asking a
 * non-technical owner "Where is your domain?".
 */
import { dnsLookup } from '../../adapters/dns/index.js';
import { REGISTRAR_GUIDES } from './mailboxes.js';

/** Nameserver host patterns → REGISTRAR_GUIDES key. */
export const NS_PATTERNS = [
  [/\.ns\.cloudflare\.com$/, 'cloudflare'],
  [/(^|\.)dns-parking\.com$|hostinger/, 'hostinger'],
  [/(^|\.)domaincontrol\.com$/, 'godaddy'],
  [/(^|\.)registrar-servers\.com$/, 'namecheap'],
  [/whogohost/, 'whogohost'],
  [/qservers/, 'qservers'],
  [/truehost/, 'truehost'],
  [/(^|\.)googledomains\.com$|squarespacedns/, 'squarespace'],
  [/awsdns/, 'aws'],
  [/(^|\.)digitalocean\.com$/, 'digitalocean'],
];

/** The company behind a list of nameservers, or null. */
export function hostFromNameservers(ns) {
  for (const [re, key] of NS_PATTERNS) if (ns.some((n) => re.test(n))) return key;
  return null;
}

/**
 * Look up a domain's nameservers (walking up from a subdomain) → { key, label, nameservers } or null
 * when nothing answers. `key` is null for companies we have no guide for; `label` is then their domain.
 */
export async function detectDnsHost(domain) {
  let name = String(domain).toLowerCase();
  for (let i = 0; i < 3 && name.split('.').length >= 2; i++) {
    const results = await dnsLookup('NS', name).catch(() => []);
    const ns = [...new Set(results.flatMap((r) => r.answers))].sort();
    if (ns.length) {
      const key = hostFromNameservers(ns);
      const label = key
        ? REGISTRAR_GUIDES[key].label
        : ns[0].split('.').slice(-2).join('.') || ns[0];
      return { key, label, nameservers: ns.slice(0, 4) };
    }
    name = name.split('.').slice(1).join('.');
  }
  return null;
}
