/**
 * safeFetch(): the ONLY way to make server-side HTTP requests to user-supplied
 * URLs (crawler, scanners, monitors, outgoing webhooks). Protections:
 *  - http/https only, no credentials in URL, ports limited to 80/443/8080/8443 by default
 *  - DNS resolved by us; every resolved address checked against private/reserved
 *    ranges; the socket connects to the vetted IP (no DNS-rebinding window)
 *  - redirects followed manually (max 5), each hop re-validated
 *  - response size cap and overall timeout
 */
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { AppError } from './errors.js';

const blockedV4 = new net.BlockList();
for (const [addr, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]) {
  blockedV4.addSubnet(addr, prefix, 'ipv4');
}
const blockedV6 = new net.BlockList();
for (const [addr, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['2001:db8::', 32],
  ['100::', 64],
]) {
  blockedV6.addSubnet(addr, prefix, 'ipv6');
}

/** Extract an embedded IPv4 from IPv4-mapped, NAT64 or 6to4 IPv6 addresses. */
function embeddedV4(ip) {
  const lower = ip.toLowerCase();
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return mapped[1];
  const hexMapped = lower.match(/^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexMapped) {
    const hi = parseInt(hexMapped[1], 16);
    const lo = parseInt(hexMapped[2], 16);
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  const nat64 = lower.match(/^64:ff9b::(\d+\.\d+\.\d+\.\d+)$/);
  if (nat64) return nat64[1];
  const sixToFour = lower.match(/^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4}):/);
  if (sixToFour) {
    const hi = parseInt(sixToFour[1], 16);
    const lo = parseInt(sixToFour[2], 16);
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  return null;
}

/** True if the IP must never be contacted from the server. */
export function isBlockedIp(ip) {
  const family = net.isIP(ip);
  if (family === 4) return blockedV4.check(ip, 'ipv4');
  if (family === 6) {
    const v4 = embeddedV4(ip);
    if (v4) return blockedV4.check(v4, 'ipv4');
    return blockedV6.check(ip, 'ipv6');
  }
  return true;
}

const DEFAULT_PORTS = new Set([80, 443, 8080, 8443]);

/**
 * Validate a URL string. Throws AppError(SSRF_BLOCKED) when not allowed.
 * @returns {URL}
 */
export function assertSafeUrl(raw, { allowedPorts = DEFAULT_PORTS } = {}) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new AppError('INVALID_URL', 'That does not look like a valid web address', 400);
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new AppError('SSRF_BLOCKED', 'Only http and https addresses are allowed', 400);
  }
  if (url.username || url.password) {
    throw new AppError('SSRF_BLOCKED', 'Addresses with credentials are not allowed', 400);
  }
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  if (!allowedPorts.has(port)) {
    throw new AppError('SSRF_BLOCKED', `Port ${port} is not allowed`, 400);
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && isBlockedIp(host)) {
    throw new AppError('SSRF_BLOCKED', 'That address points to a private network', 400);
  }
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) {
    throw new AppError('SSRF_BLOCKED', 'That address points to a private network', 400);
  }
  return url;
}

/** Resolve a hostname and return the first public address, or throw. */
export async function resolvePublic(hostname, resolver = dns.lookup) {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (isBlockedIp(host)) throw new AppError('SSRF_BLOCKED', 'Private address', 400);
    return { address: host, family: net.isIP(host) };
  }
  let records;
  try {
    records = await resolver(host, { all: true, verbatim: true });
  } catch {
    throw new AppError('DNS_FAILED', `Could not find the website ${host}`, 400);
  }
  if (!records.length) throw new AppError('DNS_FAILED', `Could not find the website ${host}`, 400);
  // Every record must be public: otherwise an attacker can mix public + private answers.
  for (const r of records) {
    if (isBlockedIp(r.address)) {
      throw new AppError('SSRF_BLOCKED', 'That address points to a private network', 400);
    }
  }
  return records[0];
}

/**
 * @param {string} rawUrl
 * @param {{method?: string, headers?: Record<string,string>, body?: string|Buffer,
 *   timeoutMs?: number, maxBytes?: number, maxRedirects?: number,
 *   resolver?: Function, allowedPorts?: Set<number>}} [opts]
 * @returns {Promise<{status:number, headers:Record<string,string|string[]>, url:string,
 *   redirects:string[], body:Buffer, truncated:boolean, text:()=>string, timingMs:number}>}
 */
export async function safeFetch(rawUrl, opts = {}) {
  const {
    method = 'GET',
    headers = {},
    body,
    timeoutMs = 15_000,
    maxBytes = 5 * 1024 * 1024,
    maxRedirects = 5,
    resolver,
    allowedPorts,
  } = opts;
  const started = Date.now();
  const deadline = started + timeoutMs;
  const redirects = [];
  let current = rawUrl;
  let currentMethod = method;
  let currentBody = body;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const url = assertSafeUrl(current, { allowedPorts });
    const { address, family } = await resolvePublic(url.hostname, resolver);
    const remaining = deadline - Date.now();
    if (remaining <= 0)
      throw new AppError('FETCH_TIMEOUT', 'The website took too long to respond', 504);

    const res = await requestOnce(url, {
      address,
      family,
      method: currentMethod,
      headers,
      body: currentBody,
      timeoutMs: remaining,
      maxBytes,
    });

    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location) {
      if (hop === maxRedirects) throw new AppError('TOO_MANY_REDIRECTS', 'Too many redirects', 400);
      const next = new URL(String(res.headers.location), url).toString();
      redirects.push(next);
      current = next;
      if (
        res.status === 303 ||
        ((res.status === 301 || res.status === 302) && currentMethod === 'POST')
      ) {
        currentMethod = 'GET';
        currentBody = undefined;
      }
      continue;
    }
    return {
      ...res,
      url: url.toString(),
      redirects,
      timingMs: Date.now() - started,
      text: () => res.body.toString('utf8'),
    };
  }
  throw new AppError('TOO_MANY_REDIRECTS', 'Too many redirects', 400);
}

function requestOnce(url, { address, family, method, headers, body, timeoutMs, maxBytes }) {
  const lib = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        protocol: url.protocol,
        hostname: url.hostname.replace(/^\[|\]$/g, ''),
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method,
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; SiteBot/1.0)', ...headers },
        servername: net.isIP(url.hostname) ? undefined : url.hostname,
        // Pin the connection to the address we validated.
        lookup: (_host, _opts, cb) => {
          if (_opts && _opts.all) cb(null, [{ address, family }]);
          else cb(null, address, family);
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        let size = 0;
        let truncated = false;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > maxBytes) {
            truncated = true;
            chunks.push(chunk.subarray(0, chunk.length - (size - maxBytes)));
            res.destroy();
            return;
          }
          chunks.push(chunk);
        });
        const done = () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
            truncated,
          });
        res.on('end', done);
        res.on('close', () => truncated && done());
        res.on('error', reject);
      },
    );
    req.on('timeout', () =>
      req.destroy(new AppError('FETCH_TIMEOUT', 'The website took too long to respond', 504)),
    );
    req.on('error', (err) =>
      reject(
        err instanceof AppError
          ? err
          : new AppError(
              'FETCH_FAILED',
              `Could not reach the website (${err.code || err.message})`,
              502,
            ),
      ),
    );
    if (body) req.write(body);
    req.end();
  });
}
