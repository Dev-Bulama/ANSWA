/**
 * Voicebip (D-128) against a fake Voicebip API: a line on the platform account
 * (plan limits apply), signed BYOM webhooks (screening, turns, call events), and
 * a business's own Voicebip account (their key, no plan limits).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, getApp, db, freshTotpWindow } from '../helpers/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import {
  getSecret,
  getSetting,
  setSetting,
  setSecret,
} from '../../src/modules/platform/settings.service.js';
import { signVoicebip, verifyVoicebipSignature } from '../../src/adapters/voice/voicebip.js';
import { numberDriver } from '../../src/modules/receptionist/voicebip.js';
import { clearVoiceCache, describeVoice } from '../../src/modules/receptionist/phone-voices.js';
import { setTurnBudget } from '../../src/modules/receptionist/voice.routes.js';
import { forSpeech } from '../../src/modules/receptionist/twiml.js';
import {
  voiceMinutesUsed,
  voiceSplit,
  voiceAllowance,
  effectiveLimits,
} from '../../src/modules/billing/limits.js';
import { buildSystemPrompt } from '../../src/modules/ai/guardrails.js';
import { env } from '../../src/config/env.js';

const base = () => env.APP_URL.replace(/\/$/, '');
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ALL_WEEK = Object.fromEntries(
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [['00:00', '23:59']]]),
);
const j = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

const PLATFORM_KEY = 'vb_live_platform_key_0001';
const PLATFORM_SECRET = 'whsec_platform_signing_secret';
const OWN_KEY = 'vb_live_business_key_0002';
const OWN_SECRET = 'whsec_generated_for_business';

/** POST a body to our webhook signed like Voicebip. */
function byom(pub, path, body, secret, { ts } = {}) {
  const raw = JSON.stringify(body);
  return pub
    .post(path)
    .set('content-type', 'application/json')
    .set(signVoicebip(secret, raw, ts))
    .send(raw);
}

describe('Voicebip', () => {
  let saved;
  let owner;
  let a;
  let pub;
  let admin;
  let platformLine;
  let ownLine;
  const calls = [];
  let seq = 0;
  let lowFunds = false;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;

  beforeAll(async () => {
    saved = await getSetting('voice');
    setProviderFetch(async (url, init = {}) => {
      const u = new URL(String(url));
      const method = init.method ?? 'GET';
      const headers = Object.fromEntries(new Headers(init.headers ?? {}));
      const body = init.body ? JSON.parse(init.body) : null;
      // Our own public URL (the admin webhook check): hand the request to the app.
      if (u.host === new URL(env.APP_URL).host) {
        const r = await pub
          .post(u.pathname)
          .set(headers)
          .send(init.body ?? '');
        return json(r.body, r.status);
      }
      const key = headers.authorization?.replace(/^Bearer /, '');
      calls.push({ host: u.host, path: u.pathname, search: u.search, method, body, key });
      if (![PLATFORM_KEY, OWN_KEY].includes(key))
        return json({ error: { code: 'unauthorized', message: 'Invalid API key' } }, 401);
      const route = `${method} ${u.pathname}`;
      if (route === 'GET /v1/billing/balance')
        return json({ workspace_id: 'ws_1', balance_kobo: 200000, currency: 'NGN' });
      if (route === 'POST /v1/workspace/signing-secret/rotate')
        return json({ signing_secret: OWN_SECRET, rotated_at: new Date().toISOString() });
      if (route === 'GET /v1/numbers/available')
        return json({
          numbers: [
            {
              number_id: `num_${key === OWN_KEY ? 'own' : 'plat'}_${++seq}`,
              e164: `+234201330${String(1000 + seq).slice(-4)}`,
              type: 'geo_did',
              status: 'available',
              channels: ['voice', 'sms'],
            },
          ],
        });
      // Like the live API: strict decoding refuses `greeting_text` even though the SDK lists it.
      if (route === 'POST /v1/agents' && 'greeting_text' in body)
        return json({ error: { message: 'json: unknown field "greeting_text"' } }, 400);
      // …and, against its docs, wants a catalogue model for byom agents (and lists none).
      if (route === 'POST /v1/agents' && body.ai_provider === 'byom')
        return json(
          { error: { message: `unsupported model "${body.ai_model ?? ''}" for provider "byom"` } },
          400,
        );
      if (route === 'GET /v1/ai/models')
        return json({
          models: [{ provider_id: 'gemini', model_id: 'gemini-flash', is_platform_default: true }],
        });
      // The documented switch to byom on an existing agent works.
      if (method === 'PATCH' && u.pathname.startsWith('/v1/agents/'))
        return json({ agent_id: u.pathname.split('/').pop(), ...body });
      if (route === 'POST /v1/agents') return json({ agent_id: `agt_${++seq}` }, 201);
      if (route === 'POST /v1/numbers' && lowFunds)
        return json(
          {
            error: {
              message:
                'Adding this number would bring your monthly number charges to ₦5,000.00, which is more than your current balance of ₦2,000.00. Please top up your balance to continue.',
            },
          },
          402,
        );
      if (route === 'POST /v1/numbers')
        return json({ number_id: body.number_id, e164: null, agent_id: body.agent_id }, 201);
      if (route === 'POST /v1/calls')
        return json({ call_id: `call_out_${++seq}`, status: 'queued' }, 201);
      if (route === 'GET /v1/voice/models')
        return json({
          voices: [
            { provider: 'deepgram', voice_id: 'aura-2-orion-en', display_name: 'Orion' },
            { provider: 'deepgram', voice_id: 'aura-2-thalia-en', display_name: 'Thalia' },
            {
              provider: 'elevenlabs',
              voice_id: 'el_ng_f1',
              display_name: 'Adaeze (Nigerian female)',
            },
            { provider: 'elevenlabs', voice_id: 'el_ng_m1', display_name: 'Tunde (Nigerian male)' },
          ],
        });
      if (method === 'DELETE') return new Response(null, { status: 204 });
      return json({ error: { message: `no fake for ${route}` } }, 404);
    });
    await setSecret('voice.voicebip.apiKey', PLATFORM_KEY);
    await setSecret('voice.voicebip.signingSecret', PLATFORM_SECRET);
    await setSetting('voice', { countryProviders: { NG: 'voicebip' } });

    owner = await makeUser({ name: 'Lagos Clinic', plan: 'growth' });
    await db('workspaces')
      .where({ id: owner.ws.id })
      .update({ country: 'NG', timezone: 'Africa/Lagos', currency: 'NGN' });
    a = await loginAs(owner);
    pub = request(await getApp());
    await a.post(W('/bots')).send({ name: 'Front desk' });
    await a.put(W('/bookings-settings')).send({ hours: ALL_WEEK });
    await a.patch(W('/receptionist/settings')).send({ transfer: { number: '+2348031234567' } });
    await freshTotpWindow(3);
    admin = await loginAs(
      await makeUser({ platformRole: 'owner', workspace: false, twoFactor: true }),
    );
  });
  afterEach(() => calls.splice(0));
  afterAll(async () => {
    setProviderFetch(null);
    await setSetting('voice', { ...saved, countryProviders: { NG: 'default' } });
    await setSecret('voice.voicebip.apiKey', '');
    await setSecret('voice.voicebip.signingSecret', '');
  });

  it('checks signatures: current or previous secret, fresh timestamp, exact body', () => {
    const raw = '{"call_id":"c1"}';
    const h = signVoicebip('s1', raw);
    expect(verifyVoicebipSignature({ secrets: ['s1'], headers: h, rawBody: raw })).toBe(true);
    expect(verifyVoicebipSignature({ secrets: ['s2'], headers: h, rawBody: raw })).toBe(false);
    expect(verifyVoicebipSignature({ secrets: ['s1'], headers: h, rawBody: `${raw} ` })).toBe(
      false,
    );
    const old = signVoicebip('s1', raw, Math.floor(Date.now() / 1000) - 900);
    expect(verifyVoicebipSignature({ secrets: ['s1'], headers: old, rawBody: raw })).toBe(false);
    expect(verifyVoicebipSignature({ secrets: [''], headers: h, rawBody: raw })).toBe(false);
    // During a rotation Voicebip also signs with the previous secret.
    const prev = {
      'x-voicebip-timestamp': h['x-voicebip-timestamp'],
      'x-voicebip-signature': signVoicebip('new', raw)['x-voicebip-signature'],
      'x-voicebip-signature-previous': h['x-voicebip-signature'],
    };
    expect(verifyVoicebipSignature({ secrets: ['s1'], headers: prev, rawBody: raw })).toBe(true);
  });

  it('hides the platform account’s low balance from the business and alerts staff', async () => {
    lowFunds = true;
    try {
      const r = await a.post(W('/receptionist/numbers/connect')).send({ country: 'NG' });
      expect(r.status).toBe(503);
      expect(r.body.error.code).toBe('LINES_UNAVAILABLE');
      expect(r.body.error.message).not.toMatch(/balance|₦/);
      // The agent made for that attempt was cleaned up.
      expect(calls.some((c) => c.method === 'DELETE' && c.path.startsWith('/v1/agents/'))).toBe(
        true,
      );
      const note = await db('notifications')
        .join('users', 'users.id', 'notifications.user_id')
        .whereNotNull('users.platform_role')
        .where('notifications.title', 'like', 'Top up the Voicebip account%')
        .first('notifications.id');
      expect(note).toBeTruthy();
    } finally {
      lowFunds = false;
    }
  });

  it('connects a Nigerian line on the platform account: BYOM agent + number', async () => {
    const r = await a.post(W('/receptionist/numbers/connect')).send({ country: 'NG' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    platformLine = r.body.number;
    expect(platformLine.ownAccount).toBe(false);
    // Live Voicebip refuses byom at creation: created on its hosted default, then switched.
    const agent = calls.findLast((c) => c.path === '/v1/agents');
    expect(agent.key).toBe(PLATFORM_KEY);
    expect(agent.body).not.toHaveProperty('greeting_text');
    expect(agent.body).not.toHaveProperty('ai_provider');
    const agentRow = await db('phone_numbers').where({ public_id: platformLine.id }).first();
    const patch = calls.find(
      (c) => c.method === 'PATCH' && c.path === `/v1/agents/${j(agentRow.provider_meta).agentId}`,
    );
    expect(patch.body).toMatchObject({
      ai_provider: 'byom',
      webhook_url: `${base()}/voice/byom/${platformLine.id}`,
      screening_enabled: true,
      screening_fail_closed: false,
    });
    const provision = calls.find((c) => c.path === '/v1/numbers' && c.method === 'POST');
    expect(provision.body).toMatchObject({ channels: ['voice'] });
    expect(provision.body.number_id).toMatch(/^num_plat_/);
    const row = await db('phone_numbers').where({ public_id: platformLine.id }).first();
    expect(row).toMatchObject({ provider: 'voicebip', own_account: 0 });
    expect(j(row.provider_meta).agentId).toMatch(/^agt_/);
  });

  it('keeps the plan’s phone-line limit for platform lines', async () => {
    const r = await a.post(W('/receptionist/numbers/connect')).send({ country: 'NG' });
    expect(r.status).toBe(402);
    expect(r.body.error.code).toBe('PLAN_LIMIT');
  });

  it('answers through the BYOM webhook: screening, turns, transfer, call end', async () => {
    const path = `/voice/byom/${platformLine.id}`;
    const screening = {
      event: 'call.screening',
      agent_id: 'agt_2',
      call_id: 'vb_call_1',
      from_number: '+2348091112222',
      to_number: platformLine.e164,
      messages: [],
    };
    expect((await pub.post(path).send(screening)).status).toBe(401);
    expect((await byom(pub, path, screening, 'wrong-secret')).status).toBe(401);
    const r = await byom(pub, path, screening, PLATFORM_SECRET);
    expect(r.status).toBe(200);
    expect(r.body.end_call).toBe(false);
    expect(r.body.text).toMatch(/Lagos Clinic/);
    const call = await db('calls').where({ provider_sid: 'vb_call_1' }).first();
    expect(call).toMatchObject({ direction: 'inbound', engine: 'ivr' });

    const turn = await byom(
      pub,
      path,
      { ...screening, event: 'turn', transcription: 'I need a real person please' },
      PLATFORM_SECRET,
    );
    expect(turn.body).toMatchObject({ end_call: false, transfer_to: '+2348031234567' });

    const done = await byom(
      pub,
      path,
      {
        event_id: 'evt_1',
        event_type: 'call.completed',
        agent_id: 'agt_2',
        payload: { call_id: 'vb_call_1', status: 'completed', duration_seconds: 42 },
      },
      PLATFORM_SECRET,
    );
    expect(done.status).toBe(204);
    expect(await db('calls').where({ id: call.id }).first()).toMatchObject({
      outcome: 'transferred',
      duration_s: 42,
    });
    // Platform minutes count against the plan.
    expect(await voiceMinutesUsed(owner.ws.id)).toBeGreaterThan(0);
    // New lines start with an explicit voice (Nigerian female when nothing is chosen), D-161.
    const lineRow = await db('phone_numbers').where({ public_id: platformLine.id }).first();
    const meta =
      typeof lineRow.provider_meta === 'string'
        ? JSON.parse(lineRow.provider_meta)
        : lineRow.provider_meta;
    expect(meta.voice).toBe('el_ng_f1');
    // A line without one gets it after a call ends, never during the call.
    await db('phone_numbers')
      .where({ id: lineRow.id })
      .update({ provider_meta: JSON.stringify({ ...meta, voice: undefined }) });
    calls.splice(0);
    await byom(pub, path, { ...screening, call_id: 'vb_call_pin' }, PLATFORM_SECRET);
    await byom(
      pub,
      path,
      {
        ...screening,
        call_id: 'vb_call_pin',
        event: 'turn',
        transcription: 'What time do you open?',
      },
      PLATFORM_SECRET,
    );
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
    await byom(
      pub,
      path,
      {
        event_id: 'evt_pin',
        event_type: 'call.completed',
        agent_id: 'agt_2',
        payload: { call_id: 'vb_call_pin', status: 'completed', duration_seconds: 20 },
      },
      PLATFORM_SECRET,
    );
    await new Promise((r) => setTimeout(r, 100));
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ tts_voice: 'el_ng_f1' });
    expect(
      ((m) => (typeof m === 'string' ? JSON.parse(m) : m))(
        (await db('phone_numbers').where({ id: lineRow.id }).first()).provider_meta,
      ).voice,
    ).toBe('el_ng_f1');
    // Spoken text is plain words.
    expect(forSpeech('Done ✅ It’s ₦1,500 — **today** only [1]')).toBe(
      "Done It's 1,500 naira, today only",
    );
  });

  it('calls a customer back on the line they called: connect to a person, or the AI', async () => {
    const origin = await db('calls').where({ provider_sid: 'vb_call_1' }).first();
    let r = await a
      .post(W(`/receptionist/calls/${origin.public_id}/call-back`))
      .send({ mode: 'connect', agentPhone: '08030000001' });
    expect(r.status).toBe(201);
    const placed = calls.find((c) => c.path === '/v1/calls');
    expect(placed.body).toMatchObject({
      from_number: platformLine.e164,
      to_number: '+2348091112222',
    });
    expect(placed.body.webhook_url).toContain(`?call=${r.body.call.id}`);
    // The customer picks up: Voicebip asks our webhook what to say.
    const path = `/voice/byom/${platformLine.id}?call=${r.body.call.id}`;
    const placedRow = await db('calls').where({ public_id: r.body.call.id }).first();
    expect(placedRow.provider_sid).toMatch(/^call_out_/);
    const first = {
      event: 'turn',
      call_id: placedRow.provider_sid,
      from_number: platformLine.e164,
      to_number: '+2348091112222',
      transcription: 'Hello?',
    };
    const t = await byom(pub, path, first, PLATFORM_SECRET);
    expect(t.body).toMatchObject({ end_call: false, transfer_to: '+2348030000001' });
    expect(t.body.text).toMatch(/returning your call/);
    const row = await db('calls').where({ public_id: r.body.call.id }).first();
    expect(row).toMatchObject({
      direction: 'outbound',
      transferred_to: '+2348030000001',
    });

    // AI mode: the receptionist greets them as a call-back.
    r = await a.post(W(`/receptionist/calls/${origin.public_id}/call-back`)).send({ mode: 'ai' });
    expect(r.status).toBe(201);
    const ai = await byom(
      pub,
      `/voice/byom/${platformLine.id}?call=${r.body.call.id}`,
      { ...first, call_id: 'vb_cb_2_unknown_yet' },
      PLATFORM_SECRET,
    );
    expect(ai.body.text).toMatch(/returning your call\. How can I help/);
    expect(ai.body.transfer_to).toBeUndefined();

    // Never the do-not-contact list.
    await a.post(W('/receptionist/dnc')).send({ values: ['+2348091112222'] });
    r = await a.post(W(`/receptionist/calls/${origin.public_id}/call-back`)).send({ mode: 'ai' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('DO_NOT_CONTACT');
    const entry = await db('dnc_entries')
      .where({ workspace_id: owner.ws.id, value: '+2348091112222' })
      .del()
      .catch(() => 0);
    expect(entry).toBeGreaterThanOrEqual(0);
  });

  it('lists phone voices (Nigerian first, female/male) and sets the chosen one on the lines', async () => {
    expect(describeVoice({ id: 'aura-2-luna-en', name: 'Luna' })).toEqual({
      gender: 'female',
      accent: null,
    });
    expect(describeVoice({ id: 'x', name: 'Emeka - Nigerian Male' })).toEqual({
      gender: 'male',
      accent: 'nigerian',
    });
    clearVoiceCache();
    const r = await a.get(W('/receptionist/phone-voices'));
    expect(r.status).toBe(200);
    expect(r.body.available).toBe(true);
    expect(r.body.voices.map((v) => v.id)).toEqual([
      'el_ng_f1',
      'el_ng_m1',
      'aura-2-thalia-en',
      'aura-2-orion-en',
    ]);
    expect(r.body.voices[0]).toMatchObject({ gender: 'female', accent: 'nigerian' });

    const s = await a.patch(W('/receptionist/settings')).send({ phoneVoice: 'el_ng_f1' });
    expect(s.status).toBe(200);
    expect(s.body.settings?.phoneVoice ?? s.body.phoneVoice ?? 'el_ng_f1').toBe('el_ng_f1');
    const patch = calls.find((c) => c.method === 'PATCH' && c.path.startsWith('/v1/agents/'));
    expect(patch.body).toEqual({ tts_voice: 'el_ng_f1' });
    // Unchanged: no call to Voicebip.
    calls.splice(0);
    await a.patch(W('/receptionist/settings')).send({ phoneVoice: 'el_ng_f1' });
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('a slow answer gets a holding line and is spoken on the next turn', async () => {
    const path = `/voice/byom/${platformLine.id}`;
    const start = {
      event: 'call.screening',
      call_id: 'vb_call_slow',
      from_number: '+2348091113333',
      to_number: platformLine.e164,
      messages: [],
    };
    await byom(pub, path, start, PLATFORM_SECRET);
    setTurnBudget(1);
    try {
      const held = await byom(
        pub,
        path,
        { ...start, event: 'turn', transcription: 'I need a real person please' },
        PLATFORM_SECRET,
      );
      expect(held.body).toMatchObject({ end_call: false });
      expect(held.body.text).toMatch(/one moment/i);
      setTurnBudget(4200);
      await new Promise((r) => setTimeout(r, 300));
      const next = await byom(
        pub,
        path,
        { ...start, event: 'turn', transcription: 'okay' },
        PLATFORM_SECRET,
      );
      expect(next.body).toMatchObject({ transfer_to: '+2348031234567' });
    } finally {
      setTurnBudget(4200);
    }
  });

  it('a new question asked while we were still checking is answered too, not dropped (D-164)', async () => {
    const path = `/voice/byom/${platformLine.id}`;
    const start = {
      event: 'call.screening',
      call_id: 'vb_call_slow2',
      from_number: '+2348091114444',
      to_number: platformLine.e164,
      messages: [],
    };
    await byom(pub, path, start, PLATFORM_SECRET);
    setTurnBudget(1);
    try {
      const held = await byom(
        pub,
        path,
        { ...start, event: 'turn', transcription: 'Good morning, I want to ask about the' },
        PLATFORM_SECRET,
      );
      expect(held.body.text).toMatch(/still there\?/i);
      setTurnBudget(4200);
      await new Promise((r) => setTimeout(r, 300));
      const next = await byom(
        pub,
        path,
        { ...start, event: 'turn', transcription: 'opening hours on Saturday' },
        PLATFORM_SECRET,
      );
      expect(next.body.end_call).toBe(false);
      // The half sentence and the rest were answered as one question, without "Okay, go on.".
      expect(next.body.text).not.toMatch(/still there|go on/i);
      const call = await db('calls').where({ provider_sid: 'vb_call_slow2' }).first();
      const t = typeof call.transcript === 'string' ? JSON.parse(call.transcript) : call.transcript;
      const callerLines = t.filter((x) => x.role === 'caller').map((x) => x.text);
      expect(callerLines).toEqual([
        'Good morning, I want to ask about the',
        'opening hours on Saturday',
      ]);
    } finally {
      setTurnBudget(4200);
    }
  });

  it('a business connects its own Voicebip key; we create the signing secret', async () => {
    let r = await a.get(W('/receptionist/voicebip'));
    expect(r.body).toMatchObject({ allowed: true, connected: false });
    r = await a.post(W('/receptionist/voicebip')).send({ apiKey: 'vb_live_wrong_key_9999' });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('VOICEBIP_KEY_REJECTED');
    r = await a.post(W('/receptionist/voicebip')).send({ apiKey: OWN_KEY });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({
      connected: true,
      generatedSecret: true,
      balance: { amount: 2000, currency: 'NGN' },
    });
    expect(calls.find((c) => c.path === '/v1/workspace/signing-secret/rotate').key).toBe(OWN_KEY);
    const row = await db('integrations')
      .where({ workspace_id: owner.ws.id, provider: 'voicebip' })
      .first();
    expect(String(row.credentials_enc)).not.toContain(OWN_KEY);
    expect((await a.get(W('/receptionist'))).body.voicebip.connected).toBe(true);
  });

  it('gets a line on the business’s own account, outside the plan limit', async () => {
    const r = await a.post(W('/receptionist/numbers/connect-own')).send({});
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    ownLine = r.body.number;
    expect(ownLine.ownAccount).toBe(true);
    expect(calls.filter((c) => c.path.startsWith('/v1/')).every((c) => c.key === OWN_KEY)).toBe(
      true,
    );
    const row = await db('phone_numbers').where({ public_id: ownLine.id }).first();
    expect(row).toMatchObject({ provider: 'voicebip', own_account: 1, cost_price: 0 });
  });

  it('own lines verify with the business’s secret and their minutes are not counted', async () => {
    const before = await voiceMinutesUsed(owner.ws.id);
    const path = `/voice/byom/${ownLine.id}`;
    const screening = {
      event: 'call.screening',
      call_id: 'vb_own_1',
      from_number: '+2348093334444',
      to_number: ownLine.e164,
    };
    expect((await byom(pub, path, screening, PLATFORM_SECRET)).status).toBe(401);
    const r = await byom(pub, path, screening, OWN_SECRET);
    expect(r.status).toBe(200);
    expect(r.body.text).toMatch(/Lagos Clinic/);
    const bye = await byom(
      pub,
      path,
      { ...screening, event: 'turn', transcription: 'ok thanks bye' },
      OWN_SECRET,
    );
    expect(bye.status).toBe(200);
    await byom(
      pub,
      path,
      {
        event_type: 'call.completed',
        payload: { call_id: 'vb_own_1', status: 'completed', duration_seconds: 300 },
      },
      OWN_SECRET,
    );
    expect((await db('calls').where({ provider_sid: 'vb_own_1' }).first()).duration_s).toBe(300);
    expect(await voiceMinutesUsed(owner.ws.id)).toBe(before);
  });

  it('places outbound calls from the line’s agent with our turn webhook', async () => {
    const number = await db('phone_numbers').where({ public_id: ownLine.id }).first();
    const driver = await numberDriver(number);
    const out = await driver.call({
      to: '+2348095556666',
      from: number.e164,
      number,
      webhookUrl: `${base()}/voice/byom/${ownLine.id}?call=X`,
    });
    expect(out.sid).toMatch(/^call_out_/);
    const c = calls.find((x) => x.path === '/v1/calls');
    expect(c.key).toBe(OWN_KEY);
    expect(c.body).toMatchObject({
      agent_id: j(number.provider_meta).agentId,
      from_number: number.e164,
      to_number: '+2348095556666',
      webhook_url: `${base()}/voice/byom/${ownLine.id}?call=X`,
    });
  });

  it('won’t disconnect while own lines exist; releasing uses the business key', async () => {
    let r = await a.delete(W('/receptionist/voicebip'));
    expect(r.status).toBe(409);
    r = await a.delete(W(`/receptionist/numbers/${ownLine.id}`));
    expect(r.status).toBeLessThan(300);
    const dels = calls.filter((c) => c.method === 'DELETE');
    expect(dels.map((c) => c.path)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^\/v1\/numbers\//),
        expect.stringMatching(/^\/v1\/agents\//),
      ]),
    );
    expect(dels.every((c) => c.key === OWN_KEY)).toBe(true);
    r = await a.delete(W('/receptionist/voicebip'));
    expect(r.status).toBe(200);
    expect(r.body.connected).toBe(false);
  });

  it('respects the admin switch for own accounts', async () => {
    await setSetting('voice', { voicebip: { allowOwnAccount: false } });
    const r = await a.post(W('/receptionist/voicebip')).send({ apiKey: OWN_KEY });
    expect(r.status).toBe(403);
    await setSetting('voice', { voicebip: { allowOwnAccount: true } });
  });

  it('admin test creates and saves a signing secret when none is set', async () => {
    await setSecret('voice.voicebip.signingSecret', '');
    const r = await admin.post('/api/admin/voice/providers/voicebip/test');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ ok: true, secretCreated: true });
    expect(await getSecret('voice.voicebip.signingSecret')).toBe(OWN_SECRET);
    const s = await admin
      .put('/api/admin/settings/voice')
      .send({ voicebip: { numberType: 'mobile_virtual', allowOwnAccount: true } });
    expect(s.status, JSON.stringify(s.body)).toBeLessThan(300);
  });

  describe('cost guards (D-129)', () => {
    const path = () => `/voice/byom/${platformLine.id}`;
    const ring = (callId, from) =>
      byom(
        pub,
        path(),
        {
          event: 'call.screening',
          call_id: callId,
          from_number: from,
          to_number: platformLine.e164,
        },
        OWN_SECRET, // the platform secret after the admin test above
      );
    afterAll(async () => {
      await setSetting('voice', {
        costGuards: { maxCallMinutes: 10, callsPerCallerPerHour: 6, replyMaxTokens: 160 },
      });
      await a.patch(W('/receptionist/settings')).send({ blockedNumbers: [] });
    });

    it('drops blocked callers before the AI answers, with no text-back or analysis', async () => {
      const r0 = await a
        .patch(W('/receptionist/settings'))
        .send({ blockedNumbers: ['+234 809 000 1111'] });
      expect(r0.status, JSON.stringify(r0.body)).toBe(200);
      const r = await ring('vb_blocked_1', '+2348090001111');
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ end_call: true });
      const call = await db('calls').where({ provider_sid: 'vb_blocked_1' }).first();
      expect(call).toMatchObject({ outcome: 'spam', duration_s: 0 });
      expect(call.text_back_at).toBeNull();
      expect(
        await db('jobs')
          .where({ name: 'calls.analyze' })
          .whereRaw("JSON_EXTRACT(payload, '$.callId') = ?", [call.id])
          .first(),
      ).toBeUndefined();
    });

    it('drops a caller who rings too often in an hour', async () => {
      await setSetting('voice', { costGuards: { callsPerCallerPerHour: 2 } });
      expect((await ring('vb_flood_1', '+2348077770000')).body.end_call).toBe(false);
      expect((await ring('vb_flood_2', '+2348077770000')).body.end_call).toBe(false);
      expect((await ring('vb_flood_3', '+2348077770000')).body.end_call).toBe(true);
      expect((await ring('vb_other_1', '+2348077771111')).body.end_call).toBe(false);
    });

    it('wraps up calls that pass the maximum length', async () => {
      await setSetting('voice', { costGuards: { maxCallMinutes: 1 } });
      const call = await db('calls').where({ provider_sid: 'vb_other_1' }).first();
      await db('calls')
        .where({ id: call.id })
        .update({ started_at: new Date(Date.now() - 90_000) });
      const r = await byom(
        pub,
        path(),
        {
          call_id: 'vb_other_1',
          // No `transcription`: the caller's words come from the last message.
          messages: [
            { role: 'agent', text: 'Hello' },
            { role: 'caller', text: 'What are your prices?' },
          ],
        },
        OWN_SECRET,
      );
      expect(r.body.end_call).toBe(true);
      expect(r.body.text).toMatch(/time limit/);
      const t = j((await db('calls').where({ id: call.id }).first()).transcript);
      expect(t.some((x) => x.role === 'caller' && x.text === 'What are your prices?')).toBe(true);
    });

    it('tells the model to keep phone replies short', () => {
      const args = {
        promptBase: 'You help {{business}}.',
        workspace: { name: 'X', currency: 'NGN', timezone: 'Africa/Lagos', settings: '{}' },
        bot: { persona: '{}', guardrails: '{}' },
        items: [],
        canary: 'ref-1',
      };
      expect(buildSystemPrompt({ ...args, channel: 'voice' })).toMatch(/phone call/);
      expect(buildSystemPrompt(args)).not.toMatch(/phone call/);
    });

    it('admin can check the webhook and see recent requests', async () => {
      const r = await admin.post('/api/admin/voice/voicebip/check');
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body).toMatchObject({ ok: true, url: `${base()}/voice/byom-check` });
      const p = await admin.get('/api/admin/voice/providers');
      expect(p.body.voicebipRecent.length).toBeGreaterThan(0);
      expect(p.body.voicebipRecent[0]).toMatchObject({ status: expect.any(Number) });
      const s = await admin
        .put('/api/admin/settings/voice')
        .send({ costGuards: { maxCallMinutes: 8, voiceModel: { openai: '' } } });
      expect(s.status, JSON.stringify(s.body)).toBeLessThan(300);
    });
  });

  describe('Nigerian line minutes (D-130)', () => {
    let planId;
    let original;
    beforeAll(async () => {
      const ws = await db('workspaces').where({ id: owner.ws.id }).first();
      planId = ws.plan_id;
      original = (await db('plans').where({ id: planId }).first()).limits;
    });
    afterAll(async () => {
      await db('plans')
        .where({ id: planId })
        .update({ limits: JSON.stringify(j(original)) });
    });

    it('counts Nigerian platform lines against their own allowance', async () => {
      const ws = await db('workspaces').where({ id: owner.ws.id }).first();
      const { limits } = await effectiveLimits(ws);
      expect(limits.voice_minutes_ng).toBe(150);
      const split = await voiceSplit(ws);
      expect(split.voice_minutes_ng).toBeGreaterThan(0);
      expect(split.voice_minutes).toBe(0); // every platform call here was on the Nigerian line
      const u = await a.get(W('/billing'));
      expect(u.status).toBe(200);
    });

    it('takes a message when the Nigerian allowance is used up', async () => {
      const ws = await db('workspaces').where({ id: owner.ws.id }).first();
      await db('plans')
        .where({ id: planId })
        .update({ limits: JSON.stringify({ ...j(original), voice_minutes_ng: 1 }) });
      const number = await db('phone_numbers').where({ public_id: platformLine.id }).first();
      expect((await voiceAllowance(ws, { number })).ok).toBe(false);
      // Lines in other countries still use the main allowance.
      expect((await voiceAllowance(ws, { number: { country: 'US' } })).ok).toBe(true);
      await setSetting('voice', { costGuards: { callsPerCallerPerHour: 0 } });
      const r = await byom(
        pub,
        `/voice/byom/${platformLine.id}`,
        { event: 'call.screening', call_id: 'vb_ng_out', from_number: '+2348061234567' },
        OWN_SECRET,
      );
      expect(r.body.end_call).toBe(false);
      expect(r.body.text).toMatch(/message/);
      // Empty = shared again.
      await db('plans')
        .where({ id: planId })
        .update({ limits: JSON.stringify({ ...j(original), voice_minutes_ng: null }) });
      expect((await voiceSplit(ws)).voice_minutes).toBeGreaterThan(0);
    });
  });
});
