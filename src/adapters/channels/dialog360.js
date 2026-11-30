/**
 * 360dialog (Cloud API hosted by a Meta partner). Same message and webhook
 * shapes as Meta's Cloud API; auth is the per-number D360-API-KEY header.
 */
import { providerFetch, providerFetchBinary } from '../http.js';
import { waPayload } from './meta.js';

export function dialog360Driver(creds, cfg) {
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const headers = { 'D360-API-KEY': creds.apiKey, 'content-type': 'application/json' };
  return {
    kind: 'whatsapp',
    async send(msg) {
      const { json } = await providerFetch(`${base}/messages`, {
        method: 'POST',
        headers,
        body: JSON.stringify(waPayload(msg)),
      });
      return { externalId: json?.messages?.[0]?.id ?? null };
    },
    async markRead(externalId) {
      await providerFetch(`${base}/messages`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          status: 'read',
          message_id: externalId,
        }),
      }).catch(() => {});
    },
    async fetchMedia(ref) {
      const { json } = await providerFetch(`${base}/${ref}`, { headers });
      // Media URLs point at Meta's CDN; 360dialog proxies them under its own host.
      const url = String(json.url).replace(/^https:\/\/[^/]+/, base);
      const file = await providerFetchBinary(url, { headers: { 'D360-API-KEY': creds.apiKey } });
      return { buffer: file.buffer, mime: json.mime_type ?? file.mime };
    },
    async setWebhook(url) {
      await providerFetch(`${base}/v1/configs/webhook`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ url }),
      });
    },
    async createTemplate(t) {
      const { json } = await providerFetch(`${base}/v1/configs/templates`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: t.name,
          language: t.language,
          category: t.category,
          components: t.components,
        }),
      });
      return {
        externalId: json?.id ?? null,
        status: String(json?.status ?? 'pending').toLowerCase(),
      };
    },
    async templateStatuses() {
      const { json } = await providerFetch(`${base}/v1/configs/templates`, { headers });
      return (json?.waba_templates ?? json?.data ?? []).map((x) => ({
        name: x.name,
        language: x.language,
        status: String(x.status).toLowerCase(),
        reason: x.rejected_reason ?? null,
        externalId: x.id ?? null,
      }));
    },
    async check() {
      await providerFetch(`${base}/v1/configs/webhook`, { headers });
      return { address: creds.address ?? null, name: null };
    },
  };
}
