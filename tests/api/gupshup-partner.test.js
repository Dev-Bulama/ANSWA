import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  makeUser,
  loginAs,
  resetState,
  drainJobs,
  getApp,
  freshTotpWindow,
  db,
} from '../helpers/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { resetPartnerTokens } from '../../src/adapters/channels/gupshup-partner.js';
import { mockOutbox } from '../../src/adapters/channels/mock.js';
import { setSecret, setSetting } from '../../src/modules/platform/settings.service.js';
import {
  syncPendingPartnerSignups,
  appNameFor,
} from '../../src/modules/messaging/gupshup-partner.js';

async function runJobs(rounds = 2) {
  for (let i = 0; i < rounds; i++) {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  }
}

const ok = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A fake Gupshup partner API. `live` flips when the business "finishes" Gupshup's signup. */
let appSeq = 0;
function fakeGupshup(state = {}) {
  const calls = [];
  state.live ??= false;
  state.phone ??= '2348031112222';
  setProviderFetch(async (url, init = {}) => {
    const u = String(url);
    const headers = Object.fromEntries(new Headers(init.headers ?? {}));
    let body = init.body ?? null;
    try {
      body = body ? JSON.parse(body) : null;
    } catch {
      body = Object.fromEntries(new URLSearchParams(body));
    }
    calls.push({ url: u, method: init.method ?? 'GET', headers, body });
    const path = new URL(u).pathname;
    if (path === '/partner/account/login') return ok({ token: 'partner-jwt' });
    if (path === '/partner/app' && init.method === 'POST') {
      if (state.nameTaken && !state.nameRetried) {
        state.nameRetried = true;
        return ok({ status: 'error', message: 'Bot Already Exists' }, 409);
      }
      appSeq += 1;
      return ok({ appId: appSeq === 1 ? 'app-0001' : `app-000${appSeq}` });
    }
    if (path.endsWith('/onboarding/embed/link'))
      return ok({ status: 'success', link: 'https://hub.gupshup.io/embed/signup?t=abc' });
    if (path.endsWith('/details'))
      return ok({
        status: 'success',
        appDetails: { live: state.live, phone: state.live ? state.phone : null },
      });
    const appAuth = headers.authorization;
    if (state.rejectAuth?.includes(appAuth))
      return ok({ status: 'error', message: 'Authentication Failed' }, 401);
    if (path.endsWith('/token/') && (init.method ?? 'GET') === 'GET')
      return ok({ status: 'success', token: { token: 'app-token-1' } });
    if (path.endsWith('/subscription')) return ok({ status: 'success' });
    if (path.endsWith('/v3/message'))
      return ok({
        messages: [{ id: `gs-msg-${calls.length}` }],
        messaging_product: 'whatsapp',
        contacts: [{ input: body.to, wa_id: body.to }],
      });
    if (path.endsWith('/templates'))
      return ok({
        status: 'success',
        templates: [
          {
            id: 'tpl-1',
            elementName: 'order_ready',
            languageCode: 'en',
            status: 'APPROVED',
            category: 'UTILITY',
            data: 'Your order {{1}} is ready',
          },
        ],
      });
    if (path.endsWith('/partnerApps')) return ok({ status: 'success', partnerAppsList: [{}] });
    return ok({ status: 'error', message: `unexpected ${path}` }, 500);
  });
  return calls;
}

describe('WhatsApp through the platform Gupshup partner account (D-085)', () => {
  let owner;
  let a;
  let admin;
  let ws;
  let botId;
  let pub;
  const W = (p) => `/api/w/${ws}${p}`;

  async function configure({ on = true, cap = 1000, testMode = false, ut = '' } = {}) {
    await setSetting('messaging', {
      providers: { whatsapp: { gupshup_partner: on } },
      gupshupPartner: { email: 'partner@example.test', monthlyMessageCap: cap, testMode },
    });
    await setSecret('messaging.gupshupPartner.clientSecret', 'client-secret-1');
    await setSecret('messaging.gupshupPartner.universalToken', ut);
    resetPartnerTokens();
  }

  beforeAll(async () => {
    owner = await makeUser({ name: 'Kemi Owner', plan: 'pro' });
    a = await loginAs(owner);
    ws = owner.ws.public_id;
    botId = (await a.post(W('/bots')).send({ name: 'Shop Bot' })).body.bot.id;
    await a.post(W(`/bots/${botId}/sources`)).send({
      type: 'text',
      title: 'FAQ',
      text: 'We deliver across Lagos. Delivery to Yaba costs ₦1,500.',
    });
    await drainJobs();
    pub = request(await getApp());
    await freshTotpWindow(3);
    admin = await loginAs(
      await makeUser({ platformRole: 'owner', workspace: false, twoFactor: true }),
    );
  });
  beforeEach(resetState);
  afterEach(() => setProviderFetch(null));
  afterAll(async () => {
    await setSetting('messaging', {
      providers: { whatsapp: { gupshup_partner: false } },
      gupshupPartner: { email: '', monthlyMessageCap: 1000, testMode: false },
    });
    for (const k of ['clientSecret', 'universalToken', 'appToken', 'mintedToken'])
      await setSecret(`messaging.gupshupPartner.${k}`, '');
    resetPartnerTokens();
  });

  it('builds Gupshup-safe app names', () => {
    const n = appNameFor('Mama Put & Sons!', 'zt');
    expect(n).toMatch(/^ztMamaPutSons[0-9a-f]{6}$/);
    expect(appNameFor('', '')).toMatch(/^business[0-9a-f]{6}$/);
  });

  it('is offered only when the admin turns it on and the partner account is set up', async () => {
    await configure({ on: false });
    expect((await a.get(W('/messaging/options'))).body.gupshupPartner).toBeNull();
    const refused = await a
      .post(W('/channels/whatsapp/partner/start'))
      .send({ phone: '08031112222' });
    expect(refused.body.error.code).toBe('PROVIDER_DISABLED');

    await setSetting('messaging', { providers: { whatsapp: { gupshup_partner: true } } });
    await setSecret('messaging.gupshupPartner.clientSecret', '');
    expect((await a.get(W('/messaging/options'))).body.gupshupPartner).toBeNull();

    await configure();
    const opts = (await a.get(W('/messaging/options'))).body;
    expect(opts.gupshupPartner).toEqual({ test: false });
    expect(opts.recommended.whatsapp).toBe('gupshup_partner');

    // Pasting Gupshup keys can't impersonate the partner flow.
    const pasted = await a
      .post(W('/channels/connect'))
      .send({ provider: 'gupshup_partner', type: 'whatsapp', credentials: {} });
    expect(pasted.status).toBe(422);
  });

  it('number → Gupshup app + signup link → live → callbacks → AI replies on WhatsApp', async () => {
    await configure();
    const state = { nameTaken: true };
    const calls = fakeGupshup(state);

    const start = await a
      .post(W('/channels/whatsapp/partner/start'))
      .send({ phone: '0803 111 2222', businessName: 'Kemi Foods', botId });
    expect(start.status, JSON.stringify(start.body)).toBe(201);
    expect(start.body.link).toBe('https://hub.gupshup.io/embed/signup?t=abc');
    const ch = start.body.channel;
    expect(ch).toMatchObject({
      provider: 'gupshup_partner',
      status: 'pending',
      address: '+2348031112222',
      isDemo: false,
    });

    const login = calls.find((c) => c.url.endsWith('/partner/account/login'));
    expect(login.body).toEqual({ email: 'partner@example.test', secret: 'client-secret-1' });
    const creates = calls.filter((c) => c.url.endsWith('/partner/app') && c.method === 'POST');
    expect(creates).toHaveLength(2); // the first name was taken
    expect(creates[1].headers.token).toBe('partner-jwt');
    expect(creates[1].body).toMatchObject({ templateMessaging: 'true' });
    expect(creates[1].body.name).toMatch(/^KemiFoods[0-9a-f]{6}$/);
    const link = calls.find((c) => c.url.includes('/onboarding/embed/link'));
    expect(link.url).toContain('/partner/app/app-0001/');
    expect(new URL(link.url).searchParams.get('user')).toBe('Kemi Foods');

    // Not finished yet: still pending.
    let check = await a.post(W(`/channels/${ch.id}/partner/check`));
    expect(check.body.channel.status).toBe('pending');

    // The business finished Gupshup's signup.
    state.live = true;
    check = await a.post(W(`/channels/${ch.id}/partner/check`));
    expect(check.body.channel).toMatchObject({ status: 'active', address: '+2348031112222' });
    const row = await db('channels').where({ public_id: ch.id }).first();
    const sub = calls.find((c) => c.url.endsWith('/partner/app/app-0001/subscription'));
    expect(sub.body).toMatchObject({
      url: `http://localhost:3000/webhooks/gupshup/${ch.id}/${row.webhook_secret}`,
      version: '2',
      modes: 'MESSAGE,SENT,DELIVERED,READ,FAILED',
    });
    expect(JSON.parse(sub.body.meta)['X-Gupshup-Webhook-Secret']).toBe(row.webhook_secret);
    // No Universal Token or partner app token: the app's own token is fetched.
    expect(calls.some((c) => c.url.endsWith('/partner/app/app-0001/token/'))).toBe(true);
    expect(sub.headers.authorization).toBe('app-token-1');

    // The team is told it's live.
    const n = await db('notifications')
      .where({ workspace_id: owner.ws.id, type: 'whatsapp_status' })
      .first();
    expect(n.title).toMatch(/live/);

    // A customer writes in (Gupshup v2 callback).
    const inbound = {
      app: 'KemiFoods',
      timestamp: Date.now(),
      version: 2,
      type: 'message',
      payload: {
        id: `gs-partner-in-${Date.now()}`,
        source: '2348037770000',
        type: 'text',
        payload: { text: 'Do you deliver to Yaba?' },
        sender: { phone: '2348037770000', name: 'Tobi' },
      },
    };
    expect((await pub.post(`/webhooks/gupshup/${ch.id}/nope`).send(inbound)).status).toBe(404);
    expect(
      (await pub.post(`/webhooks/gupshup/${ch.id}/${row.webhook_secret}`).send(inbound)).status,
    ).toBe(200);
    await runJobs();
    const conv = await db('conversations')
      .where({ channel_id: row.id })
      .orderBy('id', 'desc')
      .first();
    const reply = await db('messages')
      .where({ conversation_id: conv.id, direction: 'out' })
      .first();
    expect(reply.status).toBe('sent');
    const send = calls.find((c) => c.url.endsWith('/partner/app/app-0001/v3/message'));
    expect(send.body).toMatchObject({
      messaging_product: 'whatsapp',
      to: '2348037770000',
      type: expect.stringMatching(/text|interactive/),
    });
    expect(reply.external_id).toMatch(/^gs-msg-/);

    // Delivery receipts use Gupshup's message id.
    await pub.post(`/webhooks/gupshup/${ch.id}/${row.webhook_secret}`).send({
      type: 'message-event',
      payload: { id: 'wamid.x', gsId: reply.external_id, type: 'read', payload: {} },
    });
    await runJobs(1);
    expect((await db('messages').where({ id: reply.id }).first()).status).toBe('read');

    // Templates sync from the partner API.
    const sync = await a.post(W(`/channels/${ch.id}/templates/sync`));
    expect(sync.status).toBe(200);
    const tpls = (await a.get(W(`/channels/${ch.id}/templates`))).body.templates;
    expect(tpls[0]).toMatchObject({ name: 'order_ready', status: 'approved' });

    // The channel page shows this month's usage against the cap.
    const detail = (await a.get(W(`/channels/${ch.id}`))).body.channel;
    expect(detail.usage).toMatchObject({ limit: 1000 });
    expect(detail.usage.sent).toBeGreaterThanOrEqual(1);

    // Same number in another business: refused.
    const other = await makeUser({ plan: 'pro' });
    const b = await loginAs(other);
    const taken = await b
      .post(`/api/w/${other.ws.public_id}/channels/whatsapp/partner/start`)
      .send({ phone: '+2348031112222' });
    expect(taken.body.error.code).toBe('NUMBER_TAKEN');
  });

  it('uses the Universal Token for app calls and falls back to the partner app token', async () => {
    await configure({ ut: 'ut-123' });
    await setSecret('messaging.gupshupPartner.appToken', 'pat-legacy');
    const state = { live: true, phone: '2348035550000', rejectAuth: ['Bearer ut-123'] };
    const calls = fakeGupshup(state);
    const start = await a
      .post(W('/channels/whatsapp/partner/start'))
      .send({ phone: '+2348035550000' });
    expect(start.status, JSON.stringify(start.body)).toBe(201);
    const check = await a.post(W(`/channels/${start.body.channel.id}/partner/check`));
    expect(check.body.channel.status).toBe('active');
    const subs = calls.filter((c) => c.url.endsWith('/subscription'));
    expect(subs.map((c) => c.headers.authorization)).toEqual(['Bearer ut-123', 'pat-legacy']);
    await setSecret('messaging.gupshupPartner.appToken', '');
  });

  it('stops sending at the monthly cap and tells the business once', async () => {
    await configure({ cap: 1, testMode: true });
    fakeGupshup();
    // A fresh business: the cap counts every partner number of the business this month.
    const owner = await makeUser({ plan: 'pro' });
    const a = await loginAs(owner);
    const ws = owner.ws.public_id;
    const W = (p) => `/api/w/${ws}${p}`;
    const botId = (await a.post(W('/bots')).send({ name: 'Cap Bot' })).body.bot.id;
    const start = await a
      .post(W('/channels/whatsapp/partner/start'))
      .send({ phone: '+2348036660000', botId });
    const id = start.body.channel.id;
    await a.post(W(`/channels/${id}/partner/test-finish`));
    for (const text of ['Hello', 'Do you deliver to Yaba?']) {
      await a.post(W(`/channels/${id}/simulate`)).send({ from: '+2348030001111', text });
      await runJobs();
    }
    const ch = await db('channels').where({ public_id: id }).first();
    const outs = await db('messages')
      .join('conversations', 'conversations.id', 'messages.conversation_id')
      .where('conversations.channel_id', ch.id)
      .where('messages.direction', 'out')
      .select('messages.status', 'messages.error');
    expect(outs.filter((m) => m.status !== 'failed')).toHaveLength(1);
    expect(outs.find((m) => m.status === 'failed').error).toMatch(
      /WhatsApp messages for this month/,
    );
    const notes = await db('notifications').where({
      workspace_id: owner.ws.id,
      type: 'whatsapp_status',
      title: 'WhatsApp monthly message limit reached',
    });
    expect(notes.length).toBeGreaterThanOrEqual(1);
    const perUser = new Set(notes.map((n) => n.user_id));
    expect(notes.length).toBe(perUser.size); // once per person

    // The admin raises this business's limit.
    const raise = await admin.patch(`/api/admin/workspaces/${ws}`).send({ whatsappCap: 50 });
    expect(raise.status).toBe(200);
    const d = await admin.get(`/api/admin/workspaces/${ws}`);
    expect(d.body.whatsappPartner).toMatchObject({ limit: 50, custom: true });
    await admin.patch(`/api/admin/workspaces/${ws}`).send({ whatsappCap: null });
  });

  it('test mode runs the whole flow without Gupshup (our own signup page)', async () => {
    await configure({ testMode: true });
    const calls = fakeGupshup();
    expect((await a.get(W('/messaging/options'))).body.gupshupPartner).toEqual({ test: true });
    const start = await a
      .post(W('/channels/whatsapp/partner/start'))
      .send({ phone: '+2348037778888', botId });
    expect(start.status).toBe(201);
    const id = start.body.channel.id;
    expect(start.body.link).toBe(
      `http://localhost:3000/app/w/${ws}/channels/whatsapp-signup/${id}`,
    );
    expect(start.body.channel).toMatchObject({ isDemo: true, signup: { testMode: true } });

    // Starting again with the same number reuses the waiting channel.
    const again = await a
      .post(W('/channels/whatsapp/partner/start'))
      .send({ phone: '08037778888' });
    expect(again.body.channel.id).toBe(id);

    const done = await a.post(W(`/channels/${id}/partner/test-finish`));
    expect(done.body.channel.status).toBe('active');
    mockOutbox.length = 0;
    await a.post(W(`/channels/${id}/simulate`)).send({ from: '+2348030002222', text: 'Hi' });
    await runJobs();
    expect(mockOutbox.some((m) => m.to === '+2348030002222')).toBe(true);
    expect(calls).toHaveLength(0); // never called Gupshup

    // Finished channels can't be "test-finished" or relinked.
    expect((await a.post(W(`/channels/${id}/partner/link`))).status).toBe(409);
  });

  it('goes live from the background check when the business closed the tab', async () => {
    await configure();
    const state = { phone: '2348039990001' };
    fakeGupshup(state);
    const start = await a
      .post(W('/channels/whatsapp/partner/start'))
      .send({ phone: '+2348039990001' });
    expect((await syncPendingPartnerSignups()).live).toBe(0);
    state.live = true;
    expect((await syncPendingPartnerSignups()).live).toBe(1);
    const row = await db('channels').where({ public_id: start.body.channel.id }).first();
    expect(row.status).toBe('active');
  });

  it('lets the admin check the partner credentials', async () => {
    await configure();
    fakeGupshup();
    const r = await admin.post('/api/admin/messaging/gupshup-partner/test');
    expect(r.body).toMatchObject({ ok: true, apps: 1 });
    const put = await admin.put('/api/admin/settings/messaging').send({
      providers: { whatsapp: { gupshup: false, gupshup_partner: true } },
      gupshupPartner: { monthlyMessageCap: 500, appPrefix: 'zt' },
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const bad = await admin
      .put('/api/admin/settings/messaging')
      .send({ gupshupPartner: { appPrefix: 'z t!' } });
    expect(bad.status).toBe(422);
    await admin
      .put('/api/admin/settings/messaging')
      .send({ providers: { whatsapp: { gupshup: true } } });
  });
});
