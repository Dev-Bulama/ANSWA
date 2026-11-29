/**
 * Small fetch wrapper for calls to provider APIs configured by the platform
 * admin (trusted base URLs). User-supplied URLs must use safeFetch instead.
 */
let globalFetch = (...args) => fetch(...args);

/** Tests replace the transport used by every provider adapter (no real network calls). */
export function setProviderFetch(fn) {
  globalFetch = fn ?? ((...args) => fetch(...args));
}
export const getProviderFetch = () => globalFetch;

export async function providerFetch(
  url,
  { method = 'GET', headers = {}, body, timeoutMs = 20_000, fetchImpl, signal } = {},
) {
  const f = fetchImpl ?? globalFetch;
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
    const msg =
      json?.message ||
      json?.error?.message ||
      json?.Message ||
      text.slice(0, 300) ||
      res.statusText;
    const err = new Error(`${res.status} ${msg}`);
    err.status = res.status;
    // 4xx (except 429) won't succeed on retry.
    err.permanent = res.status >= 400 && res.status < 500 && res.status !== 429;
    throw err;
  }
  return { status: res.status, json, text };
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
