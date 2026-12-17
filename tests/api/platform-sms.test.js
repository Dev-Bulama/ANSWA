import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { makeUser, loginAs, resetState, drainJobs, freshTotpWindow, db } from '../helpers/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { setSecret, setSetting } from '../../src/modules/platform/settings.service.js';
import { recordInbound } from '../../src/modules/messaging/inbound.js';
import { syncSenders } from '../../src/modules/messaging/platform-sms.js';
import { bump, monthKey } from '../../src/modules/ai/metering.js';

const ok = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A fake Termii API: sender IDs (list/request), send and balance. */
function fakeTermii(state = {}) {
  const calls = [];
  state.senders ??= [];
  setProviderFetch(async (url, init = {}) => {
    const u = new URL(String(url));
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ path: u.pathname, query: Object.fromEntries(u.searchParams), body });
    if (u.pathname === '/api/sender-id/request') {
      state.senders.push({ sender_id: body.sender_id, status: 'pending' });
      return ok({ code: 'ok', message: 'Sender Id requested.' });
    }
    if (u.pathname === '/api/sender-id')
      return ok({ data: state.senders, next_page_url: null, last_page: 1 });
    if (u.pathname === '/api/sms/send') return ok({ message_id: `t-${calls.length}`, code: 'ok' });
    if (u.pathname === '/api/get-balance') return ok({ user: 'Platform Ltd', balance: 5000 });
    return ok({ message: `unexpected ${u.pathname}` }, 404);
  });
  return calls;
}

async function runJobs(rounds = 3) {
  for (let i = 0; i < rounds; i++) {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  }
}

// These tests size the allowance with the admin's monthlyCap: take the plan's own SMS allowance
// (D-162) off Pro while they run, and put it back after.
let savedProLimits;
async function useMonthlyCap() {
  const plan = await db('plans').where({ code: 'pro' }).first();
  savedProLimits = plan.limits;
  const limits = typeof plan.limits === 'string' ? JSON.parse(plan.limits) : { ...plan.limits };
  delete limits.sms_messages;
  await db('plans')
    .where({ id: plan.id })
    .update({ limits: JSON.stringify(limits) });
}
async function restorePlan() {
  const v = typeof savedProLimits === 'string' ? savedProLimits : JSON.stringify(savedProLimits);
  await db('plans').where({ code: 'pro' }).update({ limits: v });
}

describe('SMS through the platform Termii account (D-127)', () => {
  let owner;
  let a;
  let ws;
  let wsRow;
  let botId;
  let admin;
  const W = (p) => `/api/w/${ws}${p}`;

  async function configure(over = {}, key = 'termii-platform-key') {
    await setSetting('messaging', {
      platformSms: {
        enabled: true,
        senderId: 'Zplat',
        channel: 'dnd',
        monthlyCap: 200,
        allowOwnSender: true,
        testMode: false,
        ...over,
      },
    });
    await setSecret('messaging.platformSms.apiKey', key);
  }

  async function removeChannels() {
    await db('channels').where({ workspace_id: wsRow.id, provider: 'platform_sms' }).delete();
  }

  beforeAll(async () => {
    await useMonthlyCap();
    owner = await makeUser({ name: 'Ada Owner', plan: 'pro' });
    a = await loginAs(owner);
    ws = owner.ws.public_id;
    wsRow = await db('workspaces').where({ public_id: ws }).first();
    botId = (await a.post(W('/bots')).send({ name: 'Shop Bot' })).body.bot.id;
    await a.post(W(`/bots/${botId}/sources`)).send({
      type: 'text',
      title: 'FAQ',
      text: 'We open 9am to 6pm, Monday to Saturday.',
    });
    await drainJobs();
    await freshTotpWindow(3);
    admin = await loginAs(
      await makeUser({ platformRole: 'owner', workspace: false, twoFactor: true }),
    );
  });
  beforeEach(resetState);
  afterEach(async () => {
    setProviderFetch(null);
    await removeChannels();
    await db('usage_counters').where({ workspace_id: wsRow.id, metric: 'sms_messages' }).delete();
  });
  afterAll(async () => {
    await restorePlan();
    await setSetting('messaging', {
      platformSms: {
        enabled: false,
        senderId: '',
        channel: 'generic',
        monthlyCap: 200,
        allowOwnSender: true,
        testMode: false,
      },
    });
    await setSecret('messaging.platformSms.apiKey', '');
  });

  it('is offered only when the admin turns it on with a key and sender name', async () => {
    await setSetting('messaging', { platformSms: { enabled: false, senderId: 'Zplat' } });
    await setSecret('messaging.platformSms.apiKey', 'k');
    let opts = (await a.get(W('/messaging/options'))).body;
    expect(opts.platformSms).toBeNull();
    expect(opts.providers.sms.platform_sms).toBe(false);
    const refused = await a.post(W('/channels/sms/platform')).send({});
    expect(refused.body.error.code).toBe('PROVIDER_DISABLED');

    await configure({}, '');
    expect((await a.get(W('/messaging/options'))).body.platformSms).toBeNull();

    await configure();
    opts = (await a.get(W('/messaging/options'))).body;
    expect(opts.platformSms).toEqual({ test: false, senderId: 'Zplat', ownSender: true });
    expect(opts.providers.sms.platform_sms).toBe(true);
    // Other SMS providers stay as the admin set them.
    expect(opts.providers.sms.termii).toBeDefined();
  });

  it('connects with one click, requests the business sender name and switches to it once approved', async () => {
    await configure();
    const state = {};
    const calls = fakeTermii(state);
    const res = await a.post(W('/channels/sms/platform')).send({ senderId: 'AdaShop', botId });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.channel).toMatchObject({
      type: 'sms',
      provider: 'platform_sms',
      status: 'active',
      address: 'Zplat',
      sender: { name: 'AdaShop', status: 'pending' },
    });
    const req = calls.find((c) => c.path === '/api/sender-id/request');
    expect(req.body).toMatchObject({
      sender_id: 'AdaShop',
      company: wsRow.name,
      api_key: 'termii-platform-key',
    });
    expect(req.body.usecase).toMatch(/order and booking updates/);

    // Only one platform SMS channel per business.
    const again = await a.post(W('/channels/sms/platform')).send({});
    expect(again.status).toBe(409);

    // A customer conversation: replies go out with the platform name while the own one is pending.
    const ch = await db('channels').where({ public_id: res.body.channel.id }).first();
    await recordInbound('platform_sms', ch.id, {
      kind: 'message',
      externalId: 'in-1',
      address: ch.address,
      from: '+2348031234567',
      at: new Date(),
      type: 'text',
      text: 'What time do you open?',
    });
    await runJobs();
    let sends = calls.filter((c) => c.path === '/api/sms/send');
    expect(sends.length).toBeGreaterThan(0);
    expect(sends[0].body).toMatchObject({
      from: 'Zplat',
      to: '2348031234567',
      channel: 'dnd',
      api_key: 'termii-platform-key',
    });

    // Counted against the plan allowance.
    const detail = (await a.get(W(`/channels/${res.body.channel.id}`))).body.channel;
    expect(detail.smsUsage.used).toBeGreaterThan(0);
    expect(detail.smsUsage.limit).toBe(200);

    // Termii approves the name: the next check switches it on.
    state.senders = [{ sender_id: 'ADASHOP', status: 'unblock' }];
    expect(await syncSenders()).toBe(1);
    const after = (await a.get(W(`/channels/${res.body.channel.id}`))).body.channel;
    expect(after.address).toBe('AdaShop');
    expect(after.sender.status).toBe('approved');

    await recordInbound('platform_sms', ch.id, {
      kind: 'message',
      externalId: 'in-2',
      address: 'AdaShop',
      from: '+2348031234567',
      at: new Date(),
      type: 'text',
      text: 'Are you open on Saturday?',
    });
    const before = calls.filter((c) => c.path === '/api/sms/send').length;
    await runJobs();
    sends = calls.filter((c) => c.path === '/api/sms/send');
    expect(sends.length).toBeGreaterThan(before);
    expect(sends.at(-1).body.from).toBe('AdaShop');
  });

  it('rejects bad sender names and lets the business try another after a refusal', async () => {
    await configure();
    const state = {};
    fakeTermii(state);
    const res = await a.post(W('/channels/sms/platform')).send({});
    expect(res.status).toBe(201);
    expect(res.body.channel.sender).toBeNull();
    const url = W(`/channels/${res.body.channel.id}/sender`);
    const bad = await a.post(url).send({ senderId: '12345' });
    expect(bad.status).toBe(422);
    expect((await a.post(url).send({ senderId: 'Ada Shop' })).status).toBe(422);

    expect((await a.post(url).send({ senderId: 'AdaFoods' })).status).toBe(200);
    state.senders = [{ sender_id: 'AdaFoods', status: 'block' }];
    await syncSenders();
    const ch = (await a.get(W(`/channels/${res.body.channel.id}`))).body.channel;
    expect(ch.sender.status).toBe('blocked');
    expect(ch.address).toBe('Zplat');

    const retry = await a.post(url).send({ senderId: 'AdaFoodsNG' });
    expect(retry.body.channel.sender).toMatchObject({ name: 'AdaFoodsNG', status: 'pending' });

    // Other SMS channels can't use the sender route.
    const demo = await a
      .post(W('/channels/connect'))
      .send({ provider: 'demo', type: 'sms', name: 'Demo SMS' });
    if (demo.status === 201) {
      const r = await a
        .post(W(`/channels/${demo.body.channel.id}/sender`))
        .send({ senderId: 'Xyz' });
      expect(r.status).toBe(404);
      await db('channels').where({ public_id: demo.body.channel.id }).delete();
    }
  });

  it('stops at the monthly allowance and when the plan does not include it', async () => {
    await configure({ monthlyCap: 1 });
    const calls = fakeTermii();
    const res = await a.post(W('/channels/sms/platform')).send({ botId });
    const ch = await db('channels').where({ public_id: res.body.channel.id }).first();
    await bump(wsRow.id, monthKey(), 'sms_messages', 1);
    await recordInbound('platform_sms', ch.id, {
      kind: 'message',
      externalId: 'in-cap',
      address: ch.address,
      from: '+2348039990000',
      at: new Date(),
      type: 'text',
      text: 'Hello?',
    });
    await runJobs();
    expect(calls.filter((c) => c.path === '/api/sms/send')).toHaveLength(0);
    const failed = await db('messages')
      .where({ workspace_id: wsRow.id, direction: 'out', status: 'failed' })
      .orderBy('id', 'desc')
      .first();
    expect(failed.error).toMatch(/used its 1 SMS for this month and has no SMS credits/);
    await removeChannels();

    // A plan limit of 0 means "not included".
    const plan = await db('plans').where({ code: 'pro' }).first();
    const limits = JSON.parse(
      typeof plan.limits === 'string' ? plan.limits : JSON.stringify(plan.limits),
    );
    await db('plans')
      .where({ id: plan.id })
      .update({ limits: JSON.stringify({ ...limits, sms_messages: 0 }) });
    try {
      // With prepaid credits on sale (D-156) the business can still connect and buy credits…
      const allowed = await a.post(W('/channels/sms/platform')).send({});
      expect(allowed.status).toBe(201);
      await removeChannels();
      // …without them, "not included" stops the connection.
      await configure({ credits: { enabled: false } });
      const refused = await a.post(W('/channels/sms/platform')).send({});
      expect(refused.status).toBe(402);
      expect(refused.body.error.code).toBe('PLAN_LIMIT');
    } finally {
      await configure({ credits: { enabled: true } });
      await db('plans')
        .where({ id: plan.id })
        .update({ limits: JSON.stringify(limits) });
    }
  });

  it('test mode simulates Termii and approves sender names on the next check', async () => {
    await configure({ testMode: true, senderId: '' }, '');
    const calls = fakeTermii();
    const opts = (await a.get(W('/messaging/options'))).body.platformSms;
    expect(opts.test).toBe(true);
    const res = await a.post(W('/channels/sms/platform')).send({ senderId: 'AdaTest', botId });
    expect(res.status).toBe(201);
    const sim = await a
      .post(W(`/channels/${res.body.channel.id}/simulate`))
      .send({ from: '08031230000', text: 'Hi there' });
    expect(sim.status).toBeLessThan(300);
    await runJobs();
    await syncSenders();
    const ch = (await a.get(W(`/channels/${res.body.channel.id}`))).body.channel;
    expect(ch.sender.status).toBe('approved');
    expect(calls).toHaveLength(0);
  });

  it('admin can save the settings and test the key', async () => {
    const saved = await admin.put('/api/admin/settings/messaging').send({
      platformSms: {
        enabled: true,
        senderId: 'Zplat',
        monthlyCap: 500,
        channel: 'generic',
        testMode: false,
      },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBeLessThan(300);
    const bad = await admin
      .put('/api/admin/settings/messaging')
      .send({ platformSms: { senderId: 'has space' } });
    expect(bad.status).toBe(422);

    await setSecret('messaging.platformSms.apiKey', 'termii-platform-key');
    fakeTermii({ senders: [{ sender_id: 'Zplat', status: 'unblock' }] });
    const t = await admin.post('/api/admin/messaging/platform-sms/test');
    expect(t.body).toMatchObject({ ok: true, account: 'Platform Ltd', senderStatus: 'approved' });
  });
});
