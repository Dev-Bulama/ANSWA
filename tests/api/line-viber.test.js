/**
 * LINE and Viber channels (D-181): connect with pasted keys (we set the webhook), signed
 * webhooks, AI replies sent back through each API, buttons, and disconnect.
 */
import crypto from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, resetState, drainJobs, getApp, db } from '../helpers/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { parseLineWebhook } from '../../src/adapters/channels/line.js';
import { parseViberCallback } from '../../src/adapters/channels/viber.js';

function fakeProviders(handlers) {
  const calls = [];
  setProviderFetch(async (url, init = {}) => {
    const u = String(url);
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({
      url: u,
      method: init.method ?? 'GET',
      body,
      headers: Object.fromEntries(new Headers(init.headers ?? {})),
    });
    for (const [match, fn] of handlers) if (u.includes(match)) return fn(u, body);
    return new Response(JSON.stringify({ message: 'unexpected call' }), { status: 500 });
  });
  return calls;
}
const ok = (j) =>
  new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } });

async function runJobs(rounds = 2) {
  for (let i = 0; i < rounds; i++) {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  }
}

describe('LINE and Viber channels', () => {
  let owner;
  let a;
  let pub;
  let botId;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;

  beforeAll(async () => {
    owner = await makeUser({ name: 'Line Owner', plan: 'pro' });
    a = await loginAs(owner);
    botId = (await a.post(W('/bots')).send({ name: 'Chat Bot' })).body.bot.id;
    pub = request(await getApp());
  });
  beforeEach(resetState);
  afterEach(() => setProviderFetch(null));

  it('parses LINE and Viber events', () => {
    const line = parseLineWebhook({
      destination: 'U' + 'a'.repeat(32),
      events: [
        {
          type: 'message',
          webhookEventId: '01H',
          timestamp: 1,
          replyToken: 'r',
          source: { type: 'user', userId: 'U1' },
          message: { id: '9', type: 'text', text: 'Hello' },
        },
        {
          type: 'message',
          webhookEventId: '01G',
          timestamp: 1,
          source: { type: 'group', groupId: 'C1', userId: 'U2' },
          message: { id: '8', type: 'text', text: 'ignored' },
        },
        {
          type: 'postback',
          webhookEventId: '01J',
          timestamp: 1,
          source: { type: 'user', userId: 'U1' },
          postback: { data: 'shop:x' },
        },
      ],
    });
    expect(line.map((e) => [e.from, e.text, e.buttonId ?? null])).toEqual([
      ['U1', 'Hello', null],
      ['U1', 'shop:x', 'shop:x'],
    ]);
    const viber = parseViberCallback({
      event: 'message',
      timestamp: 5,
      message_token: 123,
      sender: { id: 'v1', name: 'Ada' },
      message: { type: 'text', text: 'btn:shop:y' },
    });
    expect(viber[0]).toMatchObject({
      from: 'v1',
      name: 'Ada',
      text: 'shop:y',
      buttonId: 'shop:y',
      externalId: '123',
    });
    expect(parseViberCallback({ event: 'delivered', user_id: 'v1' })).toEqual([]);
  });

  it('connects LINE: sets the webhook, checks the signature and replies by push', async () => {
    const secret = 'f'.repeat(32);
    const calls = fakeProviders([
      [
        '/v2/bot/info',
        () => ok({ userId: 'U' + 'b'.repeat(32), basicId: '@123abcde', displayName: 'Ada Shop' }),
      ],
      ['/v2/bot/channel/webhook/endpoint', () => ok({})],
      ['/v2/bot/message/push', () => ok({ sentMessages: [{ id: '1' }] })],
    ]);
    const res = await a.post(W('/channels/connect')).send({
      provider: 'line',
      type: 'line',
      botId,
      credentials: { accessToken: 'tok_' + 'x'.repeat(40), channelSecret: secret },
    });
    expect(res.status).toBe(201);
    expect(res.body.channel).toMatchObject({ type: 'line', address: '@123abcde' });
    const row = await db('channels').where({ public_id: res.body.channel.id }).first();
    const hook = calls.find((c) => c.url.endsWith('/v2/bot/channel/webhook/endpoint'));
    expect(hook).toMatchObject({
      method: 'PUT',
      body: { endpoint: `http://localhost:3000/webhooks/line/${row.public_id}` },
    });
    expect(hook.headers.authorization).toBe(`Bearer tok_${'x'.repeat(40)}`);

    const body = JSON.stringify({
      destination: 'U' + 'b'.repeat(32),
      events: [
        {
          type: 'message',
          mode: 'active',
          webhookEventId: '01HLINE1',
          timestamp: Date.now(),
          replyToken: 'rt',
          deliveryContext: { isRedelivery: false },
          source: { type: 'user', userId: 'Ucust1' },
          message: { id: '555', type: 'text', text: 'What time do you open?' },
        },
      ],
    });
    const path = `/webhooks/line/${row.public_id}`;
    expect(
      (
        await pub
          .post(path)
          .set('content-type', 'application/json')
          .set('x-line-signature', 'bad')
          .send(body)
      ).status,
    ).toBe(401);
    const sig = crypto.createHmac('sha256', secret).update(body).digest('base64');
    expect(
      (
        await pub
          .post(path)
          .set('content-type', 'application/json')
          .set('x-line-signature', sig)
          .send(body)
      ).status,
    ).toBe(200);
    // The same event again (LINE redelivery) is stored once.
    await pub
      .post(path)
      .set('content-type', 'application/json')
      .set('x-line-signature', sig)
      .send(body);
    await runJobs();
    const conv = await db('conversations').where({ channel_id: row.id }).first();
    expect(conv).toBeTruthy();
    const inbound = await db('messages').where({ conversation_id: conv.id, direction: 'in' });
    expect(inbound).toHaveLength(1);
    const push = calls.find((c) => c.url.endsWith('/v2/bot/message/push'));
    expect(push.body.to).toBe('Ucust1');
    expect(push.body.messages[0].type).toBe('text');
  });

  it('connects Viber: set_webhook, signed callbacks, keyboard buttons, unhook on disconnect', async () => {
    const token = 'vbr-' + 'k'.repeat(40);
    const calls = fakeProviders([
      [
        '/get_account_info',
        () =>
          ok({ status: 0, status_message: 'ok', id: 'pa:123', name: 'Ada Viber', uri: 'adashop' }),
      ],
      ['/set_webhook', () => ok({ status: 0, status_message: 'ok' })],
      ['/send_message', () => ok({ status: 0, status_message: 'ok', message_token: 999 })],
    ]);
    const res = await a.post(W('/channels/connect')).send({
      provider: 'viber',
      type: 'viber',
      botId,
      credentials: { authToken: token, senderName: 'Ada' },
    });
    expect(res.status).toBe(201);
    expect(res.body.channel.address).toBe('@adashop');
    const row = await db('channels').where({ public_id: res.body.channel.id }).first();
    const hook = calls.find((c) => c.url.endsWith('/set_webhook'));
    expect(hook.headers['x-viber-auth-token']).toBe(token);
    expect(hook.body.url).toBe(`http://localhost:3000/webhooks/viber/${row.public_id}`);

    const path = `/webhooks/viber/${row.public_id}`;
    const sign = (b) => crypto.createHmac('sha256', token).update(b).digest('hex');
    const check = JSON.stringify({ event: 'webhook', timestamp: 1, message_token: 1 });
    expect(
      (
        await pub
          .post(path)
          .set('content-type', 'application/json')
          .set('x-viber-content-signature', sign(check))
          .send(check)
      ).status,
    ).toBe(200);
    const msg = JSON.stringify({
      event: 'message',
      timestamp: Date.now(),
      message_token: 4242,
      sender: { id: 'viberUser1==', name: 'Chidi' },
      message: { type: 'text', text: 'Do you deliver?' },
    });
    expect(
      (
        await pub
          .post(path)
          .set('content-type', 'application/json')
          .set('x-viber-content-signature', 'nope')
          .send(msg)
      ).status,
    ).toBe(401);
    expect(
      (
        await pub
          .post(path)
          .set('content-type', 'application/json')
          .set('x-viber-content-signature', sign(msg))
          .send(msg)
      ).status,
    ).toBe(200);
    await runJobs();
    const send = calls.find((c) => c.url.endsWith('/send_message'));
    expect(send.body).toMatchObject({
      receiver: 'viberUser1==',
      type: 'text',
      sender: { name: 'Ada' },
    });
    const conv = await db('conversations').where({ channel_id: row.id }).first();
    const contact = await db('contacts').where({ id: conv.contact_id }).first();
    expect(contact.name).toBe('Chidi');

    expect((await a.delete(W(`/channels/${row.public_id}`))).status).toBe(204);
    expect(calls.filter((c) => c.url.endsWith('/set_webhook')).at(-1).body.url).toBe('');
  });
});
