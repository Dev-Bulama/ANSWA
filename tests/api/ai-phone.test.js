/**
 * D-217: AI phone calling through ElevenLabs over SIP. Adapter shapes, the one-click setup for both
 * paths (the business's own SIP provider, and a Zatai number from the admin's pool), ElevenLabs tool
 * calls, finished calls → records + wallet charges, pausing on an empty wallet, and the admin side.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, getApp, db, drainJobs, freshTotpWindow } from '../helpers/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import {
  addDemoConversation,
  demoElevenLabs,
  elevenLabsClient,
  explainElevenLabsError,
  normaliseConversation,
  setElevenLabsFactory,
  signElevenLabs,
  verifyElevenLabsSignature,
} from '../../src/adapters/voice/elevenlabs.js';
import {
  cleanSipHost,
  setSipChecker,
  validSipHost,
} from '../../src/adapters/voice/sip-providers.js';
import { setSecret } from '../../src/modules/platform/settings.service.js';
import { syncConversations, monthlyFees } from '../../src/modules/receptionist/ai-phone.js';

const j = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });

async function runJobs(rounds = 3) {
  for (let i = 0; i < rounds; i++) {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  }
}

describe('ElevenLabs adapter', () => {
  afterAll(() => setProviderFetch(null));

  it('sends the documented agent, SIP number and outbound call shapes', async () => {
    const calls = [];
    setProviderFetch(async (url, init) => {
      calls.push({
        url: String(url),
        method: init.method,
        body: init.body ? j(init.body) : null,
        key: init.headers['xi-api-key'],
      });
      if (String(url).endsWith('/agents/create')) return reply({ agent_id: 'agent_1' });
      if (String(url).endsWith('/phone-numbers')) return reply({ phone_number_id: 'phnum_1' });
      if (String(url).includes('/outbound-call'))
        return reply({ success: true, conversation_id: 'conv_1' });
      return reply({});
    });
    const c = elevenLabsClient({ apiKey: 'xi_k', apiBase: 'https://api.elevenlabs.io' });
    expect((await c.createAgent({ name: 'A' })).id).toBe('agent_1');
    const n = await c.importSipNumber({
      e164: '+2342012345678',
      label: 'L',
      outbound: { address: 'sip.flynumber.com', transport: 'udp', username: 'u', password: 'p' },
    });
    expect(n.id).toBe('phnum_1');
    await c.assignAgent('phnum_1', 'agent_1');
    const out = await c.outboundCall({
      agentId: 'agent_1',
      phoneId: 'phnum_1',
      to: '+2348031111111',
      firstMessage: 'Hi',
    });
    expect(out.conversationId).toBe('conv_1');
    expect(calls.every((x) => x.key === 'xi_k')).toBe(true);
    const imp = calls[1];
    expect(imp.url).toBe('https://api.elevenlabs.io/v1/convai/phone-numbers');
    expect(imp.body).toMatchObject({
      provider: 'sip_trunk',
      phone_number: '+2342012345678',
      outbound_trunk_config: {
        address: 'sip.flynumber.com',
        transport: 'udp',
        credentials: { username: 'u', password: 'p' },
      },
    });
    expect(calls[2]).toMatchObject({ method: 'PATCH', body: { agent_id: 'agent_1' } });
    expect(calls[3].url).toContain('/v1/convai/sip-trunk/outbound-call');
    expect(calls[3].body).toMatchObject({
      agent_id: 'agent_1',
      agent_phone_number_id: 'phnum_1',
      to_number: '+2348031111111',
      conversation_initiation_client_data: {
        conversation_config_override: { agent: { first_message: 'Hi' } },
      },
    });
  });

  it('explains errors, normalises conversations and checks webhook signatures', async () => {
    setProviderFetch(async () => reply({ detail: { message: 'Insufficient credits' } }, 400));
    const c = elevenLabsClient({ apiKey: 'k' });
    await expect(c.check()).rejects.toThrow(/run out of credits/);
    expect(explainElevenLabsError({ status: 401 })).toMatch(/rejected the API key/);
    const conv = normaliseConversation({
      conversation_id: 'c9',
      status: 'done',
      transcript: [
        { role: 'agent', message: 'Hello', time_in_call_secs: 0 },
        { role: 'user', message: 'Hi there', time_in_call_secs: 2 },
        { role: 'user', message: null },
      ],
      metadata: {
        start_time_unix_secs: 1700000000,
        call_duration_secs: 75,
        phone_call: {
          direction: 'inbound',
          external_number: '+2348030000001',
          agent_number: '+2342000000001',
        },
      },
      analysis: { transcript_summary: 'Asked about prices.', call_successful: 'success' },
    });
    expect(conv).toMatchObject({
      id: 'c9',
      direction: 'inbound',
      durationS: 75,
      summary: 'Asked about prices.',
    });
    expect(conv.transcript).toEqual([
      { role: 'ai', text: 'Hello', at: 0 },
      { role: 'caller', text: 'Hi there', at: 2 },
    ]);
    const raw = '{"type":"post_call_transcription"}';
    const sig = signElevenLabs(raw, 'whsec');
    expect(verifyElevenLabsSignature(raw, sig, 'whsec')).toBe(true);
    expect(verifyElevenLabsSignature(`${raw} `, sig, 'whsec')).toBe(false);
    expect(verifyElevenLabsSignature(raw, sig, 'other')).toBe(false);
    const old = signElevenLabs(raw, 'whsec', Math.floor(Date.now() / 1000) - 3600);
    expect(verifyElevenLabsSignature(raw, old, 'whsec')).toBe(false);
  });

  it('cleans and validates SIP hosts', () => {
    expect(cleanSipHost(' sip:+234@Sip.FlyNumber.com;transport=udp ')).toBe('sip.flynumber.com');
    expect(validSipHost('sip.flynumber.com')).toBe(true);
    expect(validSipHost('sip.example.com:5080')).toBe(true);
    expect(validSipHost('not a host')).toBe(false);
  });
});

describe('Activate phone calling with AI', () => {
  let owner;
  let a;
  let pub;
  let admin;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
  const sipChecks = [];

  beforeAll(async () => {
    setSipChecker(async (o) => {
      sipChecks.push(o);
      return /unreachable/.test(o.host)
        ? { ok: false, detail: `${o.host} didn’t answer.` }
        : { ok: true, detail: 'found' };
    });
    owner = await makeUser({ name: 'Phone Clinic', plan: 'growth' });
    await db('workspaces')
      .where({ id: owner.ws.id })
      .update({ country: 'NG', timezone: 'Africa/Lagos', currency: 'NGN' });
    a = await loginAs(owner);
    await a.patch(W('/receptionist/compliance')).send({ quietHours: { enabled: false } });
    pub = request(await getApp());
    await freshTotpWindow(3);
    admin = await loginAs(
      await makeUser({ platformRole: 'owner', workspace: false, twoFactor: true }),
    );
  });
  afterAll(async () => {
    setSipChecker(null);
    setElevenLabsFactory(null);
    await setSecret('voice.elevenlabs.apiKey', '');
    await setSecret('voice.elevenlabs.webhookSecret', '');
  });

  it('lists what is missing, then asks only for the details still needed', async () => {
    const st = (await a.get(W('/receptionist/ai-phone'))).body;
    expect(st.available).toBe(true);
    expect(st.demo).toBe(true);
    expect(st.missing).toContain('knowledge');
    expect(st.own.providers.map((p) => p.key)).toEqual([
      'sixx',
      'flynumber',
      'cloudyvoice',
      'custom',
    ]);

    const r = await a
      .post(W('/receptionist/ai-phone/plan'))
      .send({ mode: 'own', providerKey: 'flynumber' });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('MISSING_INFO');
    expect(r.body.error.details.needs).toEqual(expect.arrayContaining(['e164', 'knowledge']));

    await a.post(W('/bots')).send({ name: 'Front desk' });
    await a.patch(W('/receptionist/settings')).send({ transfer: { number: '+2348031234567' } });
    const bad = await a.post(W('/receptionist/ai-phone/plan')).send({
      mode: 'own',
      providerKey: 'custom',
      e164: '08031230000',
      sip: { host: 'sip.unreachable.example' },
    });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('SIP_UNREACHABLE');
  });

  it('own provider: plan → approve → agent, ElevenLabs number, line, test call', async () => {
    const plan = await a.post(W('/receptionist/ai-phone/plan')).send({
      mode: 'own',
      providerKey: 'flynumber',
      e164: '02012345670',
      sip: { username: 'fly-user', password: 'fly-pass' },
      testNumber: '08035550000',
    });
    expect(plan.status).toBe(201);
    const act = plan.body.activation;
    expect(act.status).toBe('awaiting_approval');
    expect(act.quote).toMatchObject({ numberMonthly: 0, inbound: 0, outbound: 0, charged: false });
    expect(act.quote.notes.join(' ')).toMatch(/forward calls on this number/);
    expect(sipChecks.at(-1).host).toBe('sip.flynumber.com'); // provider default host

    // Nothing is set up before approval.
    expect(await db('phone_numbers').where({ e164: '+2342012345670' }).first()).toBeUndefined();
    const ok = await a.post(W(`/receptionist/ai-phone/${act.id}/approve`));
    expect(ok.status).toBe(200);
    expect((await a.post(W(`/receptionist/ai-phone/${act.id}/approve`))).status).toBe(409);
    await runJobs();

    const done = (await a.get(W(`/receptionist/ai-phone/${act.id}`))).body.activation;
    expect(done.status).toBe('active');
    expect(done.steps.map((s) => s.state)).toEqual(['done', 'done', 'done', 'done', 'done']);
    expect(done.steps.find((s) => s.key === 'line').note).toMatch(
      /forward calls on \+2342012345670 to sip:\+2342012345670@sip\.rtc\.elevenlabs\.io/,
    );
    const line = await db('phone_numbers').where({ e164: '+2342012345670' }).first();
    expect(line).toMatchObject({
      ai_engine: 'elevenlabs',
      provider: 'sip',
      own_account: 1,
      sip_provider: 'own',
    });
    // The secret isn't kept on the plan once the line exists.
    expect(
      (await db('voice_activations').where({ public_id: act.id }).first()).secrets_enc,
    ).toBeNull();

    // The agent got our tools (with the per-business token) and the transfer number.
    const agent = await db('voice_agents').where({ workspace_id: owner.ws.id }).first();
    const cfg = demoElevenLabs().agentConfig(agent.agent_id);
    const tools = cfg.conversation_config.agent.prompt.tools;
    expect(tools.map((t) => t.name)).toEqual([
      'lookup_answer',
      'check_availability',
      'book_appointment',
      'take_message',
      'capture_lead',
    ]);
    expect(tools[0].api_schema.url).toContain(`/voice/el/${agent.tool_token}/tool/lookup_answer`);
    expect(tools[0].api_schema.request_headers['X-Conversation-Id']).toBe(
      '{{system__conversation_id}}',
    );
    expect(
      cfg.conversation_config.agent.prompt.built_in_tools.transfer_to_number.transfers[0]
        .transfer_destination.phone_number,
    ).toBe('+2348031234567');
    expect(demoElevenLabs().numberOf(line.el_phone_id).agentId).toBe(agent.agent_id);

    // The test call to the owner's phone was placed and recorded.
    const test = await db('calls')
      .where({ workspace_id: owner.ws.id, direction: 'outbound' })
      .first();
    expect(test).toMatchObject({
      engine: 'elevenlabs',
      to_number: '+2348035550000',
      status: 'completed',
    });
    expect(j(test.transcript)[0].text).toMatch(/test call/);

    const st = (await a.get(W('/receptionist/ai-phone'))).body;
    expect(st.lines).toHaveLength(1);
    expect(st.lines[0]).toMatchObject({ e164: '+2342012345670', ownProvider: true, paused: false });
  });

  it('ElevenLabs tool calls and post-call webhooks become one call record', async () => {
    const agent = await db('voice_agents').where({ workspace_id: owner.ws.id }).first();
    const t = await pub
      .post(`/voice/el/${agent.tool_token}/tool/capture_lead`)
      .set('X-Conversation-Id', 'conv_tool_1')
      .set('X-Caller-Id', '+2348037770000')
      .set('X-Called-Number', '+2342012345670')
      .send({ name: 'Ada', reason: 'Wants a quote' });
    expect(t.status).toBe(200);
    expect(t.body).toHaveProperty('result');
    const call = await db('calls').where({ provider_sid: 'el:conv_tool_1' }).first();
    expect(call).toMatchObject({
      workspace_id: owner.ws.id,
      engine: 'elevenlabs',
      direction: 'inbound',
    });
    expect(j(call.captured).name).toBe('Ada');
    expect(
      (await pub.post(`/voice/el/${agent.tool_token}/tool/transfer_call`).send({})).status,
    ).toBe(404);
    expect(
      (await pub.post('/voice/el/nottherighttoken123/tool/lookup_answer').send({})).status,
    ).toBe(404);

    await setSecret('voice.elevenlabs.webhookSecret', 'whsec_test');
    const body = JSON.stringify({
      type: 'post_call_transcription',
      data: {
        agent_id: agent.agent_id,
        conversation_id: 'conv_tool_1',
        status: 'done',
        transcript: [
          { role: 'agent', message: 'Thanks for calling!', time_in_call_secs: 0 },
          { role: 'user', message: 'I want a quote please', time_in_call_secs: 3 },
        ],
        metadata: {
          start_time_unix_secs: Math.floor(Date.now() / 1000) - 120,
          call_duration_secs: 95,
          phone_call: {
            direction: 'inbound',
            external_number: '+2348037770000',
            agent_number: '+2342012345670',
          },
        },
        analysis: { transcript_summary: 'Ada wants a quote.' },
      },
    });
    const bad = await pub
      .post('/voice/el/events')
      .set('content-type', 'application/json')
      .set('ElevenLabs-Signature', signElevenLabs(body, 'wrong'))
      .send(body);
    expect(bad.status).toBe(401);
    const good = await pub
      .post('/voice/el/events')
      .set('content-type', 'application/json')
      .set('ElevenLabs-Signature', signElevenLabs(body, 'whsec_test'))
      .send(body);
    expect(good.status).toBe(200);
    const after = await db('calls').where({ provider_sid: 'el:conv_tool_1' }).first();
    expect(after).toMatchObject({ status: 'completed', duration_s: 95 });
    expect(j(after.transcript)).toHaveLength(2);
    expect(
      await db('calls').where({ provider_sid: 'el:conv_tool_1' }).count({ n: '*' }).first(),
    ).toEqual({ n: 1 });
  });

  it('call-backs on ElevenLabs lines go through the AI; "connect" is refused', async () => {
    const origin = await db('calls').where({ provider_sid: 'el:conv_tool_1' }).first();
    const r = await a
      .post(W(`/receptionist/calls/${origin.public_id}/call-back`))
      .send({ mode: 'connect', agentPhone: '+2348031234567' });
    expect(r.status).toBe(409);
    const ai = await a
      .post(W(`/receptionist/calls/${origin.public_id}/call-back`))
      .send({ mode: 'ai' });
    expect(ai.status).toBe(201);
    expect(ai.body.call.direction).toBe('outbound');
  });

  it('Zatai numbers: admin pool + prices, wallet first, charges per minute, pause when empty', async () => {
    // A real platform key (the client is still the demo one): prices apply, Demo Mode doesn't.
    await setSecret('voice.elevenlabs.apiKey', 'xi_platform');
    setElevenLabsFactory(() => demoElevenLabs());
    const ov = (await admin.get('/api/admin/voice/ai-phone')).body;
    const fly = ov.providers.find((p) => p.key === 'flynumber');
    expect(fly.automation).toBe('manual');
    expect(fly.sellable).toBe(false);
    const saved = await admin.patch(`/api/admin/voice/ai-phone/providers/${fly.id}`).send({
      enabled: true,
      sip: { host: 'sip:sip.flynumber.com', transport: 'udp', username: 'zatai' },
      password: 'trunk-secret',
      rates: { numberMonthlyUsd: 19.95, inboundUsd: 0, outboundUsd: 0.05 },
    });
    expect(saved.body.provider).toMatchObject({
      sellable: true,
      hasPassword: true,
      sip: { host: 'sip.flynumber.com' },
    });
    const added = await admin
      .post(`/api/admin/voice/ai-phone/providers/${fly.id}/numbers`)
      .send({ numbers: ['02019990001', '02019990001', 'nonsense'], country: 'NG' });
    expect(added.body.added).toEqual(['+2342019990001']);
    expect(added.body.skipped).toHaveLength(2);

    const st = (await a.get(W('/receptionist/ai-phone'))).body;
    expect(st.demo).toBe(false);
    expect(st.platform.free).toBe(1);
    const offer = st.platform.providers[0];
    // ₦1,600 per USD + 40%: $19.95 → ₦44,688 a month; inbound $0.10 AI → ₦224 a minute.
    expect(offer.prices).toMatchObject({ currency: 'NGN', numberMonthly: 4468800, inbound: 22400 });

    const plan = (await a.post(W('/receptionist/ai-phone/plan')).send({ mode: 'platform' })).body
      .activation;
    expect(plan.quote).toMatchObject({
      numberMonthly: 4468800,
      inbound: 22400,
      outbound: 33600,
      charged: true,
    });
    const short = await a.post(W(`/receptionist/ai-phone/${plan.id}/approve`));
    expect(short.status).toBe(402);
    expect(short.body.error.code).toBe('WALLET_LOW');
    expect(await db('voice_pool_numbers').where({ e164: '+2342019990001' }).first()).toMatchObject({
      status: 'available',
    });

    // Top-up choices go through a normal invoice; here the admin credits the wallet.
    const tu = await a.post(W('/receptionist/wallet/top-up')).send({ amount: 123 });
    expect(tu.status).toBe(422);
    await admin
      .post(`/api/admin/voice/ai-phone/wallets/${owner.ws.public_id}`)
      .send({ amount: 4468800 + 200000 + 22400 * 2, note: 'Test credit' });
    expect((await a.post(W(`/receptionist/ai-phone/${plan.id}/approve`))).status).toBe(200);
    await runJobs();
    const done = (await a.get(W(`/receptionist/ai-phone/${plan.id}`))).body.activation;
    expect(done.status).toBe('active');
    const line = await db('phone_numbers').where({ e164: '+2342019990001' }).first();
    expect(line).toMatchObject({ own_account: 0, sip_provider: 'flynumber', paused: 0 });
    expect(await db('voice_pool_numbers').where({ e164: '+2342019990001' }).first()).toMatchObject({
      status: 'assigned',
      workspace_id: owner.ws.id,
    });
    let wallet = (await a.get(W('/receptionist/wallet'))).body.wallet;
    expect(wallet.balance).toBe(200000 + 22400 * 2); // first month taken

    // A 125-second inbound call → 3 minutes at ₦224 → ₦672.
    const agent = await db('voice_agents').where({ workspace_id: owner.ws.id }).first();
    addDemoConversation({
      id: 'conv_paid_1',
      agentId: agent.agent_id,
      direction: 'inbound',
      external: '+2348039990000',
      agentNumber: '+2342019990001',
      startUnix: Math.floor(Date.now() / 1000) - 300,
      durationS: 125,
      transcript: [
        { role: 'ai', text: 'Hello', at: 0 },
        { role: 'caller', text: 'Do you open on Sunday?', at: 3 },
      ],
      summary: 'Asked about Sunday hours.',
    });
    await syncConversations();
    await syncConversations(); // idempotent
    const paid = await db('calls').where({ provider_sid: 'el:conv_paid_1' }).first();
    expect(paid).toMatchObject({
      phone_number_id: line.id,
      duration_s: 125,
      summary: 'Asked about Sunday hours.',
    });
    wallet = (await a.get(W('/receptionist/wallet'))).body;
    expect(wallet.wallet.balance).toBe(200000 + 22400 * 2 - 67200);
    expect(wallet.history.filter((h) => h.reason === 'call')).toHaveLength(1);

    // A long call empties the wallet: the AI stops answering on that line (never on credit).
    addDemoConversation({
      id: 'conv_paid_2',
      agentId: agent.agent_id,
      direction: 'inbound',
      external: '+2348039990001',
      agentNumber: '+2342019990001',
      startUnix: Math.floor(Date.now() / 1000) - 200,
      durationS: 60 * 60,
      transcript: [{ role: 'caller', text: 'Hello?', at: 0 }],
    });
    await syncConversations();
    expect((await a.get(W('/receptionist/wallet'))).body.wallet.balance).toBe(0);
    const paused = await db('phone_numbers').where({ id: line.id }).first();
    expect(paused.paused).toBe(1);
    expect(demoElevenLabs().numberOf(line.el_phone_id).agentId).toBeNull();
    const call = await a
      .post(W('/receptionist/ai-phone/call'))
      .send({ to: '08030001111', numberId: line.public_id });
    expect(call.status).toBe(402);

    // Credit again → the line is switched back on.
    await admin
      .post(`/api/admin/voice/ai-phone/wallets/${owner.ws.public_id}`)
      .send({ amount: 500000, note: 'Top-up' });
    expect((await db('phone_numbers').where({ id: line.id }).first()).paused).toBe(0);
    expect(demoElevenLabs().numberOf(line.el_phone_id).agentId).toBe(agent.agent_id);

    // Monthly fee: due, can't be paid → paused again, nothing taken.
    await db('phone_numbers')
      .where({ id: line.id })
      .update({ paid_until: new Date(Date.now() - 1000) });
    await monthlyFees();
    expect((await db('phone_numbers').where({ id: line.id }).first()).paused).toBe(1);
    expect((await a.get(W('/receptionist/wallet'))).body.wallet.balance).toBe(500000);

    // Releasing the line puts the number back in the pool.
    await db('phone_numbers').where({ id: line.id }).update({ paid_until: null, paused: false });
    const rel = await a.delete(W(`/receptionist/numbers/${line.public_id}`));
    expect(rel.status).toBeLessThan(300);
    expect(await db('voice_pool_numbers').where({ e164: '+2342019990001' }).first()).toMatchObject({
      status: 'available',
      workspace_id: null,
    });
    expect(demoElevenLabs().numberOf(line.el_phone_id)).toBeUndefined();

    const ov2 = (await admin.get('/api/admin/voice/ai-phone')).body;
    expect(ov2.usage.find((u) => u.id === owner.ws.public_id).minutes).toBeGreaterThan(0);
    expect(ov2.logs.some((l) => l.action === 'line.activate')).toBe(true);
    expect(ov2.pool.find((n) => n.e164 === '+2342019990001').forwardTo).toBe(
      'sip:+2342019990001@sip.rtc.elevenlabs.io',
    );
  });

  it('plain members can’t approve and other businesses can’t see the setup', async () => {
    const other = await makeUser({ name: 'Other Biz' });
    const oa = await loginAs(other);
    const act = await db('voice_activations').where({ workspace_id: owner.ws.id }).first();
    const r = await oa.get(`/api/w/${other.ws.public_id}/receptionist/ai-phone/${act.public_id}`);
    expect(r.status).toBe(404);
    expect((await a.get('/api/admin/voice/ai-phone')).status).toBe(403);
  });
});
