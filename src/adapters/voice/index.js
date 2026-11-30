/**
 * Voice provider adapter (phone numbers + calls). Twilio with the platform's
 * account (numbers are bought for businesses and billed with the admin's
 * markup, D-063), and a demo driver that hands out fictional +1 555 numbers.
 */
import crypto from 'node:crypto';
import { providerFetch, providerFetchBinary, formBody } from '../http.js';
import { getSetting, getSecret } from '../../modules/platform/settings.service.js';
import { env } from '../../config/env.js';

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
    authToken,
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
      return { sid: json?.sid };
    },
    async updateNumber(sid, { voiceUrl, statusCallback, smsUrl }) {
      await providerFetch(`${base}/IncomingPhoneNumbers/${sid}.json`, {
        method: 'POST',
        headers: form,
        body: formBody({ VoiceUrl: voiceUrl, StatusCallback: statusCallback, SmsUrl: smsUrl }),
      });
    },
    async releaseNumber(sid) {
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
      return providerFetchBinary(`${url}.mp3`, {
        headers: { authorization: auth },
        maxBytes: 40 * 1024 * 1024,
      });
    },
  };
}

/** Demo voice provider: fictional numbers, calls that "connect" immediately. */
export function mockVoiceDriver() {
  return {
    provider: 'demo',
    isMock: true,
    authToken: '',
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
      return { sid: `PNdemo${crypto.randomBytes(12).toString('hex')}` };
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
  };
}

/** The platform's voice driver: Twilio when configured, otherwise demo (unless Demo Mode is off). */
export async function voiceDriver() {
  if (override) return override();
  const cfg = await getSetting('voice');
  const authToken = await getSecret('voice.twilio.authToken');
  if (cfg.twilio.accountSid && authToken && env.DEMO_MODE !== 'on')
    return twilioVoiceDriver({ ...cfg.twilio, authToken });
  if (env.DEMO_MODE === 'off') return null;
  return mockVoiceDriver();
}
