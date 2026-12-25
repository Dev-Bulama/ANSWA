/**
 * JSON API client. Sends the CSRF token (double-submit cookie) on writes and
 * turns error responses into ApiError with code, message and field errors.
 */
export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error?.message || `Request failed (${status})`);
    this.status = status;
    this.code = body?.error?.code;
    this.fields = body?.error?.details?.fields ?? {};
    this.details = body?.error?.details;
    this.cta = body?.error?.cta;
  }
}

function csrfToken() {
  const m = document.cookie.match(/(?:^|;\s*)csrf_token=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : '';
}

/** A readable message for an error that came back as an HTML page instead of our JSON. */
export function plainError(status) {
  if (status === 413) return 'That file is too large to upload.';
  if (status === 502 || status === 503)
    return 'The server is busy or restarting. Please try again in a minute.';
  if (status === 504 || status === 524)
    return 'The server took too long to answer. Please try again.';
  return `Something went wrong (error ${status}). Please try again.`;
}

export async function api(path, { method = 'GET', body, headers = {}, raw = false } = {}) {
  const init = {
    method,
    credentials: 'same-origin',
    headers: { Accept: 'application/json', ...headers },
  };
  if (method !== 'GET' && method !== 'HEAD') init.headers['X-CSRF-Token'] = csrfToken();
  if (body !== undefined) {
    if (raw) {
      init.body = body;
    } else {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
  }
  let res;
  try {
    res = await fetch(`/api${path}`, init);
  } catch {
    throw new ApiError(0, {
      error: {
        code: 'NETWORK',
        message: 'Couldn’t reach the server. Check your internet connection and try again.',
      },
    });
  }
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // Not JSON: an error page from the hosting proxy or CDN (timeout, restart, upload too big).
    data = { error: { code: `HTTP_${res.status}`, message: plainError(res.status) } };
    if (res.ok) throw new ApiError(502, data);
  }
  if (!res.ok) {
    const err = new ApiError(res.status, data);
    if (res.status === 401 && !path.startsWith('/auth'))
      window.dispatchEvent(new CustomEvent('auth:expired'));
    if (res.status === 402 && err.code === 'PLAN_LIMIT')
      window.dispatchEvent(
        new CustomEvent('plan:limit', { detail: { message: err.message, details: err.details } }),
      );
    throw err;
  }
  return data;
}

api.get = (p) => api(p);
api.post = (p, body) => api(p, { method: 'POST', body: body ?? {} });
api.patch = (p, body) => api(p, { method: 'PATCH', body });
api.put = (p, body) => api(p, { method: 'PUT', body });
api.del = (p, body) => api(p, { method: 'DELETE', body });
// Same as del: both spellings are used across the SPA.
api.delete = api.del;

/**
 * POST and read a Server-Sent Events response, calling onEvent({event, data}) per event.
 * Used by the playground for streaming answers.
 */
export async function streamPost(path, body, onEvent, { signal } = {}) {
  const res = await fetch(`/api${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      'X-CSRF-Token': csrfToken(),
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new ApiError(res.status, text ? JSON.parse(text) : null);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const event = block.match(/^event: (.+)$/m)?.[1];
      const data = block.match(/^data: (.+)$/m)?.[1];
      if (event) onEvent({ event, data: data ? JSON.parse(data) : null });
    }
  }
}

/** Upload a file as the raw request body (one file per request). */
export function uploadRaw(path, file) {
  return api(path, {
    method: 'POST',
    body: file,
    raw: true,
    headers: {
      'Content-Type': file.type || 'application/octet-stream',
      'X-Filename': encodeURIComponent(file.name),
    },
  });
}
