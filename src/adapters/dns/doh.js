/**
 * DNS over HTTPS (JSON API) for the email DNS checker. Shared hosts often block or intercept plain DNS
 * (UDP port 53) and answer from a stale local cache, so a record that every public resolver already
 * sees stays "missing" on the server (D-101). HTTPS to the same public resolvers gets through.
 *
 *   dohAsk(endpoint, type, fqdn) → answers in the same shape as the UDP lookups (see index.js)
 *   Throws when the endpoint can't be reached or doesn't answer in the DoH JSON format.
 */
import { providerFetch } from '../http.js';

/** The JSON endpoints of the public resolvers the checker asks (keyed by their UDP address). */
export const DOH_ENDPOINTS = {
  '1.1.1.1': 'https://cloudflare-dns.com/dns-query',
  '8.8.8.8': 'https://dns.google/resolve',
  '9.9.9.9': 'https://dns.quad9.net:5053/dns-query',
};

const TYPE_CODES = { A: 1, NS: 2, CNAME: 5, MX: 15, TXT: 16 };

const clean = (h) =>
  String(h ?? '')
    .toLowerCase()
    .replace(/\.$/, '');

/** `"v=DKIM1; k=rsa; " "p=MIIB…"` → `v=DKIM1; k=rsa; p=MIIB…` (quoted chunks joined, escapes undone). */
export function joinTxt(data) {
  const s = String(data ?? '');
  const chunks = [...s.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);
  const text = chunks.length ? chunks.join('') : s;
  return text
    .replace(/\\(\d{3})/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/\\(.)/g, '$1');
}

export async function dohAsk(endpoint, type, fqdn, { fetchImpl, timeoutMs = 5000 } = {}) {
  const code = TYPE_CODES[type];
  if (!code) return [];
  const url = `${endpoint}?name=${encodeURIComponent(fqdn)}&type=${type}`;
  const { json } = await providerFetch(url, {
    headers: { accept: 'application/dns-json' },
    timeoutMs,
    fetchImpl,
  });
  if (typeof json?.Status !== 'number') throw new Error('Not a DNS-over-HTTPS answer');
  // 0 = found, 3 = no such name; anything else (SERVFAIL, REFUSED) is an error for this resolver.
  if (json.Status === 3) return [];
  if (json.Status !== 0) throw new Error(`DNS status ${json.Status}`);
  const rows = (json.Answer ?? []).filter((a) => a.type === code);
  if (type === 'TXT') return rows.map((a) => joinTxt(a.data));
  if (type === 'MX')
    return rows.map((a) => {
      const [prio, host] = String(a.data).trim().split(/\s+/);
      return `${prio} ${clean(host)}`;
    });
  if (type === 'A') return rows.map((a) => String(a.data));
  return rows.map((a) => clean(a.data));
}
