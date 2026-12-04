import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { makeUser, loginAs, resetState, drainJobs, ask, db } from '../helpers/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import {
  setSecret,
  setSetting,
  invalidateSettings,
  getSetting,
} from '../../src/modules/platform/settings.service.js';
import { bump, monthKey, dayKey, checkDailyCap } from '../../src/modules/ai/metering.js';

const sse = (events) =>
  new Response(
    new ReadableStream({
      start(c) {
        for (const [e, d] of events)
          c.enqueue(new TextEncoder().encode(`event: ${e}\ndata: ${JSON.stringify(d)}\n\n`));
        c.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );

function claudeReply(text, model = 'claude-opus-5-5') {
  return sse([
    [
      'message_start',
      {
        type: 'message_start',
        message: {
          id: 'm1',
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          stop_reason: null,
          usage: { input_tokens: 1000, output_tokens: 1 },
        },
      },
    ],
    [
      'content_block_start',
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    ],
    [
      'content_block_delta',
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    ],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    [
      'message_delta',
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 50 } },
    ],
    ['message_stop', { type: 'message_stop' }],
  ]);
}

function openaiReply(text) {
  const body = [
    `data: ${JSON.stringify({ model: 'gpt-5.6-sol', choices: [{ delta: { content: text }, finish_reason: 'stop' }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 800, completion_tokens: 40 } })}\n\n`,
    'data: [DONE]\n\n',
  ];
  return new Response(
    new ReadableStream({
      start(c) {
        for (const b of body) c.enqueue(new TextEncoder().encode(b));
        c.close();
      },
    }),
    { status: 200 },
  );
}

/** Fake provider network: routes by URL; records calls. */
function fakeProviders(handlers) {
  const calls = [];
  setProviderFetch(async (url, init = {}) => {
    const u = String(url);
    const headers = Object.fromEntries(new Headers(init.headers ?? {}));
    calls.push({ url: u, headers, body: init.body ? JSON.parse(init.body) : null });
    for (const [match, fn] of handlers) if (u.includes(match)) return fn(u, init, headers);
    return new Response(JSON.stringify({ error: { message: 'unexpected call' } }), { status: 500 });
  });
  return calls;
}

describe('AI keys, key resolution, quotas and caps', () => {
  let owner;
  let a;
  let ws;
  let botId;

  beforeAll(async () => {
    owner = await makeUser({ name: 'Keys Owner', plan: 'growth' });
    a = await loginAs(owner);
    ws = owner.ws.public_id;
    // Pinned to Claude first, GPT second: these tests fake both providers in that order.
    botId = (
      await a
        .post(`/api/w/${ws}/bots`)
        .send({ name: 'Keys bot', provider: 'anthropic', model: 'claude-opus-5-5' })
    ).body.bot.id;
    await a
      .patch(`/api/w/${ws}/bots/${botId}`)
      .send({ fallbackProvider: 'openai', fallbackModel: 'gpt-5.6-sol' });
    await a.post(`/api/w/${ws}/bots/${botId}/sources`).send({
      type: 'text',
      title: 'Hours',
      text: 'We are open Monday to Saturday from 9am to 10pm. Delivery to Lekki costs ₦2,500.',
    });
    await drainJobs();
  });
  beforeEach(resetState);
  afterEach(async () => {
    setProviderFetch(null);
    for (const k of ['ai.openai.apiKey', 'ai.anthropic.apiKey', 'ai.voyage.apiKey'])
      await setSecret(k, '');
    await db('ai_keys').where({ workspace_id: owner.ws.id }).delete();
    await db('usage_counters').where({ workspace_id: owner.ws.id }).delete();
    await db('usage_counters').where({ workspace_id: 0 }).delete();
    await setSetting('ai', {
      globalKey: { enabled: true, disabledUntil: null, dailyCapUsd: 50 },
      plans: { growth: { allowGlobal: true, spendCapUsd: 100 } },
    });
    invalidateSettings();
  });
  afterAll(() => setProviderFetch(null));

  it('validates and stores a BYOK key encrypted, returning it masked only', async () => {
    fakeProviders([
      [
        '/v1/models',
        () =>
          new Response(JSON.stringify({ data: [{ id: 'claude-opus-5-5' }], has_more: false }), {
            status: 200,
          }),
      ],
    ]);
    expect((await a.put(`/api/w/${ws}/ai/keys/anthropic`).send({ key: 'not-a-key' })).status).toBe(
      422,
    );
    const r = await a
      .put(`/api/w/${ws}/ai/keys/anthropic`)
      .send({ key: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz1234' });
    expect(r.status).toBe(200);
    expect(r.body.key).toMatchObject({
      provider: 'anthropic',
      status: 'valid',
      hint: 'sk-ant-…1234',
    });
    const list = await a.get(`/api/w/${ws}/ai/keys`);
    expect(JSON.stringify(list.body)).not.toContain('abcdefghijklmnop');
    const row = await db('ai_keys').where({ workspace_id: owner.ws.id }).first();
    expect(Buffer.from(row.key_enc).toString('utf8')).not.toContain('sk-ant');
    const audit = await db('audit_logs')
      .where({ action: 'ai.key_saved' })
      .orderBy('id', 'desc')
      .first();
    expect(JSON.stringify(audit)).not.toContain('abcdefghijklmnop');
  });

  it('rejects a key the provider refuses', async () => {
    fakeProviders([
      [
        '/v1/models',
        () =>
          new Response(
            JSON.stringify({
              type: 'error',
              error: { type: 'authentication_error', message: 'invalid x-api-key' },
            }),
            { status: 401 },
          ),
      ],
    ]);
    const r = await a
      .put(`/api/w/${ws}/ai/keys/anthropic`)
      .send({ key: 'sk-ant-api03-zzzzzzzzzzzzzzzzzzzzzzzzzz' });
    expect(r.status).toBe(422);
    expect(r.body.error.message).toMatch(/rejected this key/);
  });

  it('uses the workspace key first (key_source=own) and bills nothing to the platform', async () => {
    const calls = fakeProviders([
      [
        '/v1/models',
        () => new Response(JSON.stringify({ data: [], has_more: false }), { status: 200 }),
      ],
      ['/v1/messages', () => claudeReply('We open at 9am [1].')],
    ]);
    await a
      .put(`/api/w/${ws}/ai/keys/anthropic`)
      .send({ key: 'sk-ant-api03-ownownownownownownownown' });
    await setSecret('ai.anthropic.apiKey', 'sk-ant-api03-platformplatformplatform');
    const r = await ask(a, ws, botId, 'What time do you open on Monday?');
    expect(r.done).toMatchObject({
      keySource: 'own',
      provider: 'anthropic',
      answer: 'We open at 9am [1].',
    });
    const msgCall = calls.find((c) => c.url.includes('/v1/messages'));
    expect(msgCall.headers.authorization ?? msgCall.headers['x-api-key']).toContain('ownown');
    expect(msgCall.body.system).toContain('<kb>');
    const counters = Object.fromEntries(
      (await db('usage_counters').where({ workspace_id: owner.ws.id, period: monthKey() })).map(
        (c) => [c.metric, Number(c.value)],
      ),
    );
    expect(counters.messages).toBe(1);
    expect(counters.global_messages).toBeUndefined();
  });

  it('falls back to the platform key when allowed, and meters it', async () => {
    fakeProviders([['/v1/messages', () => claudeReply('We open at 9am [1].')]]);
    await setSecret('ai.anthropic.apiKey', 'sk-ant-api03-platformplatformplatform');
    const r = await ask(a, ws, botId, 'What time do you open on Monday?');
    expect(r.done.keySource).toBe('global');
    const ev = await db('usage_events')
      .where({ workspace_id: owner.ws.id, kind: 'chat', key_source: 'global' })
      .orderBy('id', 'desc')
      .first();
    expect(Number(ev.cost_micros)).toBe(1000 * 4 + 50 * 20); // $4/$20 per 1M tokens
    expect(
      Number(
        (
          await db('usage_counters')
            .where({ workspace_id: 0, period: dayKey(), metric: 'global_cost_micros' })
            .first()
        ).value,
      ),
    ).toBeGreaterThan(0);
  });

  it('refuses the platform key when the plan disallows it, with add-key CTA', async () => {
    fakeProviders([]);
    await setSecret('ai.anthropic.apiKey', 'sk-ant-api03-platformplatformplatform');
    await setSetting('ai', { plans: { growth: { allowGlobal: false } } });
    const r = await ask(a, ws, botId, 'What time do you open?');
    expect(r.error).toMatchObject({
      code: 'AI_KEY_UNAVAILABLE',
      cta: expect.arrayContaining(['add_key']),
    });
    // A per-workspace override can force it on.
    await db('feature_overrides').insert({
      workspace_id: owner.ws.id,
      feature_key: 'ai_global_key',
      mode: 'force_on',
    });
    fakeProviders([['/v1/messages', () => claudeReply('Open at 9am [1].')]]);
    expect((await ask(a, ws, botId, 'What time do you open?')).done.keySource).toBe('global');
    await db('feature_overrides').where({ workspace_id: owner.ws.id }).delete();
  });

  it('stops at the monthly message quota and at the workspace spend cap', async () => {
    fakeProviders([['/v1/messages', () => claudeReply('Open at 9am [1].')]]);
    await setSecret('ai.anthropic.apiKey', 'sk-ant-api03-platformplatformplatform');
    await bump(owner.ws.id, monthKey(), 'global_messages', 10000); // Growth includes 10,000
    let r = await ask(a, ws, botId, 'What time do you open?');
    expect(r.error.code).toBe('AI_KEY_UNAVAILABLE');
    expect(r.error.message).toMatch(/used all 10,000 AI messages/);
    await db('usage_counters').where({ workspace_id: owner.ws.id }).delete();
    await bump(owner.ws.id, monthKey(), 'global_cost_micros', 100 * 1e6);
    r = await ask(a, ws, botId, 'What time do you open?');
    expect(r.error.message).toMatch(/spend cap/);
  });

  it('pauses platform keys when the daily cap is hit and alerts staff', async () => {
    const staff = await makeUser({ platformRole: 'owner', workspace: false, twoFactor: true });
    await setSetting('ai', { globalKey: { dailyCapUsd: 1 } });
    await bump(0, dayKey(), 'global_cost_micros', 2 * 1e6);
    expect(await checkDailyCap(true)).toBe(true);
    const ai = await getSetting('ai');
    expect(new Date(ai.globalKey.disabledUntil).getTime()).toBeGreaterThan(Date.now());
    expect(
      await db('notifications').where({ user_id: staff.user.id, type: 'ai.daily_cap' }).first(),
    ).toBeTruthy();
    fakeProviders([]);
    await setSecret('ai.anthropic.apiKey', 'sk-ant-api03-platformplatformplatform');
    const r = await ask(a, ws, botId, 'What time do you open?');
    expect(r.error.message).toMatch(/paused for today/);
    // Admin can resume.
    const adm = await loginAs(staff);
    await db('usage_counters').where({ workspace_id: 0 }).delete();
    expect((await adm.post('/api/admin/ai/resume')).body).toMatchObject({
      ok: true,
      stillOverCap: false,
    });
  });

  it('fails over to the fallback provider on an outage', async () => {
    await setSecret('ai.anthropic.apiKey', 'sk-ant-api03-platformplatformplatform');
    await setSecret('ai.openai.apiKey', 'sk-platformopenaiopenaiopenai');
    fakeProviders([
      [
        '/v1/messages',
        () =>
          new Response(
            JSON.stringify({
              type: 'error',
              error: { type: 'overloaded_error', message: 'Overloaded' },
            }),
            { status: 529 },
          ),
      ],
      ['/chat/completions', () => openaiReply('We open at 9am [1].')],
      [
        '/embeddings',
        () =>
          new Response(
            JSON.stringify({
              data: [{ index: 0, embedding: Array(512).fill(0.01) }],
              usage: { prompt_tokens: 5 },
            }),
            { status: 200 },
          ),
      ],
      [
        '/moderations',
        () =>
          new Response(JSON.stringify({ results: [{ flagged: false, categories: {} }] }), {
            status: 200,
          }),
      ],
    ]);
    const r = await ask(a, ws, botId, 'What time do you open on Monday?');
    expect(r.done).toMatchObject({
      provider: 'openai',
      failover: true,
      answer: 'We open at 9am [1].',
    });
    expect(
      await db('usage_events').where({ workspace_id: owner.ws.id, failover: true }).first(),
    ).toBeTruthy();
  });

  it('reports usage and quota to the workspace and the admin', async () => {
    const u = await a.get(`/api/w/${ws}/ai/usage`);
    expect(u.body.series).toHaveLength(30);
    expect(u.body.totals.messages).toBeGreaterThan(0);
    expect(u.body.platformKey.quota.messages.limit).toBe(10000);
    const staff = await makeUser({ platformRole: 'admin', workspace: false, twoFactor: true });
    const adm = await loginAs(staff);
    const au = await adm.get('/api/admin/ai/usage');
    expect(au.body.series).toHaveLength(30);
    expect(au.body.byModel.length).toBeGreaterThan(0);
  });
});
