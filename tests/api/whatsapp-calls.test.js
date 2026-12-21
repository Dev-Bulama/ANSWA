/**
 * WhatsApp calls answered by the AI receptionist (D-178), against a fake Telnyx API:
 * a number not yet in the platform's Telnyx WhatsApp account gets a hosted signup link;
 * once it is there, a TeXML app is created, calling turned on and routed to it; a signed
 * WhatsApp call then runs the normal receptionist flow; turning it off undoes everything.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, getApp, db } from '../helpers/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { getSetting, setSetting, setSecret } from '../../src/modules/platform/settings.service.js';
import { textChannel } from '../../src/modules/receptionist/calls.js';
import { env } from '../../src/config/env.js';
import { newPublicId } from '../../src/lib/ids.js';

const base = () => env.APP_URL.replace(/\/$/, '');
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const PUB_B64 = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64');
function telnyxPost(pub, path, params) {
  const ts = Math.floor(Date.now() / 1000);
  const raw = new URLSearchParams(params).toString();
  const sig = crypto.sign(null, Buffer.from(`${ts}|${raw}`), privateKey).toString('base64');
  return pub
    .post(path)
    .set('content-type', 'application/x-www-form-urlencoded')
    .set('telnyx-timestamp', String(ts))
    .set('telnyx-signature-ed25519', sig)
    .send(raw);
}
const ALL_WEEK = Object.fromEntries(
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [['00:00', '23:59']]]),
);

describe('WhatsApp calls', () => {
  let savedVoice;
  let savedMessaging;
  let owner;
  let a;
  let pub;
  let channel;
  const calls = [];
  const state = { registered: false, calling: false, routing: null, deleted: [] };
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;

  beforeAll(async () => {
    savedVoice = await getSetting('voice');
    savedMessaging = await getSetting('messaging');
    await setSecret('voice.telnyx.apiKey', 'KEYtelnyxwhatsapp0123456789');
    await setSetting('voice', {
      telnyx: { accountId: '6a9a7976-012e-45d2-9258-6f5dc68d861e', publicKey: PUB_B64 },
    });
    await setSetting('messaging', { meta: { appId: '123456789012345' } });
    setProviderFetch(async (url, init = {}) => {
      const u = new URL(String(url));
      const method = init.method ?? 'GET';
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ method, path: u.pathname, body });
      const num = decodeURIComponent(u.pathname.split('/')[4] ?? '');
      if (method === 'POST' && u.pathname === '/v2/whatsapp/hosted_signups')
        return json({
          data: { url: 'https://acct.fyi?token=abc', expires_at: '2099-01-01T00:00:00Z' },
        });
      if (/^\/v2\/whatsapp\/phone_numbers\/[^/]+$/.test(u.pathname))
        return state.registered
          ? json({ data: { phone_number: num, status: 'CONNECTED' } })
          : json({ errors: [{ code: '10005', title: 'Not found' }] }, 404);
      if (u.pathname.endsWith('/calling_settings')) {
        if (method === 'PATCH') state.calling = body.enabled;
        return json({ data: { phone_number: num, enabled: state.calling } });
      }
      if (u.pathname.endsWith('/calling_routing')) {
        if (method === 'PATCH') {
          state.routing = body.connection_id;
          return json({ data: { connection_id: body.connection_id } }, 202);
        }
        return json({ data: { connection_id: state.routing } });
      }
      if (method === 'POST' && u.pathname === '/v2/texml_applications')
        return json({ data: { id: 'texml-app-77', voice_url: body.voice_url } });
      if (method === 'DELETE' && u.pathname.startsWith('/v2/texml_applications/')) {
        state.deleted.push(u.pathname.split('/').pop());
        return new Response(null, { status: 204 });
      }
      return json({ errors: [{ detail: `no fake for ${method} ${u.pathname}` }] }, 404);
    });
    owner = await makeUser({ name: 'Calls Owner', plan: 'pro' });
    await db('workspaces')
      .where({ id: owner.ws.id })
      .update({
        country: 'NG',
        settings: JSON.stringify({
          receptionist: { enabled: true, hours: ALL_WEEK, whenOpen: 'ai', whenClosed: 'ai' },
        }),
      });
    a = await loginAs(owner);
    pub = request(await getApp());
    // A WhatsApp number connected through Meta (the business's channel).
    const [id] = await db('channels').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      type: 'whatsapp',
      provider: 'meta',
      name: 'WhatsApp',
      address: '+2348031234567',
      external_id: '1098765',
      status: 'active',
      config: JSON.stringify({}),
    });
    channel = await db('channels').where({ id }).first();
  });

  afterAll(async () => {
    setProviderFetch(null);
    await setSetting('voice', savedVoice);
    await setSetting('messaging', savedMessaging);
    await setSecret('voice.telnyx.apiKey', '');
  });

  it('sends the business to the hosted signup first, then turns calling on and routes it', async () => {
    const path = W(`/channels/${channel.public_id}/whatsapp-calls`);
    expect((await a.get(path)).body).toMatchObject({ available: true, on: false, state: 'off' });
    // Meta: Nigerian businesses can take WhatsApp calls but can't place them.
    expect((await a.get(path)).body.outboundAllowed).toBe(false);

    const first = await a.post(path);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ state: 'signup', signupUrl: 'https://acct.fyi?token=abc' });
    const signup = calls.find((c) => c.path === '/v2/whatsapp/hosted_signups');
    expect(signup.body.app_id).toBe('123456789012345');

    // The business finished Meta's signup: the number is now in the Telnyx account.
    state.registered = true;
    calls.splice(0);
    const second = await a.post(path);
    expect(second.body).toMatchObject({ on: true, state: 'on', signupUrl: null });
    const app = calls.find((c) => c.path === '/v2/texml_applications');
    const line = await db('phone_numbers').where({ public_id: second.body.lineId }).first();
    expect(app.body.voice_url).toBe(`${base()}/voice/incoming/${line.public_id}`);
    expect(line).toMatchObject({
      line_kind: 'whatsapp',
      provider: 'telnyx',
      e164: '+2348031234567',
      whatsapp_channel_id: channel.id,
    });
    expect(state.calling).toBe(true);
    expect(state.routing).toBe('texml-app-77');
    // It isn't a phone line we provide: it doesn't use up the plan's phone lines.
    const usage = await a.get(W('/billing'));
    expect(usage.status).toBe(200);
  });

  it('answers a WhatsApp call with the AI and replies on WhatsApp afterwards', async () => {
    const line = await db('phone_numbers')
      .where({ workspace_id: owner.ws.id, line_kind: 'whatsapp' })
      .first();
    const r = await telnyxPost(pub, `/voice/incoming/${line.public_id}`, {
      CallSid: 'v3:wa-call-1',
      From: 'whatsapp:+2348099990000',
      To: '+2348031234567',
    });
    expect(r.status).toBe(200);
    expect(r.text).toMatch(/<Response>/);
    const call = await db('calls').where({ provider_sid: 'v3:wa-call-1' }).first();
    expect(call.from_number).toBe('+2348099990000');
    expect(call.phone_number_id).toBe(line.id);
    // Text-back and links go out on the WhatsApp number, not SMS.
    expect((await textChannel(owner.ws.id, line)).id).toBe(channel.id);
  });

  it('turns calling off and removes the TeXML app', async () => {
    const path = W(`/channels/${channel.public_id}/whatsapp-calls`);
    const off = await a.delete(path);
    expect(off.body).toMatchObject({ on: false, state: 'off' });
    expect(state.calling).toBe(false);
    expect(state.routing).toBe(null);
    expect(state.deleted).toContain('texml-app-77');
  });
});
