import crypto from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, resetState, drainJobs, getApp, db } from '../helpers/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { twilioSignature } from '../../src/adapters/channels/twilio.js';
import { mockOutbox } from '../../src/adapters/channels/mock.js';
import { setSecret } from '../../src/modules/platform/settings.service.js';

/** Run queued jobs, including ones scheduled a few seconds ahead (demo reviews, receipts). */
async function runJobs(rounds = 3) {
  for (let i = 0; i < rounds; i++) {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  }
}

function fakeProviders(handlers) {
  const calls = [];
  setProviderFetch(async (url, init = {}) => {
    const u = String(url);
    let body = init.body ?? null;
    try {
      body = body ? JSON.parse(body) : null;
    } catch {
      body = Object.fromEntries(new URLSearchParams(body));
    }
    calls.push({
      url: u,
      method: init.method ?? 'GET',
      body,
      headers: Object.fromEntries(new Headers(init.headers ?? {})),
    });
    for (const [match, fn] of handlers) if (u.includes(match)) return fn(u, body);
    return new Response(JSON.stringify({ error: { message: 'unexpected call' } }), { status: 500 });
  });
  return calls;
}
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const ok = (json) =>
  new Response(JSON.stringify(json), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

describe('messaging channels', () => {
  let owner;
  let a;
  let ws;
  let botId;
  let pub;
  const W = (p) => `/api/w/${ws}${p}`;

  async function lastConversation(channelPublicId) {
    const ch = await db('channels').where({ public_id: channelPublicId }).first();
    return db('conversations').where({ channel_id: ch.id }).orderBy('id', 'desc').first();
  }
  const messagesOf = (conv) => db('messages').where({ conversation_id: conv.id }).orderBy('id');

  beforeAll(async () => {
    owner = await makeUser({ name: 'Ngozi Owner', plan: 'pro' });
    a = await loginAs(owner);
    ws = owner.ws.public_id;
    botId = (await a.post(W('/bots')).send({ name: 'Shop Bot' })).body.bot.id;
    await a.post(W(`/bots/${botId}/sources`)).send({
      type: 'text',
      title: 'FAQ',
      text: 'Delivery to Yaba costs ₦1,500. We are open 9am to 9pm daily.',
    });
    await drainJobs();
    pub = request(await getApp());
  });
  beforeEach(resetState);
  afterEach(() => setProviderFetch(null));

  it('connects a demo WhatsApp number and answers a simulated customer with AI', async () => {
    const res = await a
      .post(W('/channels/connect'))
      .send({ provider: 'demo', type: 'whatsapp', botId });
    expect(res.status).toBe(201);
    expect(res.body.channel).toMatchObject({
      type: 'whatsapp',
      provider: 'demo',
      isDemo: true,
      status: 'active',
    });
    expect(res.body.channel.address).toMatch(/^\+1555/);
    const id = res.body.channel.id;

    const before = mockOutbox.length;
    expect(
      (
        await a
          .post(W(`/channels/${id}/simulate`))
          .send({ from: '08030000001', name: 'Chioma', text: 'How much is delivery to Yaba?' })
      ).status,
    ).toBe(202);
    await runJobs();

    const conv = await lastConversation(id);
    const contact = await db('contacts').where({ id: conv.contact_id }).first();
    expect(contact).toMatchObject({
      name: 'Chioma',
      phone_e164: '+2348030000001',
      source: 'whatsapp',
    });
    expect(new Date(conv.window_expires_at).getTime()).toBeGreaterThan(Date.now() + 23 * 3600_000);
    const msgs = await messagesOf(conv);
    expect(msgs[0]).toMatchObject({ direction: 'in', body: 'How much is delivery to Yaba?' });
    const reply = msgs.find((m) => m.direction === 'out' && m.sender === 'bot');
    expect(reply.body).toMatch(/1,500/);
    expect(reply.status).toBe('read'); // demo receipts: sent → delivered → read
    const sent = mockOutbox.slice(before).find((m) => m.externalId === reply.external_id);
    expect(sent).toMatchObject({ kind: 'whatsapp', to: '+2348030000001' });
    expect(sent.text).not.toMatch(/\[\d\]/);

    // Channel detail: stats and webhook info.
    const detailCh = await a.get(W(`/channels/${id}`));
    expect(detailCh.status).toBe(200);
    expect(detailCh.body.channel).toMatchObject({
      id,
      isDemo: true,
      conversations30d: 1,
      failed7d: 0,
    });
    expect(detailCh.body.channel.bot).toMatchObject({ id: botId });

    // The inbox shows the channel state.
    const detail = await a.get(W(`/inbox/conversations/${conv.public_id}`));
    expect(detail.body.channel).toMatchObject({
      type: 'whatsapp',
      isDemo: true,
      optedOut: false,
      address: '+2348030000001',
    });
    expect(detail.body.channel.windowExpiresAt).toBeTruthy();
    expect(detail.body.messages.find((m) => m.from === 'bot').status).toBe('read');

    // Same customer again → same conversation and contact.
    await a.post(W(`/channels/${id}/simulate`)).send({ from: '+2348030000001', text: 'Thanks' });
    await runJobs();
    expect((await lastConversation(id)).id).toBe(conv.id);
    expect(
      await db('contacts')
        .where({ workspace_id: owner.ws.id, phone_e164: '+2348030000001' })
        .count({ n: '*' })
        .first(),
    ).toEqual({ n: 1 });
  });

  it('answers a WhatsApp voice note with a voice note, then the words (D-220)', async () => {
    const id = (
      await a.post(W('/channels/connect')).send({ provider: 'demo', type: 'whatsapp', botId })
    ).body.channel.id;
    const before = mockOutbox.length;
    expect(
      (
        await a
          .post(W(`/channels/${id}/simulate`))
          .send({ from: '08030000444', name: 'Ada', voice: true })
      ).status,
    ).toBe(202);
    await runJobs();
    const conv = await lastConversation(id);
    const msgs = await messagesOf(conv);
    expect(msgs[0]).toMatchObject({ direction: 'in', type: 'audio' });
    const reply = msgs.find((m) => m.direction === 'out' && m.sender === 'bot');
    expect(
      typeof reply.payload === 'string' ? JSON.parse(reply.payload) : reply.payload,
    ).toMatchObject({ voiceReply: true });
    const out = mockOutbox.slice(before).filter((m) => m.to === '+2348030000444');
    // The voice note first (no caption), then the written answer.
    expect(out[0].media.mime).toMatch(/^audio\//);
    expect(out[0].text).toBe('');
    expect(out[1].media).toBeNull();
    expect(out[1].text.length).toBeGreaterThan(0);

    // A typed message gets words only.
    const n = mockOutbox.length;
    await a.post(W(`/channels/${id}/simulate`)).send({ from: '08030000444', text: 'Thanks' });
    await runJobs();
    const typed = mockOutbox.slice(n).filter((m) => m.to === '+2348030000444');
    expect(typed.length).toBeGreaterThan(0);
    expect(typed.every((m) => !m.media)).toBe(true);
  });

  it('offers quick replies as readable buttons; a tap or its number asks the full question', async () => {
    const qrBot = (await a.post(W('/bots')).send({ name: 'Hours Bot' })).body.bot.id;
    await a.post(W(`/bots/${qrBot}/sources`)).send({
      type: 'text',
      title: 'FAQ',
      text: 'Our opening hours are 9am to 9pm daily. We are located at 12 Herbert Macaulay Way, Yaba.',
    });
    await drainJobs();
    await a.patch(W(`/bots/${qrBot}/widget`)).send({
      quickReplies: ['What are your opening hours?', 'Where are you located?'],
    });
    const id = (
      await a
        .post(W('/channels/connect'))
        .send({ provider: 'demo', type: 'whatsapp', botId: qrBot })
    ).body.channel.id;
    const say = async (text, extra = {}) => {
      await a.post(W(`/channels/${id}/simulate`)).send({ from: '08030000777', text, ...extra });
      await runJobs();
      const conv = await lastConversation(id);
      return (await messagesOf(conv)).filter((m) => m.sender === 'bot').at(-1);
    };

    // First reply: buttons fit WhatsApp's 20 characters, full questions listed and numbered.
    const first = await say('Hello');
    const { buttons } = json(first.payload);
    expect(buttons.map((b) => b.title)).toEqual(['1. What are your…', '2. Where are you…']);
    expect(buttons.every((b) => b.title.length <= 20)).toBe(true);
    expect(first.body).toMatch(/\n1\. What are your opening hours\?\n2\. Where are you located\?$/);

    // Replying "1" asks the full first question, so the answer comes from the knowledge base.
    expect((await say('1')).body).toMatch(/9am to 9pm/);
  });

  it('handles STOP / START / HELP and blocks replies to opted-out customers', async () => {
    const id = (await a.post(W('/channels/connect')).send({ provider: 'demo', type: 'sms', botId }))
      .body.channel.id;
    await a.post(W(`/channels/${id}/simulate`)).send({ from: '+2348031111111', text: 'hello' });
    await runJobs();
    const conv = await lastConversation(id);
    await a.post(W(`/channels/${id}/simulate`)).send({ from: '+2348031111111', text: 'Stop' });
    await runJobs();
    let msgs = await messagesOf(conv);
    const confirm = msgs.at(-1);
    expect(confirm).toMatchObject({ sender: 'system', direction: 'out' });
    expect(confirm.body).toMatch(/unsubscribed/);
    expect(confirm.status).not.toBe('failed'); // the confirmation itself still goes out
    const link = await db('contact_channels')
      .where({ contact_id: conv.contact_id, type: 'sms' })
      .first();
    expect(link.opted_out_at).toBeTruthy();
    expect(
      await db('consents').where({ contact_id: conv.contact_id, status: 'revoked' }).first(),
    ).toBeTruthy();

    const blocked = await a
      .post(W(`/inbox/conversations/${conv.public_id}/messages`))
      .send({ body: 'Are you sure?' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('OPTED_OUT');
    // Notes are still fine.
    expect(
      (
        await a
          .post(W(`/inbox/conversations/${conv.public_id}/messages`))
          .send({ body: 'Customer opted out', note: true })
      ).status,
    ).toBe(201);

    // An opted-out customer gets no AI reply.
    const n = (await messagesOf(conv)).length;
    await a
      .post(W(`/channels/${id}/simulate`))
      .send({ from: '+2348031111111', text: 'what time do you open' });
    await runJobs();
    expect((await messagesOf(conv)).length).toBe(n + 1);

    await a.post(W(`/channels/${id}/simulate`)).send({ from: '+2348031111111', text: 'START' });
    await runJobs();
    expect((await db('contact_channels').where({ id: link.id }).first()).opted_out_at).toBeNull();
    await a.post(W(`/channels/${id}/simulate`)).send({ from: '+2348031111111', text: 'help' });
    await runJobs();
    msgs = await messagesOf(conv);
    expect(msgs.at(-1).body).toMatch(/Reply STOP/);
    expect(
      (
        await a
          .post(W(`/inbox/conversations/${conv.public_id}/messages`))
          .send({ body: 'Welcome back!' })
      ).status,
    ).toBe(201);
  });

  it('enforces the WhatsApp 24-hour window and sends approved templates outside it', async () => {
    const id = (await a.post(W('/channels/connect')).send({ provider: 'demo', type: 'whatsapp' }))
      .body.channel.id; // no bot
    await a
      .post(W(`/channels/${id}/simulate`))
      .send({ from: '+2348032222222', text: 'Is my order ready?' });
    await runJobs();
    const conv = await lastConversation(id);
    expect((await messagesOf(conv)).filter((m) => m.direction === 'out')).toHaveLength(0); // no bot attached
    expect(
      (
        await a
          .post(W(`/inbox/conversations/${conv.public_id}/messages`))
          .send({ body: 'Yes, today!' })
      ).status,
    ).toBe(201);

    await db('conversations')
      .where({ id: conv.id })
      .update({ window_expires_at: new Date(Date.now() - 60_000) });
    const closed = await a
      .post(W(`/inbox/conversations/${conv.public_id}/messages`))
      .send({ body: 'Following up' });
    expect(closed.status).toBe(409);
    expect(closed.body.error).toMatchObject({ code: 'WINDOW_CLOSED', cta: ['template'] });

    // Create + submit a template; the demo review approves it.
    const bad = await a
      .post(W(`/channels/${id}/templates`))
      .send({ name: 'Order Ready', category: 'UTILITY', body: 'Hi' });
    expect(bad.status).toBe(422);
    const created = await a.post(W(`/channels/${id}/templates`)).send({
      name: 'order_ready',
      category: 'UTILITY',
      body: 'Hi {{1}}, your order {{2}} is ready for pickup.',
      footer: 'Reply STOP to opt out',
      examples: ['Ada', '#1042'],
      buttons: [{ type: 'QUICK_REPLY', text: 'On my way' }],
      submit: true,
    });
    expect(created.status).toBe(201);
    expect(created.body.template).toMatchObject({ status: 'pending', variables: 2 });
    const promo = await a.post(W(`/channels/${id}/templates`)).send({
      name: 'flash_sale',
      category: 'UTILITY',
      body: 'Hi {{1}}, 20% off everything today!',
      examples: ['Ada'],
      submit: true,
    });
    expect(promo.status).toBe(201);
    const dup = await a
      .post(W(`/channels/${id}/templates`))
      .send({ name: 'order_ready', category: 'UTILITY', body: 'Hello there friend', examples: [] });
    expect(dup.body.error.code).toBe('TEMPLATE_EXISTS');
    await runJobs();
    const list = (await a.get(W(`/channels/${id}/templates`))).body.templates;
    expect(list.find((t) => t.name === 'order_ready').status).toBe('approved');
    expect(list.find((t) => t.name === 'flash_sale')).toMatchObject({
      status: 'rejected',
      rejectionReason: expect.stringMatching(/Marketing/),
    });
    expect(
      (
        await a.patch(W(`/templates/${created.body.template.id}`)).send({
          name: 'order_ready',
          category: 'UTILITY',
          body: 'Changed {{1}} text',
          examples: ['x'],
        })
      ).body.error.code,
    ).toBe('TEMPLATE_LOCKED');

    const picker = await a.get(W(`/inbox/conversations/${conv.public_id}/templates`));
    expect(picker.body.templates.map((t) => t.name)).toEqual(['order_ready']);
    const missing = await a
      .post(W(`/inbox/conversations/${conv.public_id}/template`))
      .send({ templateId: created.body.template.id, variables: ['Ada'] });
    expect(missing.status).toBe(422);
    const sent = await a
      .post(W(`/inbox/conversations/${conv.public_id}/template`))
      .send({ templateId: created.body.template.id, variables: ['Ada', '#1042'] });
    expect(sent.status).toBe(201);
    expect(sent.body.message.text).toContain('Hi Ada, your order #1042 is ready');
    await runJobs(1);
    const out = mockOutbox.at(-1);
    expect(out.template).toMatchObject({
      name: 'order_ready',
      language: 'en',
      components: [
        {
          type: 'body',
          parameters: [
            { type: 'text', text: 'Ada' },
            { type: 'text', text: '#1042' },
          ],
        },
      ],
    });
    const rejected = list.find((t) => t.name === 'flash_sale');
    expect(
      (
        await a
          .post(W(`/inbox/conversations/${conv.public_id}/template`))
          .send({ templateId: rejected.id, variables: ['x'] })
      ).body.error.code,
    ).toBe('TEMPLATE_NOT_APPROVED');
  });

  it('connects Twilio SMS, verifies its webhook signature and records delivery receipts', async () => {
    const sid = `AC${'1'.repeat(32)}`;
    const calls = fakeProviders([
      [`/Accounts/${sid}.json`, () => ok({ friendly_name: 'Shop' })],
      [`/Accounts/${sid}/Messages.json`, () => ok({ sid: 'SMout1', status: 'queued' })],
    ]);
    const res = await a.post(W('/channels/connect')).send({
      provider: 'twilio',
      type: 'sms',
      credentials: { accountSid: sid, authToken: 'tw-token', from: '+15550001111' },
      botId,
    });
    expect(res.status).toBe(201);
    const ch = res.body.channel;
    expect(ch.webhook.url).toBe(`http://localhost:3000/webhooks/twilio/${ch.id}`);
    const row = await db('channels').where({ public_id: ch.id }).first();
    expect(String(row.credentials_enc)).not.toContain('tw-token');

    const params = {
      MessageSid: 'SMin1',
      From: '+15557778888',
      To: '+15550001111',
      Body: 'When do you open?',
      NumMedia: '0',
    };
    const path = `/webhooks/twilio/${ch.id}`;
    const forged = await pub.post(path).type('form').set('x-twilio-signature', 'nope').send(params);
    expect(forged.status).toBe(401);
    const sig = twilioSignature('tw-token', `http://localhost:3000${path}`, params);
    const good = await pub.post(path).type('form').set('x-twilio-signature', sig).send(params);
    expect(good.status).toBe(200);
    expect(good.text).toContain('<Response>');
    // Duplicate delivery of the same webhook is ignored.
    await pub.post(path).type('form').set('x-twilio-signature', sig).send(params);
    await runJobs(1);
    const conv = await lastConversation(ch.id);
    const msgs = await messagesOf(conv);
    expect(msgs.filter((m) => m.direction === 'in')).toHaveLength(1);
    const reply = msgs.find((m) => m.direction === 'out');
    expect(reply).toMatchObject({ status: 'sent', external_id: 'SMout1' });
    const send = calls.find((c) => c.url.endsWith('/Messages.json'));
    expect(send.body).toMatchObject({
      To: '+15557778888',
      From: '+15550001111',
      StatusCallback: `http://localhost:3000${path}`,
    });
    expect(send.headers.authorization).toBe(
      `Basic ${Buffer.from(`${sid}:tw-token`).toString('base64')}`,
    );

    const status = {
      MessageSid: 'SMout1',
      MessageStatus: 'delivered',
      To: '+15557778888',
      From: '+15550001111',
    };
    await pub
      .post(path)
      .type('form')
      .set(
        'x-twilio-signature',
        twilioSignature('tw-token', `http://localhost:3000${path}`, status),
      )
      .send(status);
    await runJobs(1);
    expect((await db('messages').where({ id: reply.id }).first()).status).toBe('delivered');
  });

  it('rejects bad credentials and marks permanent send failures', async () => {
    fakeProviders([
      [
        '/getMe',
        () =>
          new Response(JSON.stringify({ ok: false, description: 'Unauthorized' }), { status: 401 }),
      ],
    ]);
    const bad = await a.post(W('/channels/connect')).send({
      provider: 'telegram',
      type: 'telegram',
      credentials: { botToken: `12345678:${'x'.repeat(35)}` },
    });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('CHANNEL_CHECK_FAILED');
    const invalid = await a.post(W('/channels/connect')).send({
      provider: 'twilio',
      type: 'sms',
      credentials: { accountSid: 'nope', authToken: 'x' },
    });
    expect(invalid.status).toBe(422);
  });

  it('connects Telegram: sets a secret webhook, checks the header and unhooks on disconnect', async () => {
    const token = `87654321:${'A'.repeat(35)}`;
    const calls = fakeProviders([
      [
        '/getMe',
        () => ok({ ok: true, result: { username: 'ngozi_shop_bot', first_name: 'Ngozi Shop' } }),
      ],
      ['/setWebhook', () => ok({ ok: true, result: true })],
      ['/deleteWebhook', () => ok({ ok: true, result: true })],
      ['/sendMessage', () => ok({ ok: true, result: { message_id: 77, chat: { id: 42 } } })],
      ['/answerCallbackQuery', () => ok({ ok: true, result: true })],
    ]);
    const res = await a
      .post(W('/channels/connect'))
      .send({ provider: 'telegram', type: 'telegram', credentials: { botToken: token }, botId });
    expect(res.status).toBe(201);
    expect(res.body.channel.address).toBe('@ngozi_shop_bot');
    const hook = calls.find((c) => c.url.endsWith('/setWebhook'));
    expect(hook.url).toContain(`/bot${token}/`);
    const row = await db('channels').where({ public_id: res.body.channel.id }).first();
    expect(hook.body).toMatchObject({
      url: `http://localhost:3000/webhooks/telegram/${row.public_id}`,
      secret_token: row.webhook_secret,
    });

    const update = {
      update_id: 1,
      message: {
        message_id: 5,
        chat: { id: 42, type: 'private' },
        from: { id: 42, first_name: 'Bola' },
        text: 'Are you open on Sunday?',
      },
    };
    const path = `/webhooks/telegram/${row.public_id}`;
    expect(
      (await pub.post(path).set('x-telegram-bot-api-secret-token', 'wrong').send(update)).status,
    ).toBe(401);
    expect(
      (await pub.post(path).set('x-telegram-bot-api-secret-token', row.webhook_secret).send(update))
        .status,
    ).toBe(200);
    await runJobs(1);
    const conv = await lastConversation(row.public_id);
    const contact = await db('contacts').where({ id: conv.contact_id }).first();
    expect(contact).toMatchObject({ name: 'Bola', phone_e164: null });
    const sendMsg = calls.find((c) => c.url.endsWith('/sendMessage'));
    expect(sendMsg.body.chat_id).toBe('42');

    expect((await a.delete(W(`/channels/${row.public_id}`))).status).toBe(204);
    expect(calls.some((c) => c.url.endsWith('/deleteWebhook'))).toBe(true);
    const gone = await db('channels').where({ id: row.id }).first();
    expect(gone).toMatchObject({ status: 'disconnected', credentials_enc: null });
    expect(
      (await pub.post(path).set('x-telegram-bot-api-secret-token', row.webhook_secret).send(update))
        .status,
    ).toBe(404);
    expect((await a.get(W('/channels'))).body.channels.some((c) => c.id === row.public_id)).toBe(
      false,
    );
  });

  it('accepts manual WhatsApp setup: verify challenge, signed events and media', async () => {
    fakeProviders([
      [
        '/PHONE123?fields',
        () => ok({ display_phone_number: '+234 803 000 0000', verified_name: 'Ngozi Shop' }),
      ],
      ['/PHONE123/messages', () => ok({ messages: [{ id: 'wamid.out1' }] })],
      ['/MEDIA9', () => ok({ url: 'https://lookaside.fbsbx.com/media9', mime_type: 'image/png' })],
      [
        'lookaside.fbsbx.com/media9',
        () =>
          new Response(
            Buffer.from(
              '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f80f00010101006b4a5e0d0000000049454e44ae426082',
              'hex',
            ),
            { status: 200, headers: { 'content-type': 'image/png' } },
          ),
      ],
    ]);
    const res = await a.post(W('/channels/connect')).send({
      provider: 'manual',
      type: 'whatsapp',
      credentials: {
        accessToken: 'EAAG-test',
        phoneNumberId: 'PHONE123',
        wabaId: 'WABA1',
        appSecret: 'app-secret',
      },
      botId,
    });
    expect(res.status).toBe(201);
    const ch = res.body.channel;
    expect(ch.address).toBe('+234 803 000 0000');
    expect(ch.webhook.verifyToken).toBeTruthy();
    const path = `/webhooks/whatsapp/${ch.id}`;
    const challenge = await pub.get(path).query({
      'hub.mode': 'subscribe',
      'hub.verify_token': ch.webhook.verifyToken,
      'hub.challenge': 'abc123',
    });
    expect(challenge.text).toBe('abc123');
    expect(
      (
        await pub
          .get(path)
          .query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': 'x' })
      ).status,
    ).toBe(403);

    const body = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: 'PHONE123' },
                contacts: [{ wa_id: '2348034444444', profile: { name: 'Emeka' } }],
                messages: [
                  {
                    id: 'wamid.img',
                    from: '2348034444444',
                    type: 'image',
                    image: {
                      id: 'MEDIA9',
                      mime_type: 'image/png',
                      caption: 'Do you have this in blue?',
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const sig = `sha256=${crypto.createHmac('sha256', 'app-secret').update(body).digest('hex')}`;
    expect(
      (
        await pub
          .post(path)
          .set('content-type', 'application/json')
          .set('x-hub-signature-256', 'sha256=00')
          .send(body)
      ).status,
    ).toBe(401);
    expect(
      (
        await pub
          .post(path)
          .set('content-type', 'application/json')
          .set('x-hub-signature-256', sig)
          .send(body)
      ).status,
    ).toBe(200);
    await runJobs(1);
    const conv = await lastConversation(ch.id);
    const inbound = (await messagesOf(conv)).find((m) => m.direction === 'in');
    expect(inbound).toMatchObject({
      type: 'image',
      body: 'Do you have this in blue?',
      external_id: 'wamid.img',
    });
    expect(await db('message_attachments').where({ message_id: inbound.id }).first()).toBeTruthy();
  });

  it('routes platform Meta webhooks by phone number id and checks the app signature', async () => {
    await setSecret('messaging.meta.appSecret', 'platform-secret');
    await setSecret('messaging.meta.webhookVerifyToken', 'verify-me');
    const challenge = await pub
      .get('/webhooks/meta')
      .query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'verify-me', 'hub.challenge': '42' });
    expect(challenge.text).toBe('42');
    const body = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: 'UNKNOWN' },
                messages: [{ id: 'wamid.x', from: '1', type: 'text', text: { body: 'hi' } }],
              },
            },
          ],
        },
      ],
    });
    const sig = `sha256=${crypto.createHmac('sha256', 'platform-secret').update(body).digest('hex')}`;
    expect(
      (
        await pub
          .post('/webhooks/meta')
          .set('content-type', 'application/json')
          .set('x-hub-signature-256', sig)
          .send(body)
      ).status,
    ).toBe(200);
    expect(await db('inbound_events').where({ external_id: 'wamid.x' }).first()).toBeUndefined(); // no such channel
    expect(
      (await pub.post('/webhooks/meta').set('content-type', 'application/json').send(body)).status,
    ).toBe(401);
    await setSecret('messaging.meta.appSecret', '');
    await setSecret('messaging.meta.webhookVerifyToken', '');
  });

  it('estimates fees, builds click-to-WhatsApp links and runs the US SMS registration wizard', async () => {
    const fees = await a
      .get(W('/messaging/fees'))
      .query({ country: 'ng', category: 'MARKETING', count: 1000 });
    expect(fees.body).toMatchObject({
      supported: true,
      country: 'NG',
      perMessageUsd: 0.0516,
      totalUsd: 51.6,
    });
    const svcFee = await a
      .get(W('/messaging/fees'))
      .query({ country: 'NG', category: 'SERVICE', count: 1000 });
    expect(svcFee.body.totalUsd).toBe(10.1);
    expect(
      (await a.get(W('/messaging/fees')).query({ country: 'ZZ', category: 'UTILITY' })).body
        .supported,
    ).toBe(false);

    const ch = (await a.post(W('/channels/connect')).send({ provider: 'demo', type: 'whatsapp' }))
      .body.channel;
    const ctc = await a
      .get(W(`/channels/${ch.id}/click-to-chat`))
      .query({ text: 'Hi! I saw your ad' });
    expect(ctc.body.link).toBe(
      `https://wa.me/${ch.address.replace(/\D/g, '')}?text=Hi!%20I%20saw%20your%20ad`,
    );
    expect(ctc.body.svg).toContain('<svg');

    const sms = (await a.post(W('/channels/connect')).send({ provider: 'demo', type: 'sms' })).body
      .channel;
    const draft = await a
      .post(W('/sms-registrations'))
      .send({ kind: 'a2p_10dlc', channelId: sms.id, data: { businessName: 'Ngozi Foods LLC' } });
    expect(draft.status).toBe(201);
    expect(draft.body.registration.missing).toContain('ein');
    const early = await a.post(W(`/sms-registrations/${draft.body.registration.id}/submit`));
    expect(early.body.error.code).toBe('REGISTRATION_INCOMPLETE');
    const full = {
      kind: 'a2p_10dlc',
      channelId: sms.id,
      data: {
        businessName: 'Ngozi Foods LLC',
        ein: '12-3456789',
        website: 'https://ngozifoods.example',
        email: 'ops@ngozifoods.example',
        address: { street: '1 Main St', city: 'Houston', region: 'TX', postalCode: '77002' },
        contact: { firstName: 'Ngozi', lastName: 'Okafor', phone: '+17135550100' },
        description:
          'Order updates and customer support replies for customers who text our store number.',
        sampleMessages: [
          'Hi Ada, your order #1042 is ready for pickup.',
          'Thanks for your message! Reply STOP to opt out.',
        ],
        optInDescription: 'Customers text us first or tick a box at checkout on our website.',
      },
    };
    const saved = await a.patch(W(`/sms-registrations/${draft.body.registration.id}`)).send(full);
    expect(saved.body.registration.missing).toEqual([]);
    const sub = await a.post(W(`/sms-registrations/${draft.body.registration.id}/submit`));
    expect(sub.body.registration.status).toBe('submitted');
    expect(
      (await a.patch(W(`/sms-registrations/${draft.body.registration.id}`)).send(full)).body.error
        .code,
    ).toBe('REGISTRATION_LOCKED');
    await runJobs();
    const regs = (await a.get(W('/sms-registrations'))).body.registrations;
    expect(regs.find((r) => r.id === draft.body.registration.id)).toMatchObject({
      status: 'approved',
      channelId: sms.id,
    });
  });

  it('Gupshup: trims pasted keys; a key the template list refuses still connects, with a note', async () => {
    const refused = () =>
      new Response(
        JSON.stringify({ status: 'error', message: 'Portal User Not Found With APIKey' }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      );
    const calls = fakeProviders([
      ['/wa/app/app-123/template', () => ok({ status: 'success', templates: [] })],
      [
        '/sm/api/v1/template/list/TrimApp',
        () =>
          calls.at(-1).headers.apikey === 'gs-good-key'
            ? ok({ status: 'success', templates: [] })
            : refused(),
      ],
      ['/sm/api/v1/template/list/MissingApp', () => new Response('{}', { status: 404 })],
    ]);
    const connect = (credentials) =>
      a.post(W('/channels/connect')).send({
        provider: 'gupshup',
        type: 'whatsapp',
        credentials: { source: '08031239999', ...credentials },
        botId,
      });
    // Pasted with spaces and a line break: trimmed, fully checked, no note.
    const good = await connect({ appName: ' TrimApp ', apiKey: '  gs-good-key\n' });
    expect(good.status).toBe(201);
    expect(calls.at(-1).headers.apikey).toBe('gs-good-key');
    expect(good.body.channel.checkNote).toBeUndefined();
    await a.delete(W(`/channels/${good.body.channel.id}`));
    // The key sends, but the template list refuses it: connected, asked to send a test message.
    const partial = await connect({ appName: 'TrimApp', apiKey: 'gs-send-only-key' });
    expect(partial.status).toBe(201);
    expect(partial.body.channel.checkNote).toMatch(/Send a WhatsApp message to your number/);
    await a.delete(W(`/channels/${partial.body.channel.id}`));
    // With the App ID, the newer template endpoint is used first.
    const before = calls.length;
    const withId = await connect({ appName: 'TrimApp', apiKey: 'gs-other-key', appId: 'app-123' });
    expect(withId.status).toBe(201);
    expect(calls[before].url).toBe('https://api.gupshup.io/wa/app/app-123/template');
    expect(withId.body.channel.checkNote).toBeUndefined();
    await a.delete(W(`/channels/${withId.body.channel.id}`));
    // Anything else (e.g. an unknown app) still blocks.
    const missing = await connect({ appName: 'MissingApp', apiKey: 'gs-good-key' });
    expect(missing.status).toBe(422);
  });

  it('connects Gupshup: checks the key, secret webhook, sends form messages and maps receipts', async () => {
    const calls = fakeProviders([
      [
        '/sm/api/v1/template/list/ShopApp',
        () =>
          ok({
            status: 'success',
            templates: [
              {
                id: 'gs-tpl-1',
                elementName: 'order_ready',
                languageCode: 'en',
                status: 'APPROVED',
                category: 'UTILITY',
                data: 'Hi {{1}}, your order is ready.',
              },
            ],
          }),
      ],
      ['/wa/api/v1/msg', () => ok({ status: 'submitted', messageId: 'gs-out-1' })],
    ]);
    const res = await a.post(W('/channels/connect')).send({
      provider: 'gupshup',
      type: 'whatsapp',
      credentials: { appName: 'ShopApp', apiKey: 'gs-key-123', source: '08031234567' },
      botId,
    });
    expect(res.status).toBe(201);
    const ch = res.body.channel;
    expect(ch).toMatchObject({ provider: 'gupshup', address: '+2348031234567' });
    const row = await db('channels').where({ public_id: ch.id }).first();
    expect(ch.webhook.url).toBe(
      `http://localhost:3000/webhooks/gupshup/${ch.id}/${row.webhook_secret}`,
    );
    expect(calls[0].headers.apikey).toBe('gs-key-123');

    const inbound = {
      app: 'ShopApp',
      timestamp: Date.now(),
      version: 2,
      type: 'message',
      payload: {
        id: 'gs-in-1',
        source: '2348039990000',
        type: 'text',
        payload: { text: 'Do you deliver to Yaba?' },
        sender: { phone: '2348039990000', name: 'Tobi' },
      },
    };
    expect((await pub.post(`/webhooks/gupshup/${ch.id}/wrong-secret`).send(inbound)).status).toBe(
      404,
    );
    expect(
      (await pub.post(`/webhooks/gupshup/${ch.id}/${row.webhook_secret}`).send(inbound)).status,
    ).toBe(200);
    await runJobs(1);
    const conv = await lastConversation(ch.id);
    expect((await db('contacts').where({ id: conv.contact_id }).first()).phone_e164).toBe(
      '+2348039990000',
    );
    const reply = (await messagesOf(conv)).find((m) => m.direction === 'out');
    expect(reply).toMatchObject({ status: 'sent', external_id: 'gs-out-1' });
    const send = calls.find((c) => c.url.endsWith('/wa/api/v1/msg'));
    expect(send.body).toMatchObject({
      channel: 'whatsapp',
      source: '2348031234567',
      destination: '2348039990000',
      'src.name': 'ShopApp',
    });
    expect(JSON.parse(send.body.message).type).toBe('text');

    await pub.post(`/webhooks/gupshup/${ch.id}/${row.webhook_secret}`).send({
      type: 'message-event',
      payload: { id: 'gs-out-1', gsId: 'gs-out-1', type: 'read', payload: {} },
    });
    await runJobs(1);
    expect((await db('messages').where({ id: reply.id }).first()).status).toBe('read');

    // Templates created in Gupshup's console are imported by sync.
    const sync = await a.post(W(`/channels/${ch.id}/templates/sync`));
    expect(sync.body.updated).toBe(1);
    const tpl = (await a.get(W(`/channels/${ch.id}/templates`))).body.templates[0];
    expect(tpl).toMatchObject({ name: 'order_ready', status: 'approved' });
  });

  it('finishes 360dialog one-click signup with the partner API and recommends the best option', async () => {
    const opts0 = await a.get(W('/messaging/options'));
    expect(opts0.body.dialog360).toBeNull();
    expect(opts0.body.recommended.whatsapp).toBe('gupshup'); // no Meta app, no 360 partner yet
    const notReady = await a
      .post(W('/channels/whatsapp/360dialog'))
      .send({ client: 'c1', channels: '[ch1]' });
    expect(notReady.body.error.code).toBe('D360_NOT_CONFIGURED');

    const { setSetting } = await import('../../src/modules/platform/settings.service.js');
    await setSetting('messaging', { dialog360: { partnerId: 'PARTNER1' } });
    await setSecret('messaging.dialog360.partnerApiKey', 'partner-key');
    const calls = fakeProviders([
      [
        '/partners/PARTNER1/channels/ch-abc/api_keys',
        () => ok({ api_key: 'd360-key-abc', id: 'k1' }),
      ],
      ['/v1/configs/webhook', () => ok({ url: 'ok' })],
    ]);
    const opts = await a.get(W('/messaging/options'));
    expect(opts.body.dialog360.connectUrl).toContain('/dashboard/app/PARTNER1/permissions');
    expect(opts.body.recommended.whatsapp).toBe('dialog360');

    const res = await a
      .post(W('/channels/whatsapp/360dialog'))
      .send({ client: 'client-1', channels: '[ch-abc]', botId });
    expect(res.status).toBe(201);
    expect(res.body.channels[0]).toMatchObject({ provider: 'dialog360', type: 'whatsapp' });
    expect(calls.find((c) => c.url.includes('/api_keys')).headers['x-api-key']).toBe('partner-key');
    const hook = calls.find((c) => c.method === 'POST' && c.url.endsWith('/v1/configs/webhook'));
    expect(hook.headers['d360-api-key']).toBe('d360-key-abc');
    expect(hook.body.url).toMatch(/\/webhooks\/360dialog\/[0-9A-Z]{26}\//);

    await setSetting('messaging', {
      dialog360: { partnerId: '' },
      recommended: { whatsapp: 'twilio' },
    });
    expect((await a.get(W('/messaging/options'))).body.recommended.whatsapp).toBe('twilio');
    await setSetting('messaging', { recommended: { whatsapp: 'auto' } });
    await setSecret('messaging.dialog360.partnerApiKey', '');
  });

  it('keeps channel management to admins', async () => {
    const viewerUser = await makeUser({ name: 'View Only', workspace: false });
    await db('workspace_members').insert({
      workspace_id: owner.ws.id,
      user_id: viewerUser.user.id,
      role: 'agent',
    });
    const agent = await loginAs(viewerUser);
    expect(
      (await agent.post(W('/channels/connect')).send({ provider: 'demo', type: 'sms' })).status,
    ).toBe(403);
    expect((await agent.get(W('/messaging/options'))).status).toBe(200);
  });
});
