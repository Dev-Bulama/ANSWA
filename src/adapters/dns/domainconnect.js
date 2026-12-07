/**
 * Domain Connect (synchronous flow) scaffold, behind the `businessEmail.domainConnect.enabled` flag.
 * Spec: https://github.com/Domain-Connect/spec (v2). It only works once our service template is
 * registered with each DNS provider, so it ships switched off (D-094).
 *
 *   discover(domain)  TXT _domainconnect.<domain> → provider host → GET https://<host>/v2/<domain>/settings
 *   applyUrl(...)     {urlSyncUX}/v2/domainTemplates/providers/{providerId}/services/{serviceId}/apply?…
 *                     signed with RSA-SHA256 over the query string (sig + key appended last)
 */
import crypto from 'node:crypto';
import { dnsLookup } from './index.js';
import { safeFetch } from '../../lib/ssrf.js';

export async function discover(domain) {
  const res = await dnsLookup('TXT', `_domainconnect.${domain}`);
  const host = res
    .flatMap((r) => r.answers)
    .map((a) => a.trim().toLowerCase())
    .find((a) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(a));
  if (!host) return null;
  try {
    const r = await safeFetch(`https://${host}/v2/${encodeURIComponent(domain)}/settings`, {
      timeoutMs: 8000,
      maxBytes: 64_000,
    });
    if (r.status !== 200) return null;
    const j = JSON.parse(r.text());
    if (!j.providerId || !j.urlAPI) return null;
    return {
      providerId: j.providerId,
      providerName: j.providerDisplayName || j.providerName,
      urlAPI: j.urlAPI,
      urlSyncUX: j.urlSyncUX ?? null,
    };
  } catch {
    return null;
  }
}

/** Build the signed synchronous apply URL. `vars` are the template's %VARIABLES%. */
export function applyUrl(
  settings,
  { providerId, serviceId, domain, host = '', vars = {}, redirectUri, state, privateKey, keyHost },
) {
  const q = new URLSearchParams({ domain, ...(host ? { host } : {}), ...vars });
  if (redirectUri) q.set('redirect_uri', redirectUri);
  if (state) q.set('state', state);
  let query = q.toString();
  if (privateKey) {
    const sig = crypto.createSign('RSA-SHA256').update(query).sign(privateKey, 'base64');
    query += `&sig=${encodeURIComponent(sig)}&key=${encodeURIComponent(keyHost)}`;
  }
  return `${settings.urlSyncUX}/v2/domainTemplates/providers/${encodeURIComponent(providerId)}/services/${encodeURIComponent(serviceId)}/apply?${query}`;
}
