/**
 * Telnyx (TeXML, Ed25519-signed webhooks) and Signals (OneML, Twilio-style
 * signatures, Nigerian numbers) end to end against fake provider APIs: connect
 * a line in one click, answer a call, take a speech turn, finish the call.
 */
import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, getApp, db, drainJobs } from '../helpers/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { getSetting, setSetting, setSecret } from '../../src/modules/platform/settings.service.js';
import { voiceDriver, providerStatus } from '../../src/adapters/voice/index.js';
import { verifyTelnyxSignature } from '../../src/adapters/voice/telnyx.js';
import { twilioSignature } from '../../src/adapters/channels/twilio.js';
import { env } from '../../src/config/env.js';

const j = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const base = () => env.APP_URL.replace(/\/$/, '');
const ALL_WEEK = Object.fromEntries(
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [['00:00', '23:59']]]),
);
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// Telnyx signs with the account's Ed25519 key; the test plays Telnyx.
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const PUB_B64 = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64');
function telnyxPost(
  pub,
  path,
  params,
  { ts = Math.floor(Date.now() / 1000), key = privateKey } = {},
) {
  const raw = new URLSearchParams(params).toString();
  const sig = crypto.sign(null, Buffer.from(`${ts}|${raw}`), key).toString('base64');
  return pub
    .post(path)
    .set('content-type', 'application/x-www-form-urlencoded')
    .set('telnyx-timestamp', String(ts))
    .set('telnyx-signature-ed25519', sig)
    .send(raw);
}

const SIGNALS_SID = `AC${'a1'.repeat(16)}`;
const SIGNALS_TOKEN = 'fake-signals-voice-auth-token';
function signalsPost(pub, path, params, token = SIGNALS_TOKEN) {
  return pub
    .post(path)
    .type('form')
    .set('x-twilio-signature', twilioSignature(token, `${base()}${path}`, params))
    .send(params);
}

describe('voice providers', () => {
  let saved;
  const calls = [];
  let routes = {};
  beforeAll(async () => {
    saved = await getSetting('voice');
    setProviderFetch(async (url, init = {}) => {
      const u = new URL(String(url));
      let body = init.body ?? null;
      try {
        body = body ? JSON.parse(body) : null;
      } catch {
        body = Object.fromEntries(new URLSearchParams(body));
      }
      const headers = Object.fromEntries(new Headers(init.headers ?? {}));
      calls.push({
        host: u.host,
        path: u.pathname,
        search: u.search,
        method: init.method ?? 'GET',
        body,
        headers,
      });
      for (const [re, fn] of Object.entries(routes)) {
        const [m, p] = re.split(' ');
        if ((init.method ?? 'GET') === m && new RegExp(p).test(u.pathname))
          return fn({ u, body, headers });
      }
      return json(
        { errors: [{ detail: `no fake for ${init.method ?? 'GET'} ${u.pathname}` }] },
        404,
      );
    });
  });
  afterEach(() => calls.splice(0));
  afterAll(async () => {
    setProviderFetch(null);
    await setSetting('voice', saved);
    for (const k of ['voice.telnyx.apiKey', 'voice.signals.apiKey', 'voice.signals.authToken'])
      await setSecret(k, '');
  });

  it('verifies Telnyx Ed25519 signatures and rejects stale or forged ones', () => {
    const ts = Math.floor(Date.now() / 1000);
    const sig = crypto.sign(null, Buffer.from(`${ts}|a=1`), privateKey).toString('base64');
    expect(verifyTelnyxSignature(PUB_B64, sig, ts, 'a=1')).toBe(true);
    expect(verifyTelnyxSignature(PUB_B64, sig, ts, 'a=2')).toBe(false);
    expect(verifyTelnyxSignature(PUB_B64, sig, ts - 600, 'a=1')).toBe(false);
    expect(verifyTelnyxSignature('', sig, ts, 'a=1')).toBe(false);
  });

  it('routes new numbers: country choice, then the default, then demo', async () => {
    expect((await voiceDriver(null, { country: 'US' })).provider).toBe('demo');
    await setSecret('voice.telnyx.apiKey', 'KEYtelnyxtest0123456789');
    await setSetting('voice', {
      defaultProvider: 'telnyx',
      countryProviders: { NG: 'signals' },
      telnyx: { accountId: '6a9a7976-012e-45d2-9258-6f5dc68d861e', publicKey: PUB_B64 },
    });
    expect((await voiceDriver(null, { country: 'US' })).provider).toBe('telnyx');
    // Signals not set up yet: Nigerian numbers fall back to the default.
    expect((await voiceDriver(null, { country: 'NG' })).provider).toBe('telnyx');
    await setSecret('voice.signals.apiKey', 'fake-signals-api-key-for-tests');
    await setSecret('voice.signals.authToken', SIGNALS_TOKEN);
    await setSetting('voice', { signals: { accountSid: SIGNALS_SID } });
    expect((await voiceDriver(null, { country: 'NG' })).provider).toBe('signals');
    // Signals only sells Nigerian numbers, so it's never picked for other countries.
    await setSetting('voice', { countryProviders: { NG: 'signals', GB: 'signals' } });
    expect((await voiceDriver(null, { country: 'GB' })).provider).toBe('telnyx');
    expect(await providerStatus()).toMatchObject({
      telnyx: { configured: true },
      signals: { configured: true },
      twilio: { configured: false },
    });
  });

  describe('Telnyx', () => {
    let owner;
    let a;
    let pub;
    let number;
    const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
    beforeAll(async () => {
      owner = await makeUser({ name: 'Telnyx Biz', plan: 'growth' });
      await db('workspaces')
        .where({ id: owner.ws.id })
        .update({ country: 'US', timezone: 'America/Chicago', currency: 'USD' });
      a = await loginAs(owner);
      pub = request(await getApp());
      await a.post(W('/bots')).send({ name: 'Desk' });
      await a.put(W('/bookings-settings')).send({ hours: ALL_WEEK });
      await a.patch(W('/receptionist/settings')).send({ transfer: { number: '+12145550199' } });
    });

    it('connects a line in one click: TeXML app + number order on it', async () => {
      routes = {
        'GET /v2/available_phone_numbers': ({ u }) => {
          expect(u.searchParams.get('filter[country_code]')).toBe('US');
          expect(u.searchParams.get('filter[national_destination_code]')).toBe('312');
          return json({
            data: [
              {
                phone_number: '+13125550142',
                features: [{ name: 'voice' }, { name: 'sms' }],
                region_information: [{ region_type: 'rate_center', region_name: 'CHICAGO' }],
                cost_information: { monthly_cost: '1.00', currency: 'USD' },
              },
            ],
          });
        },
        'POST /v2/texml_applications': () => json({ data: { id: '1293384261075731499' } }),
        'POST /v2/number_orders': () => json({ data: { id: 'ord-1', status: 'pending' } }),
      };
      const r = await a.post(W('/receptionist/numbers/connect')).send({ areaCode: '312' });
      expect(r.status).toBe(201);
      number = r.body.number;
      expect(number.e164).toBe('+13125550142');
      const app = calls.find((c) => c.path === '/v2/texml_applications');
      expect(app.headers.authorization).toBe('Bearer KEYtelnyxtest0123456789');
      expect(app.body.voice_url).toBe(`${base()}/voice/incoming/${number.id}`);
      expect(app.body.status_callback).toBe(`${base()}/voice/number-status/${number.id}`);
      expect(calls.find((c) => c.path === '/v2/number_orders').body).toEqual({
        phone_numbers: [{ phone_number: '+13125550142' }],
        connection_id: '1293384261075731499',
      });
      const row = await db('phone_numbers').where({ public_id: number.id }).first();
      expect(row).toMatchObject({
        provider: 'telnyx',
        provider_sid: '1293384261075731499',
        cost_price: 100,
      });
      expect(row.sms_channel_id).toBeNull();
    });

    it('answers a call with TeXML speech, takes a turn and finishes', async () => {
      const path = `/voice/incoming/${number.id}`;
      const params = {
        CallSid: 'v3:tlx-1',
        From: '+13125550177',
        To: '+13125550142',
        AccountSid: '6a9a7976-012e-45d2-9258-6f5dc68d861e',
        CallStatus: 'in-progress',
      };
      expect((await pub.post(path).type('form').send(params)).status).toBe(401);
      expect(
        (await telnyxPost(pub, path, params, { ts: Math.floor(Date.now() / 1000) - 900 })).status,
      ).toBe(401);
      const other = crypto.generateKeyPairSync('ed25519').privateKey;
      expect((await telnyxPost(pub, path, params, { key: other })).status).toBe(401);
      routes = {
        'POST /v2/texml/Accounts/[^/]+/Calls/[^/]+/Recordings.json': () => json({ sid: 'rec-1' }),
      };
      const r = await telnyxPost(pub, path, params);
      expect(r.status).toBe(200);
      expect(r.text).toMatch(
        /<Gather input="speech" action="[^"]+\/voice\/ivr\/[0-9A-Z]{26}" language="en-US" timeout="6">/,
      );
      expect(r.text).not.toMatch(/speechModel|enhanced/);
      expect(r.text).toMatch(/voice="Polly\.Joanna-Neural"/);
      const call = await db('calls').where({ provider_sid: 'v3:tlx-1' }).first();
      // Recording starts through the TeXML REST API.
      await db('jobs')
        .where({ status: 'pending' })
        .update({ run_at: new Date(Date.now() - 1000) });
      await drainJobs();
      const rec = calls.find((c) => /Recordings\.json$/.test(c.path));
      expect(rec.path).toBe(
        '/v2/texml/Accounts/6a9a7976-012e-45d2-9258-6f5dc68d861e/Calls/v3%3Atlx-1/Recordings.json',
      );
      expect(rec.body.RecordingStatusCallback).toBe(`${base()}/voice/recording/${call.public_id}`);

      const turn = await telnyxPost(pub, `/voice/ivr/${call.public_id}`, {
        CallSid: 'v3:tlx-1',
        SpeechResult: 'I need a real person please',
      });
      expect(turn.text).toMatch(/<Dial[^>]*callerId="\+13125550142"[^>]*>\+12145550199<\/Dial>/);
      const done = await telnyxPost(pub, `/voice/number-status/${number.id}`, {
        CallSid: 'v3:tlx-1',
        CallStatus: 'completed',
        CallDuration: '37',
      });
      expect(done.status).toBe(204);
      expect(await db('calls').where({ id: call.id }).first()).toMatchObject({
        outcome: 'transferred',
        duration_s: 37,
      });
    });

    it('uses the business SMS channel for text-backs on voice-only lines', async () => {
      await a.post(W('/channels/connect')).send({ provider: 'demo', type: 'sms' });
      const path = `/voice/incoming/${number.id}`;
      await telnyxPost(pub, path, {
        CallSid: 'v3:tlx-2',
        From: '+13125550178',
        To: '+13125550142',
      });
      await telnyxPost(pub, `/voice/number-status/${number.id}`, {
        CallSid: 'v3:tlx-2',
        CallStatus: 'completed',
        CallDuration: '3',
      });
      const call = await db('calls').where({ provider_sid: 'v3:tlx-2' }).first();
      expect(call.text_back_at).toBeTruthy();
      const conv = await db('conversations')
        .where({ id: call.conversation_id ?? 0 })
        .first();
      const msg = await db('messages')
        .where({ workspace_id: owner.ws.id })
        .where('body', 'like', '%Sorry we missed your call%')
        .first();
      expect(msg).toBeTruthy();
      expect(conv === undefined || conv.workspace_id === owner.ws.id).toBe(true);
    });

    it('releases the number and its TeXML app', async () => {
      routes = {
        'GET /v2/phone_numbers': () =>
          json({ data: [{ id: '1293384261075731500', phone_number: '+13125550142' }] }),
        'DELETE /v2/phone_numbers/1293384261075731500': () => json({ data: {} }),
        'DELETE /v2/texml_applications/1293384261075731499': () => json({ data: {} }),
      };
      expect((await a.delete(W(`/receptionist/numbers/${number.id}`))).status).toBe(200);
      expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(
        expect.arrayContaining([
          'DELETE /v2/phone_numbers/1293384261075731500',
          'DELETE /v2/texml_applications/1293384261075731499',
        ]),
      );
      expect((await db('phone_numbers').where({ public_id: number.id }).first()).status).toBe(
        'released',
      );
    });
  });

  describe('Signals (Nigeria)', () => {
    let owner;
    let a;
    let pub;
    let number;
    const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
    beforeAll(async () => {
      owner = await makeUser({ name: 'Lagos Biz', plan: 'growth' });
      a = await loginAs(owner);
      pub = request(await getApp());
      await a.post(W('/bots')).send({ name: 'Desk' });
      await a.put(W('/bookings-settings')).send({ hours: ALL_WEEK });
    });

    it('connects a Nigerian line: voice application, hold, quote, assign, route', async () => {
      routes = {
        'GET /numbers/blocks/search': ({ u }) => {
          expect(u.searchParams.get('size')).toBe('1');
          return json({
            data: [
              {
                start: '+2342013300142',
                end: '+2342013300142',
                size: 1,
                tier: 'standard',
                setup_minor: 15000,
                monthly_minor: 20000,
                currency: 'NGN',
              },
            ],
          });
        },
        'POST /voice/applications': () =>
          json({ id: 'vap_0192b3c4-5d6e-7f80-9a1b-2c3d4e5f6a7b' }, 201),
        'POST /numbers/blocks/holds': () =>
          json({ id: 'nbk_1', block_id: 'nbk_1', quote: { id: 'quo_1' } }),
        'GET /numbers/quotes/quo_1': () =>
          json({ id: 'quo_1', quote_hash: 'c5e1', status: 'active' }),
        'POST /numbers/blocks/nbk_1/assign': () =>
          json({ block_id: 'nbk_1', state: 'pending_charge' }),
        'GET /numbers/blocks/nbk_1': () => json({ id: 'nbk_1', state: 'active', revision: 3 }),
        'PUT /numbers/blocks/nbk_1/routes': () => json({ data: [] }),
      };
      const r = await a.post(W('/receptionist/numbers/connect')).send({});
      expect(r.status).toBe(201);
      number = r.body.number;
      expect(number.e164).toBe('+2342013300142');
      expect(number.setup).toBe('ready');
      const app = calls.find((c) => c.path === '/voice/applications');
      expect(app.headers).toMatchObject({
        authorization: 'Bearer fake-signals-api-key-for-tests',
        'signals-version': '2026-10-27',
      });
      expect(app.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
      expect(app.body).toMatchObject({
        voice_url: `${base()}/voice/incoming/${number.id}`,
        voice_method: 'POST',
        status_callback_url: `${base()}/voice/number-status/${number.id}`,
      });
      expect(calls.find((c) => c.path.endsWith('/assign')).body).toEqual({
        quote_id: 'quo_1',
        quote_hash: 'c5e1',
      });
      const route = calls.find((c) => c.path.endsWith('/routes'));
      expect(route.headers['if-match']).toBe('"3"');
      expect(route.body.slices[0]).toEqual({
        start: '+2342013300142',
        end: '+2342013300142',
        target: { type: 'voice_application', id: 'vap_0192b3c4-5d6e-7f80-9a1b-2c3d4e5f6a7b' },
      });
      const row = await db('phone_numbers').where({ public_id: number.id }).first();
      expect(row).toMatchObject({
        provider: 'signals',
        provider_sid: 'nbk_1',
        country: 'NG',
        cost_price: 20000,
        currency: 'NGN',
      });
    });

    it('routes the number later when the purchase is still settling', async () => {
      const row = await db('phone_numbers').where({ public_id: number.id }).first();
      await db('phone_numbers')
        .where({ id: row.id })
        .update({ provider_meta: JSON.stringify({ appId: 'vap_x', routed: false }) });
      expect((await a.get(W('/receptionist'))).body.numbers[0].setup).toBe('activating');
      const { enqueue } = await import('../../src/jobs/queue.js');
      await enqueue('voice.route', { publicId: number.id }, { workspaceId: owner.ws.id });
      await drainJobs();
      expect(
        j((await db('phone_numbers').where({ id: row.id }).first()).provider_meta),
      ).toMatchObject({ routed: true });
      await db('phone_numbers')
        .where({ id: row.id })
        .update({
          provider_meta: JSON.stringify({
            appId: 'vap_0192b3c4-5d6e-7f80-9a1b-2c3d4e5f6a7b',
            blockId: 'nbk_1',
            routed: true,
          }),
        });
    });

    it('answers with OneML (Google voice), checks the AccountSid, books by speech', async () => {
      const path = `/voice/incoming/${number.id}`;
      const params = {
        CallSid: `CA${'5'.repeat(32)}`,
        AccountSid: SIGNALS_SID,
        From: '+2348031234567',
        To: '+2342013300142',
        CallStatus: 'in-progress',
        Direction: 'inbound',
      };
      expect((await signalsPost(pub, path, params, 'wrong-token')).status).toBe(401);
      expect(
        (await signalsPost(pub, path, { ...params, AccountSid: `AC${'b2'.repeat(16)}` })).status,
      ).toBe(401);
      const r = await signalsPost(pub, path, params);
      expect(r.status).toBe(200);
      expect(r.text).toMatch(
        /<Gather input="speech" action="[^"]+" method="POST" language="en-US" speechTimeout="auto">/,
      );
      expect(r.text).toMatch(/<Say voice="woman" language="en-US">/);
      // Signals can't start a recording on a live call: no recording job and no disclosure.
      expect(r.text).not.toMatch(/may be recorded/);
      expect(
        await db('jobs')
          .where({ name: 'calls.record' })
          .whereRaw("JSON_EXTRACT(payload, '$.callId') = ?", [
            (await db('calls').where({ provider_sid: params.CallSid }).first()).id,
          ])
          .first(),
      ).toBeUndefined();
      const call = await db('calls').where({ provider_sid: params.CallSid }).first();
      const svc = (
        await a.post(W('/services')).send({ name: 'Consultation', durationMin: 30, price: 0 })
      ).body.service;
      expect(svc).toBeTruthy();
      const say = async (SpeechResult) =>
        (
          await signalsPost(pub, `/voice/ivr/${call.public_id}`, {
            CallSid: params.CallSid,
            AccountSid: SIGNALS_SID,
            SpeechResult,
          })
        ).text;
      expect(await say('I want to book a consultation')).toMatch(/I have .* or .*/);
      expect(await say('the first one')).toMatch(/full name/);
      expect(await say('Chidi Okafor')).toMatch(/all set/);
      expect((await db('calls').where({ id: call.id }).first()).outcome).toBe('booked');
    });

    it('downloads Signals recordings as WAV with Basic auth', async () => {
      const call = await db('calls')
        .where({ provider_sid: `CA${'5'.repeat(32)}` })
        .first();
      const wav = Buffer.concat([
        Buffer.from('RIFF'),
        Buffer.alloc(4),
        Buffer.from('WAVEfmt '),
        Buffer.alloc(200),
      ]);
      routes = {
        [`GET /2010-04-01/Accounts/${SIGNALS_SID}/Recordings/RE1.wav`]: ({ headers }) => {
          expect(headers.authorization).toBe(
            `Basic ${Buffer.from(`${SIGNALS_SID}:${SIGNALS_TOKEN}`).toString('base64')}`,
          );
          return new Response(wav, { status: 200, headers: { 'content-type': 'audio/wav' } });
        },
      };
      const { enqueue } = await import('../../src/jobs/queue.js');
      await enqueue(
        'calls.recording',
        {
          callId: call.id,
          url: `https://api.signals.pressone.africa/2010-04-01/Accounts/${SIGNALS_SID}/Recordings/RE1`,
          sid: 'RE1',
          seconds: 12,
        },
        { workspaceId: owner.ws.id },
      );
      await drainJobs();
      const fresh = await db('calls').where({ id: call.id }).first();
      const file = await db('files').where({ id: fresh.recording_file_id }).first();
      expect(file.mime).toBe('audio/wav');
    });
  });
});
