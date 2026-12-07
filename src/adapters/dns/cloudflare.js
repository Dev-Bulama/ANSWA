/**
 * Cloudflare API v4 client for a business's own scoped API token (Zone → DNS Edit + Email Routing).
 * Used to add the email DNS records in one click and, for Option B, to set up Email Routing forwards.
 * The token is the customer's; it's stored encrypted on the email domain and never logged.
 */
import { providerFetch } from '../http.js';
import { AppError } from '../../lib/errors.js';

export function cloudflareClient(
  { token, baseUrl = 'https://api.cloudflare.com/client/v4' },
  fetchImpl,
) {
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const call = async (path, opts = {}) => {
    try {
      const { json } = await providerFetch(`${baseUrl}${path}`, { headers, fetchImpl, ...opts });
      return json?.result;
    } catch (err) {
      const msg = err.body?.errors?.[0]?.message ?? err.message;
      throw new AppError(
        'CLOUDFLARE_ERROR',
        `Cloudflare said: ${msg}`,
        err.status === 403 ? 403 : 502,
      );
    }
  };
  return {
    verifyToken: () => call('/user/tokens/verify'),
    async zone(domain) {
      const zones = await call(`/zones?name=${encodeURIComponent(domain)}`);
      return zones?.[0] ?? null;
    },
    listRecords: (zoneId, { type, name } = {}) => {
      const q = new URLSearchParams({ per_page: '100' });
      if (type) q.set('type', type);
      if (name) q.set('name', name);
      return call(`/zones/${zoneId}/dns_records?${q}`);
    },
    createRecord: (zoneId, r) =>
      call(`/zones/${zoneId}/dns_records`, {
        method: 'POST',
        body: JSON.stringify({
          type: r.type,
          name: r.name,
          content: r.content,
          ttl: 1,
          ...(r.priority != null ? { priority: r.priority } : {}),
          ...(r.type === 'CNAME' ? { proxied: false } : {}),
        }),
      }),
    updateRecord: (zoneId, id, r) =>
      call(`/zones/${zoneId}/dns_records/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ content: r.content }),
      }),
    routingSettings: (zoneId) => call(`/zones/${zoneId}/email/routing`),
    async enableRouting(zoneId) {
      try {
        return await call(`/zones/${zoneId}/email/routing/dns`, { method: 'POST', body: '{}' });
      } catch {
        return call(`/zones/${zoneId}/email/routing/enable`, { method: 'POST', body: '{}' });
      }
    },
    listDestinations: (accountId) =>
      call(`/accounts/${accountId}/email/routing/addresses?per_page=50`),
    addDestination: (accountId, email) =>
      call(`/accounts/${accountId}/email/routing/addresses`, {
        method: 'POST',
        body: JSON.stringify({ email }),
      }),
    listRules: (zoneId) => call(`/zones/${zoneId}/email/routing/rules?per_page=50`),
    addForwardRule: (zoneId, from, to) =>
      call(`/zones/${zoneId}/email/routing/rules`, {
        method: 'POST',
        body: JSON.stringify({
          name: `Forward ${from}`,
          enabled: true,
          matchers: [{ type: 'literal', field: 'to', value: from }],
          actions: [{ type: 'forward', value: [to] }],
        }),
      }),
    setCatchAll: (zoneId, action) =>
      call(`/zones/${zoneId}/email/routing/rules/catch_all`, {
        method: 'PUT',
        body: JSON.stringify({ enabled: true, matchers: [{ type: 'all' }], actions: [action] }),
      }),
  };
}

let factory = cloudflareClient;
export function setCloudflareFactory(fn) {
  factory = fn ?? cloudflareClient;
}
export const cloudflare = (opts) => factory(opts);
