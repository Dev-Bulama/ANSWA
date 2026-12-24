/**
 * A business's own Twilio account (D-195) against a fake Twilio API: connect, use a number it already
 * has (webhooks pointed at us, never deleted), get a new one in its country, calls signed with its own
 * token, and the per-country options the "Get my AI phone line" dialog reads.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, getApp, db } from '../helpers/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { twilioSignature } from '../../src/adapters/channels/twilio.js';
import { setSecret } from '../../src/modules/platform/settings.service.js';
import { env } from '../../src/config/env.js';

const SID = `AC${'1'.repeat(32)}`;
const TOKEN = 'business-own-auth-token-0001';
const PN1 = `PN${'a'.repeat(32)}`;
const PN2 = `PN${'b'.repeat(32)}`;
const base = () => env.APP_URL.replace(/\/$/, '');
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('own Twilio account (D-195)', () => {
  let owner;
  let a;
  let pub;
  const calls = [];
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;

  beforeAll(async () => {
    // A real provider exists for another country (Voicebip, Nigeria), none for Canada.
    await setSecret('voice.voicebip.apiKey', 'vb_live_platform_key_for_ng');
    setProviderFetch(async (url, init = {}) => {
      const u = new URL(String(url));
      const method = init.method ?? 'GET';
      const auth = new Headers(init.headers ?? {}).get('authorization') ?? '';
      const body = init.body ? Object.fromEntries(new URLSearchParams(String(init.body))) : {};
      calls.push({ method, path: u.pathname, body });
      if (u.host !== 'api.twilio.com') return json({}, 404);
      if (auth !== `Basic ${Buffer.from(`${SID}:${TOKEN}`).toString('base64')}`)
        return json({ code: 20003, message: 'Authenticate' }, 401);
      const p = u.pathname.replace(`/2010-04-01/Accounts/${SID}`, '');
      if (p === '.json') return json({ sid: SID, status: 'active' });
      if (p === '/IncomingPhoneNumbers.json' && method === 'GET')
        return json({
          incoming_phone_numbers: [
            {
              sid: PN1,
              phone_number: '+14165550100',
              friendly_name: '(416) 555-0100',
              voice_url: 'https://old-ivr.example.com/answer',
              capabilities: { voice: true, sms: true },
            },
          ],
        });
      if (p === '/AvailablePhoneNumbers/CA/Local.json')
        return json({
          available_phone_numbers: [
            {
              phone_number: '+19055550199',
              friendly_name: '(905) 555-0199',
              locality: 'Hamilton',
              region: 'ON',
              capabilities: { voice: true, SMS: true },
            },
          ],
        });
      if (p === '/IncomingPhoneNumbers.json' && method === 'POST')
        return json({ sid: PN2, phone_number: body.PhoneNumber });
      if (p.startsWith('/IncomingPhoneNumbers/')) return json({ sid: p.split('/')[2] });
      return json({ message: `unexpected ${method} ${p}` }, 404);
    });
    owner = await makeUser({ name: 'Maple Home Care', plan: 'growth' });
    await db('workspaces')
      .where({ id: owner.ws.id })
      .update({ country: 'CA', timezone: 'America/Toronto', currency: 'CAD' });
    a = await loginAs(owner);
    pub = request(await getApp());
    await a.post(W('/bots')).send({ name: 'Front desk' });
  });
  afterEach(() => calls.splice(0));
  afterAll(async () => {
    setProviderFetch(null);
    await setSecret('voice.voicebip.apiKey', '');
  });

  it('says when we have no numbers in the country and offers the own-account route', async () => {
    const r = await a.get(W('/receptionist/numbers/options?country=CA'));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      country: 'CA',
      platform: false,
      uncovered: true,
      own: { twilio: { allowed: true, connected: false }, voicebip: { fits: false } },
    });
  });

  it('checks the SID and token with Twilio before saving them', async () => {
    const bad = await a
      .post(W('/receptionist/twilio'))
      .send({ accountSid: SID, authToken: 'x'.repeat(20) });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('TWILIO_KEY_REJECTED');
    const ok = await a.post(W('/receptionist/twilio')).send({ accountSid: SID, authToken: TOKEN });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ connected: true, accountSid: SID, lines: 0 });
    const row = await db('integrations')
      .where({ workspace_id: owner.ws.id, provider: 'twilio_voice' })
      .first();
    expect(row.credentials_enc).not.toContain(TOKEN);
  });

  it('uses a number the business already has, and answers its calls with the business token', async () => {
    const list = await a.get(W('/receptionist/twilio/numbers'));
    expect(list.body.numbers).toEqual([
      expect.objectContaining({ sid: PN1, e164: '+14165550100', inUse: false, elsewhere: true }),
    ]);
    const r = await a
      .post(W('/receptionist/numbers/connect-twilio'))
      .send({ sid: PN1, country: 'CA' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.number).toMatchObject({
      e164: '+14165550100',
      ownAccount: true,
      provider: 'twilio',
    });
    // Pointed at us, not bought.
    const update = calls.find(
      (c) => c.method === 'POST' && c.path.endsWith(`/IncomingPhoneNumbers/${PN1}.json`),
    );
    expect(update.body.VoiceUrl).toBe(`${base()}/voice/incoming/${r.body.number.id}`);
    expect(
      calls.some((c) => c.method === 'POST' && c.path.endsWith('/IncomingPhoneNumbers.json')),
    ).toBe(false);

    const path = `/voice/incoming/${r.body.number.id}`;
    const params = {
      CallSid: 'CA900',
      From: '+16475550111',
      To: '+14165550100',
      CallStatus: 'ringing',
    };
    const wrong = await pub
      .post(path)
      .type('form')
      .set('x-twilio-signature', twilioSignature('someone-elses-token', `${base()}${path}`, params))
      .send(params);
    expect(wrong.status).toBe(401);
    const right = await pub
      .post(path)
      .type('form')
      .set('x-twilio-signature', twilioSignature(TOKEN, `${base()}${path}`, params))
      .send(params);
    expect(right.status).toBe(200);
    expect(right.text).toMatch(/<Response>/);
    expect((await a.get(W('/receptionist/twilio/numbers'))).body.numbers[0].inUse).toBe(true);
  });

  it('gets a new local number on their account, and releasing never deletes a number they brought', async () => {
    const r = await a
      .post(W('/receptionist/numbers/connect-twilio'))
      .send({ country: 'CA', areaCode: '905' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.number).toMatchObject({ e164: '+19055550199', ownAccount: true });
    const bought = calls.find(
      (c) => c.method === 'POST' && c.path.endsWith('/IncomingPhoneNumbers.json'),
    );
    expect(bought.body.PhoneNumber).toBe('+19055550199');
    // Own-account lines don't count against the plan.
    expect((await a.get(W('/receptionist/twilio'))).body.lines).toBe(2);
    expect((await a.delete(W('/receptionist/twilio'))).status).toBe(409);

    const nums = (await a.get(W('/receptionist'))).body.numbers;
    calls.splice(0);
    for (const n of nums)
      expect((await a.delete(W(`/receptionist/numbers/${n.id}`))).status).toBeLessThan(300);
    const unhook = calls.find((c) => c.path.endsWith(`/IncomingPhoneNumbers/${PN1}.json`));
    expect(unhook).toMatchObject({ method: 'POST', body: { VoiceUrl: '' } });
    expect(calls.some((c) => c.method === 'DELETE' && c.path.endsWith(`/${PN1}.json`))).toBe(false);
    expect(calls.some((c) => c.method === 'DELETE' && c.path.endsWith(`/${PN2}.json`))).toBe(true);
    expect((await a.delete(W('/receptionist/twilio'))).body.connected).toBe(false);
  });

  it('reads provider-formatted numbers when a business picks one from the list', async () => {
    const r = await a
      .post(W('/receptionist/numbers'))
      .send({ e164: '1 (214) 555-0142', country: 'US' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.number.e164).toBe('+12145550142');
    const bad = await a.post(W('/receptionist/numbers')).send({ e164: '12', country: 'US' });
    expect(bad.status).toBe(422);
  });
});
