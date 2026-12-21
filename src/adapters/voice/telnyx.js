/**
 * Telnyx voice (TeXML, Twilio-compatible call control). One TeXML application
 * per number carries that number's voice and status URLs. Webhooks are signed
 * with Ed25519 over `{telnyx-timestamp}|{raw body}` (account public key).
 * Docs: developers.telnyx.com (TeXML, Number Search/Orders, Media Streaming).
 */
import crypto from 'node:crypto';
import { providerFetch, providerFetchBinary, formBody } from '../http.js';

const TYPE = { local: 'local', toll_free: 'toll_free', mobile: 'mobile' };

/** Ed25519 verify with a base64 32-byte public key. */
export function verifyTelnyxSignature(
  publicKeyB64,
  signatureB64,
  timestamp,
  rawBody,
  { now = Date.now(), toleranceS = 300 } = {},
) {
  if (!publicKeyB64 || !signatureB64 || !timestamp) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > toleranceS) return false;
  try {
    const raw = Buffer.from(publicKeyB64, 'base64');
    if (raw.length !== 32) return false;
    const key = crypto.createPublicKey({
      key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]),
      format: 'der',
      type: 'spki',
    });
    return crypto.verify(
      null,
      Buffer.concat([Buffer.from(`${timestamp}|`), Buffer.from(rawBody ?? '')]),
      key,
      Buffer.from(signatureB64, 'base64'),
    );
  } catch {
    return false;
  }
}

export function telnyxVoiceDriver({
  apiKey,
  apiBase = 'https://api.telnyx.com/v2',
  accountId = '',
  publicKey = '',
}) {
  const base = apiBase.replace(/\/+$/, '');
  const auth = { authorization: `Bearer ${apiKey}` };
  const jsonH = { ...auth, 'content-type': 'application/json', accept: 'application/json' };
  const formH = {
    ...auth,
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json',
  };
  const account = () => {
    if (!accountId)
      throw new Error(
        'Add the Telnyx account ID in Admin → Voice (needed to place and update calls)',
      );
    return `${base}/texml/Accounts/${accountId}`;
  };
  const ignore404 = (err) => {
    if (err.status !== 404) throw err;
  };
  return {
    provider: 'telnyx',
    dialect: 'texml',
    canRecordLiveCalls: true,
    async testConnection() {
      await providerFetch(`${base}/phone_numbers?page[size]=1`, { headers: auth });
      return { ok: true };
    },
    async searchNumbers({ country = 'US', type = 'local', areaCode, contains, limit = 8 }) {
      const q = new URLSearchParams({
        'filter[country_code]': country,
        'filter[phone_number_type]': TYPE[type] ?? 'local',
        'filter[limit]': String(limit),
      });
      q.append('filter[features][]', 'voice');
      if (areaCode) q.set('filter[national_destination_code]', String(areaCode));
      if (contains) q.set('filter[contains]', String(contains));
      const { json } = await providerFetch(`${base}/available_phone_numbers?${q}`, {
        headers: auth,
      });
      return (json?.data ?? []).map((n) => {
        const feats = (n.features ?? []).map((f) => f.name ?? f);
        const region = n.region_information ?? [];
        return {
          e164: n.phone_number,
          friendlyName: n.phone_number,
          locality:
            region.find((r) => r.region_type === 'rate_center' || r.region_type === 'location')
              ?.region_name ??
            region[0]?.region_name ??
            null,
          capabilities: { voice: true, sms: feats.includes('sms'), mms: feats.includes('mms') },
          cost: n.cost_information
            ? {
                monthly: Number(n.cost_information.monthly_cost),
                currency: n.cost_information.currency,
              }
            : null,
        };
      });
    },
    /** A TeXML app for this number, then order the number onto it. */
    async buyNumber(e164, { voiceUrl, statusCallback, name }) {
      const { json: app } = await providerFetch(`${base}/texml_applications`, {
        method: 'POST',
        headers: jsonH,
        body: JSON.stringify({
          friendly_name: name ?? `receptionist ${e164}`,
          voice_url: voiceUrl,
          voice_method: 'post',
          status_callback: statusCallback,
          status_callback_method: 'post',
        }),
      });
      const appId = app?.data?.id;
      try {
        const { json: order } = await providerFetch(`${base}/number_orders`, {
          method: 'POST',
          headers: jsonH,
          body: JSON.stringify({ phone_numbers: [{ phone_number: e164 }], connection_id: appId }),
        });
        return {
          sid: appId,
          meta: { appId, orderId: order?.data?.id ?? null, status: order?.data?.status ?? null },
        };
      } catch (err) {
        await providerFetch(`${base}/texml_applications/${appId}`, {
          method: 'DELETE',
          headers: auth,
        }).catch(() => {});
        throw err;
      }
    },
    async releaseNumber(row) {
      const meta =
        typeof row.provider_meta === 'string'
          ? JSON.parse(row.provider_meta)
          : (row.provider_meta ?? {});
      const { json } = await providerFetch(
        `${base}/phone_numbers?filter[phone_number]=${encodeURIComponent(row.e164)}`,
        { headers: auth },
      );
      const id = json?.data?.[0]?.id;
      if (id)
        await providerFetch(`${base}/phone_numbers/${id}`, {
          method: 'DELETE',
          headers: auth,
        }).catch(ignore404);
      const appId = meta.appId ?? row.provider_sid;
      if (appId)
        await providerFetch(`${base}/texml_applications/${appId}`, {
          method: 'DELETE',
          headers: auth,
        }).catch(ignore404);
    },
    async call({ to, from, url, statusCallback, timeout = 30, number }) {
      const meta =
        typeof number?.provider_meta === 'string'
          ? JSON.parse(number.provider_meta)
          : (number?.provider_meta ?? {});
      const { json } = await providerFetch(`${account()}/Calls`, {
        method: 'POST',
        headers: jsonH,
        body: JSON.stringify({
          ApplicationSid: meta.appId ?? number?.provider_sid,
          To: to,
          From: from,
          Url: url,
          StatusCallback: statusCallback,
          StatusCallbackMethod: 'POST',
          Timeout: timeout,
        }),
      });
      return { sid: json?.sid ?? json?.call_sid ?? json?.data?.call_sid };
    },
    async updateCall(sid, texml) {
      await providerFetch(`${account()}/Calls/${encodeURIComponent(sid)}`, {
        method: 'POST',
        headers: formH,
        body: formBody({ Texml: texml }),
      });
    },
    async startRecording(callSid, callbackUrl) {
      await providerFetch(`${account()}/Calls/${encodeURIComponent(callSid)}/Recordings.json`, {
        method: 'POST',
        headers: formH,
        body: formBody({
          RecordingChannels: 'dual',
          RecordingStatusCallback: callbackUrl,
          RecordingStatusCallbackMethod: 'POST',
        }),
      });
    },
    async fetchRecording(url) {
      // Recording links are pre-signed; only Telnyx API URLs take the key.
      const own = new URL(url).host === new URL(base).host;
      const file = await providerFetchBinary(url, {
        headers: own ? auth : {},
        maxBytes: 40 * 1024 * 1024,
      });
      return { ...file, mime: /\.wav(\?|$)/.test(url) ? 'audio/wav' : 'audio/mpeg' };
    },
    verifyWebhook({ headers, rawBody }) {
      return verifyTelnyxSignature(
        publicKey,
        headers['telnyx-signature-ed25519'],
        headers['telnyx-timestamp'],
        rawBody,
      );
    },
    // WhatsApp Business Calling (D-178): numbers in the platform's Telnyx WhatsApp account
    // (Tech Provider signup) get calling turned on, and inbound calls routed to a TeXML app
    // whose voice URL is our /voice/incoming/:line webhook (BYON calling routing).
    whatsapp: {
      /** The WhatsApp number in our Telnyx account, or null when it isn't there yet. */
      async number(e164) {
        try {
          const { json } = await providerFetch(
            `${base}/whatsapp/phone_numbers/${encodeURIComponent(e164)}`,
            { headers: auth },
          );
          return json?.data ?? null;
        } catch (err) {
          if (err.status === 404) return null;
          throw err;
        }
      },
      async calling(e164) {
        const { json } = await providerFetch(
          `${base}/whatsapp/phone_numbers/${encodeURIComponent(e164)}/calling_settings`,
          { headers: auth },
        );
        return { enabled: Boolean(json?.data?.enabled) };
      },
      async setCalling(e164, enabled) {
        const { json } = await providerFetch(
          `${base}/whatsapp/phone_numbers/${encodeURIComponent(e164)}/calling_settings`,
          { method: 'PATCH', headers: jsonH, body: JSON.stringify({ enabled }) },
        );
        return { enabled: Boolean(json?.data?.enabled) };
      },
      async routing(e164) {
        try {
          const { json } = await providerFetch(
            `${base}/whatsapp/phone_numbers/${encodeURIComponent(e164)}/calling_routing`,
            { headers: auth },
          );
          return { connectionId: json?.data?.connection_id ?? null };
        } catch (err) {
          if (err.status === 404) return { connectionId: null, provisioning: true };
          throw err;
        }
      },
      async setRouting(e164, connectionId) {
        await providerFetch(
          `${base}/whatsapp/phone_numbers/${encodeURIComponent(e164)}/calling_routing`,
          {
            method: 'PATCH',
            headers: jsonH,
            body: JSON.stringify({ connection_id: connectionId }),
          },
        );
      },
      async createApp({ voiceUrl, statusCallback, name }) {
        const { json } = await providerFetch(`${base}/texml_applications`, {
          method: 'POST',
          headers: jsonH,
          body: JSON.stringify({
            friendly_name: name,
            voice_url: voiceUrl,
            voice_method: 'post',
            status_callback: statusCallback,
            status_callback_method: 'post',
          }),
        });
        return json?.data?.id;
      },
      async deleteApp(id) {
        await providerFetch(`${base}/texml_applications/${id}`, {
          method: 'DELETE',
          headers: auth,
        }).catch(ignore404);
      },
      /** A Telnyx-hosted Meta signup link (valid up to 3 days) for our linked Meta app. */
      async hostedSignup({ appId, coexistence = false }) {
        const { json } = await providerFetch(`${base}/whatsapp/hosted_signups`, {
          method: 'POST',
          headers: jsonH,
          body: JSON.stringify({
            app_id: appId,
            expires_at: new Date(Date.now() + 3 * 86400_000 - 60_000).toISOString(),
            ...(coexistence ? { signup_type: 'coexistence' } : {}),
          }),
        });
        return { url: json?.data?.url, expiresAt: json?.data?.expires_at ?? null };
      },
    },
  };
}
