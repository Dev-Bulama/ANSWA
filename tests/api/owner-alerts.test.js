import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, getApp, db } from '../helpers/index.js';
import { setSetting } from '../../src/modules/platform/settings.service.js';
import { SETTING_DEFAULTS } from '../../src/config/defaults.js';
import { newPublicId } from '../../src/lib/ids.js';
import { getHandler } from '../../src/jobs/registry.js';
import { monthKey } from '../../src/modules/ai/metering.js';
import { effectiveLimits } from '../../src/modules/billing/limits.js';
import { mockOutbox } from '../../src/adapters/channels/mock.js';
import {
  checkUsage,
  placeOwnerCall,
  stillBroken,
  isConnectionError,
  isCreditError,
} from '../../src/modules/billing/owner-alerts.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

describe('owner alerts: allowances, broken connections, customers waiting (D-131)', () => {
  let pub;
  beforeAll(async () => {
    pub = request(await getApp());
    await setSetting('billingOutreach', { calls: { quietStart: 0, quietEnd: 0 } });
  });
  afterAll(async () => {
    await setSetting('billingOutreach', SETTING_DEFAULTS.billingOutreach);
  });

  async function setup(name, phone) {
    const owner = await makeUser({ name, plan: 'growth' });
    const a = await loginAs(owner);
    const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
    await a.get(W('/billing'));
    const start = await a.post(W('/billing/alerts/phone')).send({ phone });
    await a.post(W('/billing/alerts/phone/verify')).send({ code: start.body.demoCode });
    const ws = await db('workspaces').where({ id: owner.ws.id }).first();
    return { owner, a, W, ws };
  }
  const rows = (wsId) => db('billing_outreach').where({ workspace_id: wsId }).orderBy('id');
  // Listeners run after the emitter returns: wait a moment for the job row.
  const job = async (uniqueKey) => {
    for (let i = 0; i < 20; i++) {
      const row = await db('jobs').where({ unique_key: uniqueKey }).first();
      if (row) return row;
      await new Promise((r) => setTimeout(r, 50));
    }
    return null;
  };
  const setAiUsed = async (ws, n) => {
    const period = monthKey();
    await db('usage_counters')
      .where({ workspace_id: ws.id, period, metric: 'global_messages' })
      .delete();
    await db('usage_counters').insert({
      workspace_id: ws.id,
      period,
      metric: 'global_messages',
      value: n,
    });
  };

  it('texts at 90%, texts and calls once when used up, and skips the call once fixed', async () => {
    const { ws, a, W } = await setup('Usage Shop', '+2348035550201');
    const { limits } = await effectiveLimits(ws);
    const limit = limits.ai_messages;
    expect(limit).toBeGreaterThan(0);

    await setAiUsed(ws, Math.ceil(limit * 0.92));
    expect(await checkUsage(ws)).toEqual([{ key: 'ai_messages', reason: 'usage_warning' }]);
    const [warn] = await rows(ws.id);
    expect(warn).toMatchObject({ reason: 'usage_warning', kind: 'whatsapp', status: 'sent' });
    expect(warn.summary).toMatch(/has used .* of its .* AI messages this month/);
    // The same warning isn't sent twice.
    await checkUsage(ws);
    expect(await rows(ws.id)).toHaveLength(1);

    await setAiUsed(ws, limit);
    await checkUsage(ws);
    const used = (await rows(ws.id)).at(-1);
    expect(used).toMatchObject({ reason: 'usage_exhausted', kind: 'whatsapp' });
    expect(used.summary).toMatch(/your AI assistant has stopped replying/);
    const issueKey = `usage:${ws.id}:${monthKey()}:ai_messages:100`;
    const queued = await job(`oc:${issueKey}`);
    // The call waits two hours.
    expect(new Date(queued.run_at).getTime() - Date.now()).toBeGreaterThan(110 * 60_000);

    // Two hours later, still used up: one call.
    await getHandler('owner.alerts.call')(json(queued.payload));
    const call = (await rows(ws.id)).find((r) => r.kind === 'call');
    expect(call).toMatchObject({ reason: 'usage_exhausted', status: 'calling' });
    const open = await pub
      .post(`/voice/billing/${call.public_id}`)
      .type('form')
      .send({ CallStatus: 'in-progress' });
    expect(open.text).toMatch(/used all .* AI messages included this month/);
    expect(open.text).toMatch(/Press 1/);
    const before = mockOutbox.length;
    const pressed = await pub
      .post(`/voice/billing/${call.public_id}/turn`)
      .type('form')
      .send({ Digits: '1' });
    expect(pressed.text).toMatch(/sent the link by WhatsApp/);
    expect(pressed.text).toMatch(/<Hangup\/>/);
    const link = mockOutbox.slice(before).find((m) => m.to === '+2348035550201');
    expect(link.text).toMatch(/here's the link for .*\/billing/);
    // Only one call per problem.
    expect(await placeOwnerCall(ws, 'usage_exhausted', {}, { issueKey })).toEqual({
      skipped: 'already_called',
    });

    // Fixed before the call (a top-up): nothing rings.
    await setAiUsed(ws, 10);
    expect(await stillBroken(ws, { type: 'usage', key: 'ai_messages' })).toBe(false);

    // The owner's switch.
    await a.put(W('/billing/alerts')).send({ usageCalls: false });
    expect(
      await placeOwnerCall(ws, 'usage_exhausted', {}, { issueKey: 'usage:test:other' }),
    ).toEqual({ skipped: 'owner_opted_out' });
  });

  it('a rejected own AI key: text now, a call later only while it is still broken', async () => {
    const { ws } = await setup('Key Shop', '+2348035550202');
    await db('ai_keys').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      provider: 'openai',
      key_enc: 'x',
      key_hint: 'sk-…1234',
      status: 'valid',
    });
    const { markKeyInvalid } = await import('../../src/modules/ai/keys.service.js');
    await markKeyInvalid(ws.id, 'openai', '401 Incorrect API key provided');
    const [msg] = await rows(ws.id);
    expect(msg).toMatchObject({ reason: 'connection_broken', status: 'sent' });
    expect(msg.summary).toMatch(/Your OpenAI key was rejected .* Fix it here: .*\/settings\/ai/);
    const check = { type: 'ai_key', provider: 'openai' };
    expect(await stillBroken(ws, check)).toBe(true);
    const queued = await db('jobs')
      .where('unique_key', 'like', `oc:conn:${ws.id}:ai_key:openai:%`)
      .first();
    expect(queued).toBeTruthy();
    // Marking it invalid again (the next failed reply) doesn't text again.
    await markKeyInvalid(ws.id, 'openai', '401 again');
    expect(await rows(ws.id)).toHaveLength(1);
    // The owner pastes a new key: the queued call is dropped.
    await db('ai_keys').where({ workspace_id: ws.id }).update({ status: 'valid' });
    await getHandler('owner.alerts.call')(json(queued.payload));
    expect((await rows(ws.id)).some((r) => r.kind === 'call')).toBe(false);
  });

  it('recognises connection and credit errors', () => {
    expect(isConnectionError({ status: 401, message: 'x' })).toBe(true);
    expect(
      isConnectionError({ message: 'Error validating access token: Session has expired' }),
    ).toBe(true);
    expect(isConnectionError({ message: '131026 Message undeliverable' })).toBe(false);
    expect(isCreditError({ status: 429, message: 'insufficient_quota' })).toBe(true);
    expect(isCreditError({ message: 'Your credit balance is too low' })).toBe(true);
    expect(isCreditError({ status: 429, message: 'Rate limit reached' })).toBe(false);
  });

  async function waitingConversation(ws, question) {
    const [contactId] = await db('contacts').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      name: 'Tolu',
    });
    const [channelId] = await db('channels').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      type: 'web',
      provider: 'web',
      name: 'Website',
      status: 'active',
    });
    const [convId] = await db('conversations').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      channel_id: channelId,
      contact_id: contactId,
      status: 'open',
      last_message_at: new Date(),
    });
    await db('messages').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      conversation_id: convId,
      direction: 'in',
      sender: 'contact',
      type: 'text',
      body: question,
    });
    const conv = await db('conversations').where({ id: convId }).first();
    const { handoff } = await import('../../src/modules/widget/service.js');
    await handoff(conv, 'asked');
    const h = await db('handoffs').where({ conversation_id: convId }).first();
    return { conv, h };
  }

  it('rings the owner when a customer who asked for a person gets no reply', async () => {
    const { ws } = await setup('Wait Shop', '+2348035550203');
    const { h } = await waitingConversation(ws, 'Can someone call me about a bulk order?');
    const queued = await job(`ocw:${h.id}`);
    expect(new Date(queued.run_at).getTime() - Date.now()).toBeGreaterThan(9 * 60_000);
    await getHandler('owner.alerts.waiting')(json(queued.payload));
    const call = (await rows(ws.id)).find((r) => r.kind === 'call');
    expect(call).toMatchObject({ reason: 'customer_waiting', status: 'calling' });
    const open = await pub
      .post(`/voice/billing/${call.public_id}`)
      .type('form')
      .send({ CallStatus: 'in-progress' });
    expect(open.text).toMatch(/Tolu has been waiting .* minutes/);
    expect(open.text).toMatch(/They asked: Can someone call me about a bulk order\?/);
    // Another customer; this time the owner doesn't pick up: a text instead.
    const second = await waitingConversation(ws, 'Can someone call me about a bulk order?');
    await getHandler('owner.alerts.waiting')(json((await job(`ocw:${second.h.id}`)).payload));
    const missed = (await rows(ws.id)).filter((r) => r.kind === 'call').at(-1);
    expect(missed.id).not.toBe(call.id);
    await pub
      .post(`/voice/billing/${missed.public_id}/status`)
      .type('form')
      .send({ CallStatus: 'no-answer', CallDuration: '0' });
    const text = (await rows(ws.id)).find((r) => r.kind !== 'call');
    expect(text).toMatchObject({ reason: 'customer_waiting', status: 'sent' });
    expect(text.summary).toMatch(/Tolu has waited .* minutes for a reply: "Can someone call me/);
  });

  it('no call when someone replied, in quiet hours, or past the daily cap', async () => {
    const { ws, owner } = await setup('Calm Shop', '+2348035550204');
    const first = await waitingConversation(ws, 'Hello?');
    await db('messages').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      conversation_id: first.conv.id,
      direction: 'out',
      sender: 'agent',
      sender_user_id: owner.user.id,
      type: 'text',
      body: 'Hi, I’m here.',
      created_at: new Date(Date.now() + 1000),
    });
    await getHandler('owner.alerts.waiting')({
      workspaceId: ws.id,
      conversationId: first.conv.id,
      handoffId: first.h.id,
    });
    expect((await rows(ws.id)).some((r) => r.kind === 'call')).toBe(false);

    // Quiet all day: a waiting-customer call is skipped, not saved for the morning.
    await setSetting('billingOutreach', { calls: { quietStart: 0, quietEnd: 23 } });
    const late = await placeOwnerCall(
      ws,
      'customer_waiting',
      {},
      { issueKey: 'wait:quiet', deferQuiet: false, now: new Date('2026-12-14T12:00:00Z') },
    );
    expect(late).toEqual({ skipped: 'quiet_hours' });
    await setSetting('billingOutreach', {
      calls: { quietStart: 0, quietEnd: 0 },
      ownerAlerts: { maxCallsPerDay: 1 },
    });
    const vars = { workspace: ws.name, customer: 'A', minutes: '10', question: '', url: 'u' };
    expect(
      await placeOwnerCall(ws, 'customer_waiting', vars, { issueKey: 'wait:cap1' }),
    ).toMatchObject({ kind: 'call' });
    expect(await placeOwnerCall(ws, 'customer_waiting', vars, { issueKey: 'wait:cap2' })).toEqual({
      skipped: 'daily_cap',
    });
    await setSetting('billingOutreach', { ownerAlerts: { maxCallsPerDay: 3 } });
  });

  it('own Voicebip account: low balance and a rejected key', async () => {
    const { ws } = await setup('Line Shop', '+2348035550206');
    const { encrypt } = await import('../../src/lib/crypto.js');
    const { setOwnVoicebipFactory } = await import('../../src/modules/receptionist/voicebip.js');
    const { checkVoicebipAccounts } = await import('../../src/modules/billing/owner-alerts.js');
    await db('integrations').insert({
      workspace_id: ws.id,
      provider: 'voicebip',
      status: 'connected',
      credentials_enc: encrypt(JSON.stringify({ apiKey: 'vb_test', signingSecret: 's' })),
    });
    let reply = { ok: true, balance: { amount: 400, currency: 'NGN' } };
    setOwnVoicebipFactory(() => ({
      testConnection: async () => {
        if (reply instanceof Error) throw reply;
        return reply;
      },
    }));
    try {
      await checkVoicebipAccounts();
      const low = (await rows(ws.id)).at(-1);
      expect(low).toMatchObject({ reason: 'connection_broken', status: 'sent' });
      expect(low.summary).toMatch(/Voicebip balance is low \(₦400\)/);
      expect(await stillBroken(ws, { type: 'voicebip', problem: 'balance' })).toBe(true);
      reply = { ok: true, balance: { amount: 25000, currency: 'NGN' } };
      expect(await stillBroken(ws, { type: 'voicebip', problem: 'balance' })).toBe(false);

      reply = Object.assign(new Error('401 Unauthorized'), { status: 401 });
      await checkVoicebipAccounts();
      expect((await rows(ws.id)).at(-1).summary).toMatch(/rejected our key/);
      const row = await db('integrations').where({ workspace_id: ws.id }).first();
      expect(row.status).toBe('error');
    } finally {
      setOwnVoicebipFactory(null);
      await db('integrations').where({ workspace_id: ws.id }).delete();
    }
  });

  it('owners and admins can change the settings', async () => {
    const { a, W } = await setup('Switch Shop', '+2348035550205');
    const r = await a.put(W('/billing/alerts')).send({ waitingCalls: false });
    expect(r.body.prefs).toMatchObject({
      usageCalls: true,
      connectionCalls: true,
      waitingCalls: false,
    });
  });
});
