/**
 * Small fetch wrapper for calls to provider APIs configured by the platform
 * admin (trusted base URLs). User-supplied URLs must use safeFetch instead.
 */
export async function providerFetch(
  url,
  { method = 'GET', headers = {}, body, timeoutMs = 20_000, fetchImpl = fetch } = {},
) {
  const res = await fetchImpl(url, {
    method,
    headers,
    body,
    signal: AbortSignal.timeout(timeoutMs),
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
