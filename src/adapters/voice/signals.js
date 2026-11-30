/**
 * Signals by PressOne (Nigerian numbers). Two APIs (docs.pressone.africa):
 * - Signals API (Bearer API key, `Signals-Version` header): voice applications,
 *   number search → hold → quote → assign, routes, release.
 * - Calls API (Twilio 2010-04-01 format, Basic AccountSid:authToken): calls,
 *   recordings (.wav). OneML is TwiML-compatible; webhooks carry X-Twilio-Signature
 *   keyed with the auth token. Live calls can't start a recording (no REST create).
 */
import crypto from 'node:crypto';
import { providerFetch, providerFetchBinary, formBody } from '../http.js';
import { verifyTwilioSignature } from '../channels/twilio.js';

export function signalsVoiceDriver({
  apiKey,
  accountSid,
  authToken,
  apiBase = 'https://api.signals.pressone.africa',
  apiVersion = '2026-10-27',
  projectId = '',
}) {
  const base = apiBase.replace(/\/+$/, '');
  const api = (extra = {}) => ({
    authorization: `Bearer ${apiKey}`,
    'signals-version': apiVersion,
    accept: 'application/json',
    ...(projectId ? { 'x-project-id': projectId } : {}),
    ...extra,
  });
  const write = () =>
    api({ 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() });
  const calls = `${base}/2010-04-01/Accounts/${accountSid}`;
  const basic = {
    authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
  };
  const formH = { ...basic, 'content-type': 'application/x-www-form-urlencoded' };

  async function routeTo(blockId, e164, target) {
    const { json: block } = await providerFetch(`${base}/numbers/blocks/${blockId}`, {
      headers: api(),
    });
    if (block?.state && block.state !== 'active') return false;
    await providerFetch(`${base}/numbers/blocks/${blockId}/routes`, {
      method: 'PUT',
      headers: { ...write(), 'if-match': `"${block?.revision ?? 1}"` },
      body: JSON.stringify({ slices: [{ start: e164, end: e164, target }] }),
    });
    return true;
  }

  return {
    provider: 'signals',
    dialect: 'oneml',
    canRecordLiveCalls: false,
    countries: ['NG'],
    async testConnection() {
      await providerFetch(`${base}/projects`, { headers: api() });
      await providerFetch(`${calls}/Calls.json?PageSize=1`, { headers: basic });
      return { ok: true };
    },
    async searchNumbers({ country = 'NG', areaCode, contains, limit = 8 }) {
      if (country !== 'NG') return [];
      const q = new URLSearchParams({ size: '1' });
      if (areaCode) q.set('prefix', String(areaCode).replace(/^0/, ''));
      if (contains) q.set('digits', String(contains).replace(/\D/g, '').slice(0, 10));
      const { json } = await providerFetch(`${base}/numbers/blocks/search?${q}`, {
        headers: api(),
      });
      return (json?.data ?? []).slice(0, limit).map((b) => ({
        e164: b.vanity_number ?? b.start,
        friendlyName: b.vanity_number ?? b.start,
        locality: 'Nigeria',
        capabilities: { voice: true, sms: false, mms: false },
        cost: {
          monthly: Number(b.monthly_minor ?? 0) / 100,
          setup: Number(b.setup_minor ?? 0) / 100,
          currency: b.currency ?? 'NGN',
        },
        block: { start: b.start, end: b.end, size: b.size, vanity: b.vanity_number ?? null },
      }));
    },
    /** Voice application (our URLs) → hold → quote → assign → route the number to the app. */
    async buyNumber(e164, { voiceUrl, statusCallback, name }) {
      const { json: app } = await providerFetch(`${base}/voice/applications`, {
        method: 'POST',
        headers: write(),
        body: JSON.stringify({
          name: (name ?? `receptionist ${e164}`).slice(0, 120),
          voice_url: voiceUrl,
          voice_method: 'POST',
          status_callback_url: statusCallback,
          status_callback_method: 'POST',
        }),
      });
      const appId = app?.id;
      const { json: hold } = await providerFetch(`${base}/numbers/blocks/holds`, {
        method: 'POST',
        headers: write(),
        body: JSON.stringify({ start: e164, end: e164, size: 1 }),
      });
      const blockId = hold?.block_id ?? hold?.id;
      const { json: quote } = await providerFetch(`${base}/numbers/quotes/${hold?.quote?.id}`, {
        headers: api(),
      });
      await providerFetch(`${base}/numbers/blocks/${blockId}/assign`, {
        method: 'POST',
        headers: write(),
        body: JSON.stringify({ quote_id: quote.id, quote_hash: quote.quote_hash }),
      });
      // The charge settles in the background; route now if the block is already active, else a job retries.
      const routed = await routeTo(blockId, e164, { type: 'voice_application', id: appId }).catch(
        () => false,
      );
      return { sid: blockId, meta: { appId, blockId, routed } };
    },
    async routeNumber(row) {
      const meta =
        typeof row.provider_meta === 'string'
          ? JSON.parse(row.provider_meta)
          : (row.provider_meta ?? {});
      return routeTo(row.provider_sid, row.e164, { type: 'voice_application', id: meta.appId });
    },
    async releaseNumber(row) {
      const meta =
        typeof row.provider_meta === 'string'
          ? JSON.parse(row.provider_meta)
          : (row.provider_meta ?? {});
      await routeTo(row.provider_sid, row.e164, null).catch(() => {});
      await providerFetch(`${base}/numbers/blocks/${row.provider_sid}/release`, {
        method: 'POST',
        headers: write(),
        body: JSON.stringify({ start: row.e164, end: row.e164 }),
      }).catch((err) => {
        if (err.status !== 404) throw err;
      });
      if (meta.appId)
        await providerFetch(`${base}/voice/applications/${meta.appId}`, {
          method: 'DELETE',
          headers: write(),
        }).catch(() => {});
    },
    async call({ to, from, url, statusCallback, timeout = 30 }) {
      const { json } = await providerFetch(`${calls}/Calls.json`, {
        method: 'POST',
        headers: formH,
        body: formBody({
          To: to,
          From: from,
          Url: url,
          Method: 'POST',
          StatusCallback: statusCallback,
          StatusCallbackMethod: 'POST',
          'StatusCallbackEvent[0]': 'answered',
          'StatusCallbackEvent[1]': 'completed',
          Timeout: timeout,
        }),
      });
      return { sid: json?.sid };
    },
    async updateCall(sid, twiml) {
      await providerFetch(`${calls}/Calls/${sid}.json`, {
        method: 'POST',
        headers: formH,
        body: formBody({ Twiml: twiml }),
      });
    },
    async startRecording() {
      return false;
    },
    async fetchRecording(url) {
      const u = /\.(wav|mp3)$/.test(url) ? url : `${url}.wav`;
      const file = await providerFetchBinary(u, { headers: basic, maxBytes: 40 * 1024 * 1024 });
      return { ...file, mime: 'audio/wav' };
    },
    verifyWebhook({ url, params, headers }) {
      if (params?.AccountSid && params.AccountSid !== accountSid) return false;
      return verifyTwilioSignature(authToken, url, params ?? {}, headers['x-twilio-signature']);
    },
  };
}
