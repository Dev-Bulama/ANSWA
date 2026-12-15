/**
 * Small fetch wrapper for calls to provider APIs configured by the platform
 * admin (trusted base URLs). User-supplied URLs must use safeFetch instead.
 */
import http from 'node:http';
import https from 'node:https';

let globalFetch = (...args) => fetch(...args);
let swapped = false;

/** Tests replace the transport used by every provider adapter (no real network calls). */
export function setProviderFetch(fn) {
  globalFetch = fn ?? ((...args) => fetch(...args));
  swapped = Boolean(fn);
}
export const getProviderFetch = () => globalFetch;

export async function providerFetch(
  url,
  { method = 'GET', headers = {}, body, timeoutMs = 20_000, fetchImpl, signal, ipv4 = false } = {},
) {
  // ipv4: connect over IPv4 only (providers that whitelist one IPv4 address, D-147).
  const f = fetchImpl ?? (ipv4 && !swapped ? ipv4Fetch : globalFetch);
  const timeout = AbortSignal.timeout(timeoutMs);
  const res = await f(url, {
    method,
    headers,
    body,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const found =
      json?.message ||
      json?.errors?.[0]?.detail ||
      json?.errors?.[0]?.title ||
      json?.error?.message ||
      json?.Message ||
      text.slice(0, 300) ||
      res.statusText;
    // Some providers nest an object here: show it as text, never "[object Object]".
    const msg = typeof found === 'string' ? found : JSON.stringify(found).slice(0, 300);
    const err = new Error(`${res.status} ${msg}`);
    err.status = res.status;
    // 4xx (except 429) won't succeed on retry.
    err.permanent = res.status >= 400 && res.status < 500 && res.status !== 429;
    // The parsed error body, for callers that branch on provider error codes.
    err.body = json;
    throw err;
  }
  return { status: res.status, json, text };
}

/**
 * A minimal fetch over IPv4 only. Node's fetch picks IPv6 when the host has an AAAA record, and
 * shared hosting often has a different outgoing IPv6 address than the IPv4 a provider whitelisted.
 * @param {string} url
 * @param {{ method?: string, headers?: Record<string,string>, body?: string, signal?: AbortSignal }} init
 * @returns {Promise<Response>}
 */
export function ipv4Fetch(url, { method = 'GET', headers = {}, body, signal } = {}) {
  const u = new URL(url);
  const lib = u.protocol === 'http:' ? http : https;
  return new Promise((resolve, reject) => {
    const req = lib.request(u, { method, headers, family: 4, signal }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => {
        const status = res.statusCode ?? 0;
        const noBody = status === 204 || status === 304 || method === 'HEAD';
        resolve(
          new Response(noBody ? null : Buffer.concat(chunks), {
            status,
            statusText: res.statusMessage,
          }),
        );
      });
    });
    req.on('error', reject);
    if (body != null) req.write(body);
    req.end();
  });
}

export const toList = (v) => (Array.isArray(v) ? v : [v]);

/** Parse "Name <a@b.c>" → { name, email }. */
export function parseAddress(addr) {
  const m = String(addr).match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  return m
    ? { name: m[1].replace(/^"|"$/g, ''), email: m[2] }
    : { name: '', email: String(addr).trim() };
}

/** Errors that a retry on another provider might fix (rate limits, outages, timeouts, network). */
export function isTransient(err) {
  if (!err) return false;
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true;
  const status = err.status ?? err.statusCode;
  if (status === 429 || (status >= 500 && status < 600)) return true;
  return !status && /fetch failed|ECONN|ENOTFOUND|socket|network/i.test(String(err.message));
}

/** Read an SSE response body and yield parsed `data:` payloads (string). */
export async function* sseData(res) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const raw = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const data = raw
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trimStart())
        .join('\n');
      if (data) yield data;
    }
  }
}

/** Download binary content (media) from a provider; returns { buffer, mime }. */
export async function providerFetchBinary(
  url,
  { headers = {}, timeoutMs = 30_000, maxBytes = 16 * 1024 * 1024 } = {},
) {
  const res = await globalFetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) {
    const err = new Error(`${res.status} media download failed`);
    err.status = res.status;
    throw err;
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length > maxBytes)
    throw Object.assign(new Error('Media too large'), { permanent: true });
  return {
    buffer,
    mime: (res.headers.get('content-type') ?? 'application/octet-stream').split(';')[0],
  };
}

/** application/x-www-form-urlencoded body from an object (arrays repeat the key). */
export function formBody(obj) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) {
    if (v == null) continue;
    for (const x of Array.isArray(v) ? v : [v]) p.append(k, String(x));
  }
  return p.toString();
}
