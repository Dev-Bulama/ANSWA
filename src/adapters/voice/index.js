/**
 * Voice providers (phone numbers + calls), all on the platform's own accounts
 * (D-063, D-067): Telnyx (default, global), Signals (Nigerian numbers), Twilio,
 * and a demo driver with fictional numbers. Each number keeps its provider;
 * new numbers use Admin → Voice: per-country choice, else the default.
 */
import crypto from 'node:crypto';
import { providerFetch, providerFetchBinary, formBody } from '../http.js';
import { getSetting, getSecret } from '../../modules/platform/settings.service.js';
import { env } from '../../config/env.js';
import { verifyTwilioSignature } from '../channels/twilio.js';
import { telnyxVoiceDriver } from './telnyx.js';
import { signalsVoiceDriver } from './signals.js';
import { voicebipVoiceDriver } from './voicebip.js';

export { telnyxVoiceDriver, signalsVoiceDriver, voicebipVoiceDriver };

let override = null;
export function setVoiceDriverFactory(fn) {
  override = fn;
}

const TYPE = { local: 'Local', toll_free: 'TollFree', mobile: 'Mobile' };

export function twilioVoiceDriver({ accountSid, authToken, apiBase }) {
  const base = `${apiBase.replace(/\/+$/, '')}/Accounts/${accountSid}`;
  const auth = `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`;
  const form = { authorization: auth, 'content-type': 'application/x-www-form-urlencoded' };
  return {
    provider: 'twilio',
    dialect: 'twiml',
    canRecordLiveCalls: true,
    accountSid,
    authToken,
    async testConnection() {
      await providerFetch(`${base}.json`, { headers: { authorization: auth } });
      return { ok: true };
    },
    verifyWebhook({ url, params, headers }) {
      return verifyTwilioSignature(authToken, url, params ?? {}, headers['x-twilio-signature']);
    },
    async searchNumbers({ country = 'US', type = 'local', areaCode, contains, limit = 12 }) {
      const q = new URLSearchParams({ VoiceEnabled: 'true', PageSize: String(limit) });
      if (areaCode) q.set('AreaCode', String(areaCode));
      if (contains) q.set('Contains', String(contains));
      const { json } = await providerFetch(
        `${base}/AvailablePhoneNumbers/${country}/${TYPE[type]}.json?${q}`,
        { headers: { authorization: auth } },
      );
      return (json?.available_phone_numbers ?? []).map((n) => ({
        e164: n.phone_number,
        friendlyName: n.friendly_name,
        locality: [n.locality, n.region].filter(Boolean).join(', ') || null,
        capabilities: {
          voice: Boolean(n.capabilities?.voice),
          sms: Boolean(n.capabilities?.SMS ?? n.capabilities?.sms),
          mms: Boolean(n.capabilities?.MMS ?? n.capabilities?.mms),
        },
      }));
    },
    async buyNumber(e164, { voiceUrl, statusCallback, smsUrl }) {
      const { json } = await providerFetch(`${base}/IncomingPhoneNumbers.json`, {
        method: 'POST',
        headers: form,
        body: formBody({
          PhoneNumber: e164,
          VoiceUrl: voiceUrl,
          VoiceMethod: 'POST',
          StatusCallback: statusCallback,
          StatusCallbackMethod: 'POST',
          SmsUrl: smsUrl,
          SmsMethod: 'POST',
        }),
      });
      return { sid: json?.sid, meta: {} };
    },
    /** The account's own numbers (D-195: a business connecting its Twilio account picks one). */
    async listOwnNumbers({ limit = 50 } = {}) {
      const { json } = await providerFetch(
        `${base}/IncomingPhoneNumbers.json?PageSize=${Number(limit) || 50}`,
        { headers: { authorization: auth } },
      );
      return (json?.incoming_phone_numbers ?? []).map((n) => ({
        sid: n.sid,
        e164: n.phone_number,
        friendlyName: n.friendly_name,
        voiceUrl: n.voice_url || null,
        capabilities: {
          voice: Boolean(n.capabilities?.voice),
          sms: Boolean(n.capabilities?.sms ?? n.capabilities?.SMS),
        },
      }));
    },
    async updateNumber(sid, { voiceUrl, statusCallback, smsUrl }) {
      await providerFetch(`${base}/IncomingPhoneNumbers/${sid}.json`, {
        method: 'POST',
        headers: form,
        body: formBody({ VoiceUrl: voiceUrl, StatusCallback: statusCallback, SmsUrl: smsUrl }),
      });
    },
    async releaseNumber(row) {
      const sid = row.provider_sid;
      await providerFetch(`${base}/IncomingPhoneNumbers/${sid}.json`, {
        method: 'DELETE',
        headers: { authorization: auth },
      }).catch((err) => {
        if (err.status !== 404) throw err;
      });
    },
    async call({ to, from, url, statusCallback, timeout = 30 }) {
      const { json } = await providerFetch(`${base}/Calls.json`, {
        method: 'POST',
        headers: form,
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
    /** Redirect a live call to new TwiML (used to transfer from a realtime session). */
    async updateCall(sid, twiml) {
      await providerFetch(`${base}/Calls/${sid}.json`, {
        method: 'POST',
        headers: form,
        body: formBody({ Twiml: twiml }),
      });
    },
    /** Record the whole call from now on (two channels), with a status callback when the file is ready. */
    async startRecording(callSid, callbackUrl) {
      await providerFetch(`${base}/Calls/${callSid}/Recordings.json`, {
        method: 'POST',
        headers: form,
        body: formBody({
          RecordingChannels: 'dual',
          RecordingStatusCallback: callbackUrl,
          RecordingStatusCallbackMethod: 'POST',
        }),
      });
    },
    async fetchRecording(url) {
      const file = await providerFetchBinary(`${url}.mp3`, {
        headers: { authorization: auth },
        maxBytes: 40 * 1024 * 1024,
      });
      return { ...file, mime: 'audio/mpeg' };
    },
  };
}

/** Demo voice provider: fictional numbers, calls that "connect" immediately. */
export function mockVoiceDriver() {
  return {
    provider: 'demo',
    dialect: 'twiml',
    isMock: true,
    canRecordLiveCalls: false,
    authToken: '',
    async testConnection() {
      return { ok: true, demo: true };
    },
    verifyWebhook() {
      return env.DEMO_MODE !== 'off';
    },
    async searchNumbers({ country = 'US', type = 'local', areaCode, limit = 8 }) {
      const out = [];
      for (let i = 0; i < limit; i++) {
        const tail = String(1000 + Math.floor(Math.random() * 8999));
        const e164 =
          country === 'NG'
            ? `+23470100${tail}`
            : type === 'toll_free'
              ? `+1855555${tail}`
              : `+1${areaCode ?? '214'}555${tail}`;
        out.push({
          e164,
          friendlyName: e164,
          locality: country === 'NG' ? 'Lagos' : type === 'toll_free' ? null : 'Demo City, TX',
          capabilities: { voice: true, sms: true, mms: false },
        });
      }
      return out;
    },
    async buyNumber() {
      return { sid: `PNdemo${crypto.randomBytes(12).toString('hex')}`, meta: {} };
    },
    async startRecording() {
      return false;
    },
    async updateNumber() {},
    async releaseNumber() {},
    async call() {
      return { sid: `CAdemo${crypto.randomBytes(12).toString('hex')}` };
    },
    async updateCall() {},
    async fetchRecording() {
      throw Object.assign(new Error('Demo calls have no recordings'), { permanent: true });
    },
    // WhatsApp calling in Demo Mode: every number is "on" the account and turns on at once.
    whatsapp: {
      async number(e164) {
        return { phone_number: e164, status: 'CONNECTED' };
      },
      async calling() {
        return { enabled: true };
      },
      async setCalling(_e164, enabled) {
        return { enabled };
      },
      async routing() {
        return { connectionId: 'demo-app' };
      },
      async setRouting() {},
      async createApp() {
        return `demo-app-${crypto.randomBytes(6).toString('hex')}`;
      },
      async deleteApp() {},
      async hostedSignup() {
        return { url: `${env.APP_URL.replace(/\/$/, '')}/demo-site`, expiresAt: null };
      },
    },
  };
}

export const VOICE_PROVIDERS = ['telnyx', 'signals', 'voicebip', 'twilio'];

/** Build a provider's driver from Admin → Voice, or null when it isn't set up. */
export async function configuredDriver(provider) {
  const cfg = await getSetting('voice');
  if (provider === 'twilio') {
    const authToken = await getSecret('voice.twilio.authToken');
    return cfg.twilio.accountSid && authToken
      ? twilioVoiceDriver({ ...cfg.twilio, authToken })
      : null;
  }
  if (provider === 'telnyx') {
    const apiKey = await getSecret('voice.telnyx.apiKey');
    return apiKey ? telnyxVoiceDriver({ ...cfg.telnyx, apiKey }) : null;
  }
  if (provider === 'signals') {
    const [apiKey, authToken] = await Promise.all([
      getSecret('voice.signals.apiKey'),
      getSecret('voice.signals.authToken'),
    ]);
    return apiKey && authToken && cfg.signals.accountSid
      ? signalsVoiceDriver({ ...cfg.signals, apiKey, authToken })
      : null;
  }
  if (provider === 'voicebip') {
    const [apiKey, signingSecret] = await Promise.all([
      getSecret('voice.voicebip.apiKey'),
      getSecret('voice.voicebip.signingSecret'),
    ]);
    return apiKey ? voicebipVoiceDriver({ ...cfg.voicebip, apiKey, signingSecret }) : null;
  }
  return null;
}

/**
 * The driver for a provider (an existing number's) or, without one, for new
 * numbers in `country`: the admin's country choice, else the default, else any
 * configured provider. Demo Mode (or nothing configured) uses the demo driver.
 */
export async function voiceDriver(provider = null, { country = null } = {}) {
  if (override) return override(provider, { country });
  if (provider === 'demo') return env.DEMO_MODE === 'off' ? null : mockVoiceDriver();
  if (env.DEMO_MODE !== 'on') {
    if (provider) {
      const d = await configuredDriver(provider);
      if (d) return d;
    } else {
      const cfg = await getSetting('voice');
      const rule = cfg.countryProviders?.[country];
      const order = [
        rule !== 'default' ? rule : null,
        cfg.defaultProvider,
        ...VOICE_PROVIDERS,
      ].filter(Boolean);
      for (const p of [...new Set(order)]) {
        const d = await configuredDriver(p);
        if (d && (!d.countries || !country || d.countries.includes(country))) return d;
      }
    }
  }
  if (env.DEMO_MODE === 'off') return null;
  return mockVoiceDriver();
}

/** Status of each provider for the admin page (never returns secrets). */
export async function providerStatus() {
  const out = {};
  for (const p of VOICE_PROVIDERS) out[p] = { configured: Boolean(await configuredDriver(p)) };
  return out;
}
