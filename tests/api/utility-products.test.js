import crypto from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  makeUser,
  loginAs,
  resetState,
  drainJobs,
  getApp,
  parseSse,
  db,
} from '../helpers/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { mockOutbox } from '../../src/adapters/channels/mock.js';
import { newRequestId } from '../../src/adapters/utilities/index.js';
import { utilityChat } from '../../src/modules/commerce/utility-chat.js';
import { extractAccount, parseAmount, utilityOf } from '../../src/modules/commerce/utility.js';

async function runJobs(rounds = 2) {
  for (let i = 0; i < rounds; i++) {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  }
}
const ok = (json) =>
  new Response(JSON.stringify(json), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
function fakeVtpass(handlers) {
  const calls = [];
  setProviderFetch(async (url, init = {}) => {
    const u = String(url);
    calls.push({
      url: u,
      method: init.method ?? 'GET',
      body: init.body ? JSON.parse(init.body) : null,
      headers: Object.fromEntries(new Headers(init.headers ?? {})),
    });
    for (const [match, fn] of handlers) if (u.includes(match)) return fn(u, calls.at(-1).body);
    return new Response(JSON.stringify({ message: 'unexpected call' }), { status: 500 });
  });
  return calls;
}

describe('utility products (tokens, airtime, data)', () => {
  let owner;
  let a;
  let ws;
  let slug;
  let pub;
  let botId;
  const W = (p) => `/api/w/${ws}${p}`;
  const S = (p) => `/s/${slug}${p}`;

  async function product(body) {
    const r = await a.post(W('/products')).send({ price: 0, kind: 'utility', ...body });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.product;
  }
  async function widget() {
    const s = await pub
      .post(`/api/widget/${botId}/session`)
      .send({ visitorId: `buyer-${crypto.randomBytes(5).toString('hex')}` });
    const send = async (text, buttonId) => {
      const r = await pub
        .post(`/api/widget/${botId}/messages`)
        .set('x-widget-token', s.body.token)
        .send(buttonId ? { text, buttonId } : { text });
      return parseSse(r.text).find((e) => e.event === 'done')?.data.message;
    };
    const conv = await db('conversations').where({ public_id: s.body.conversationId }).first();
    return { send, conv };
  }
  async function payDemo(url) {
    const ref = url.split('/').pop();
    const r = await pub.post(`/pay/demo/${ref}`).type('form').send({ action: 'pay' });
    expect([302, 303]).toContain(r.status);
  }

  beforeAll(async () => {
    owner = await makeUser({ name: 'Nine Energy', plan: 'growth' });
    a = await loginAs(owner);
    ws = owner.ws.public_id;
    slug = owner.ws.slug;
    pub = request(await getApp());
    botId = (await a.post(W('/bots')).send({ name: 'Energy Bot' })).body.bot.id;
    await drainJobs();
  });
  beforeEach(resetState);
  afterEach(async () => {
    setProviderFetch(null);
    await db('integrations').where({ workspace_id: owner.ws.id, provider: 'vtpass' }).delete();
    await db('products').where({ workspace_id: owner.ws.id }).update({ status: 'archived' });
  });

  it('shows tokens and airtime as cards on WhatsApp; Buy now starts the purchase (D-133)', async () => {
    const airtime = await product({
      name: 'MTN Airtime',
      description: 'Instant MTN recharge',
      utility: { service: 'airtime', amountMode: 'custom', min: 10000, max: 5000000 },
    });
    const ch = (
      await a.post(W('/channels/connect')).send({ provider: 'demo', type: 'whatsapp', botId })
    ).body.channel;
    const before = mockOutbox.length;
    await a
      .post(W(`/channels/${ch.id}/simulate`))
      .send({ from: '08030000555', text: 'How much is MTN airtime?' });
    await runJobs(3);
    const sent = mockOutbox.slice(before);
    const card = sent.find((m) => m.card);
    expect(card, JSON.stringify(sent)).toBeTruthy();
    expect(card.text).toMatch(/\*MTN Airtime\*/);
    expect(card.buttons).toEqual([{ id: `shop:util:${airtime.id}`, title: 'Buy now' }]);

    // Tapping Buy now (or the cart's Buy now) asks for the number to recharge.
    const { send } = await widget();
    const step = await send('Buy now', `shop:buy:${airtime.id}`);
    expect(step.text).toMatch(/phone number/i);
  });

  it('Gupshup WhatsApp: greeting, typed requests, Buy now taps (any payload) to paid order (D-168)', async () => {
    const airtime = await product({
      name: 'Glo airtime',
      utility: {
        service: 'airtime',
        amountMode: 'custom',
        min: 10000,
        max: 5000000,
        delivery: 'manual',
      },
    });
    const data = await product({
      name: 'Glo data bundle',
      price: 5000,
      options: [{ name: 'Plan', values: ['50MB 1 day', '1GB 30 days'] }],
      variants: [
        { name: '50MB 1 day', sku: 'glo-50mb', price: 5000 },
        { name: '1GB 30 days', sku: 'glo-1gb', price: 30000 },
      ],
      utility: { service: 'data', amountMode: 'fixed', delivery: 'manual' },
    });
    // Gupshup: every send gets its own message id; we read what went out from the form bodies.
    const run = crypto.randomBytes(4).toString('hex');
    let n = 0;
    const out = [];
    setProviderFetch(async (url, init = {}) => {
      const u = String(url);
      if (u.includes('/template')) return ok({ status: 'success', templates: [] });
      if (u.endsWith('/wa/api/v1/msg')) {
        const form = Object.fromEntries(new URLSearchParams(String(init.body)));
        const messageId = `gs-out-${run}-${++n}`;
        out.push({ messageId, ...JSON.parse(form.message) });
        return ok({ status: 'submitted', messageId });
      }
      return new Response('{}', { status: 404 });
    });
    const res = await a.post(W('/channels/connect')).send({
      provider: 'gupshup',
      type: 'whatsapp',
      credentials: { appName: 'NineApp', apiKey: 'gs-key', source: '08030000001' },
      botId,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const ch = res.body.channel;
    const row = await db('channels').where({ public_id: ch.id }).first();
    const hook = `/webhooks/gupshup/${ch.id}/${row.webhook_secret}`;
    let k = 0;
    const post = async (type, inner, context) => {
      const before = out.length;
      const r = await pub.post(hook).send({
        app: 'NineApp',
        timestamp: Date.now(),
        version: 2,
        type: 'message',
        payload: {
          id: `gs-in-${run}-${++k}`,
          source: '2348119281144',
          type,
          payload: inner,
          sender: { phone: '2348119281144', name: 'Ada' },
          ...(context ? { context: { id: context, gsId: context } } : {}),
        },
      });
      expect(r.status).toBe(200);
      // Replies go out from jobs: wait until this message's reply has been sent.
      for (let i = 0; i < 5 && out.length === before; i++) await runJobs(2);
      await runJobs(1);
      return out.slice(before);
    };
    const say = (text) => post('text', { text });
    const textOf = (m) => m.text ?? m.content?.text ?? '';
    const titles = (m) => (m.options ?? []).map((o) => o.title);

    // "Hi": the suggestions are what the business sells, not generic questions.
    const [hi] = await say('Hi');
    expect(hi.type).toBe('quick_reply');
    expect(titles(hi)).toEqual(['Buy airtime', 'Buy data']);
    // "Buy airtime" tapped (postback present) → the purchase starts.
    const [step] = await post(
      'quick_reply',
      { text: 'Buy airtime', type: 'button', postbackText: 'shop:usvc:airtime' },
      hi.messageId,
    );
    expect(textOf(step)).toMatch(/Glo airtime/);
    expect(textOf(step)).toMatch(/phone number/i);
    // "cancel" mid-purchase cancels the purchase; it doesn't unsubscribe the customer.
    const [cancelled] = await say('cancel');
    expect(textOf(cancelled)).toMatch(/cancelled that/);

    // "I want to glo": which one?
    const [which] = await say('I want to glo');
    expect(titles(which)).toEqual(['Glo airtime', 'Glo data bundle']);
    // Tapped with no postback at all (Gupshup's {title, id, reply} shape): matched by its title.
    const [tapped] = await post(
      'button_reply',
      { title: 'Glo airtime', id: 'gs-internal-77', reply: 'Glo airtime 1' },
      which.messageId,
    );
    expect(textOf(tapped)).toMatch(/phone number/i);
    await say('cancel');

    // "500 glo airtime": amount taken from the message, then the number, then Yes → payment link.
    const [num] = await say('500 glo airtime');
    expect(textOf(num)).toMatch(/phone number/i);
    const [confirm] = await say('08119281144');
    expect(textOf(confirm)).toMatch(/08119281144/);
    expect(textOf(confirm)).toMatch(/₦500/);
    const payMsgs = await say('Yes');
    const payText = payMsgs.map(textOf).join('\n');
    expect(payText).toMatch(/\/pay\/demo\//);
    expect(payText).not.toMatch(/log in|website/i);
    const conv = await db('conversations').where({ channel_id: row.id }).first();
    const order = await db('orders').where({ conversation_id: conv.id }).first();
    expect(order).toMatchObject({ total: 50000, status: 'pending_payment' });
    await payDemo(/https?:\/\/\S+\/pay\/demo\/\S+/.exec(payText)[0]);
    await runJobs();
    const line = await db('order_items').where({ order_id: order.id }).first();
    expect(line.fulfil_status).toBe('awaiting');

    // A card's "Buy now" tapped in Meta format (Gupshup v3) whose id isn't ours: the replied-to card decides.
    const { recordInbound } = await import('../../src/modules/messaging/inbound.js');
    const cardOut = out.length;
    // Product cards are stored like this when they go out after an AI answer (sendCards).
    for (const [i, p] of [airtime, data].entries())
      await db('messages').insert({
        public_id: `01CARD${i}${crypto.randomBytes(8).toString('hex')}`.slice(0, 26).toUpperCase(),
        workspace_id: owner.ws.id,
        conversation_id: conv.id,
        direction: 'out',
        sender: 'bot',
        type: 'text',
        body: `*${p.name}*`,
        payload: JSON.stringify({
          productCard: { id: p.id, buttons: [{ id: `shop:util:${p.id}`, title: 'Buy now' }] },
        }),
        status: 'sent',
        external_id: `gs-card-${i}`,
      });
    const { parseGupshupWebhook } = await import('../../src/adapters/channels/gupshup.js');
    const [ev] = parseGupshupWebhook({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { display_phone_number: '2348030000001' },
                contacts: [{ wa_id: '2348119281144', profile: { name: 'Ada' } }],
                messages: [
                  {
                    from: '2348119281144',
                    id: `wamid.tap-${run}`,
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: 'interactive',
                    context: { id: 'wamid.card', gs_id: 'gs-card-1' },
                    interactive: {
                      type: 'button_reply',
                      button_reply: { id: 'qr-xyz', title: 'Buy now' },
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(ev).toMatchObject({ buttonId: 'qr-xyz', contextId: 'gs-card-1', tapped: true });
    await recordInbound('gupshup', row.id, ev);
    await runJobs(3);
    const plan = out.slice(cardOut)[0];
    // The data card (the one replied to), not the airtime card: pick a plan.
    expect(textOf(plan)).toMatch(/Glo data bundle/);
    expect(titles(plan).join(' ')).toMatch(/50MB/);
    await say('cancel');

    // "I want to buy from here": what can be bought. The AI is told to sell here, never elsewhere.
    const [menu] = await say('I want to buy from here');
    expect(titles(menu)).toEqual(['Buy airtime', 'Buy data']);
    const { utilitySalesContext } = await import('../../src/modules/commerce/utility-chat.js');
    const facts = await utilitySalesContext({
      workspace: owner.ws,
      text: 'how do I pay for airtime?',
      channel: 'whatsapp',
    });
    expect(facts[0].text).toMatch(/Never tell the customer to buy on a website/);
    expect(
      await utilitySalesContext({ workspace: owner.ws, text: 'hello', channel: 'whatsapp' }),
    ).toEqual([]);
    await a.delete(W(`/channels/${ch.id}`));
  });

  it('a paid line set to "My team sends" tells the customer and can be bought from VTpass in one tap (D-169)', async () => {
    await product({
      name: 'MTN airtime',
      utility: { service: 'airtime', amountMode: 'custom', min: 5000, max: 5000000 },
    });
    const { send, conv } = await widget();
    await send('buy 500 mtn airtime for 08031112222');
    const confirm = await send('yes');
    const payNow = confirm.link ? confirm : await send('Pay', 'shop:upay');
    expect(payNow.link.url).toMatch(/\/pay\/demo\//);
    await payDemo(payNow.link.url);
    await runJobs();
    const order = await db('orders').where({ conversation_id: conv.id }).first();
    let line = await db('order_items').where({ order_id: order.id }).first();
    expect(line.fulfil_status).toBe('awaiting');
    const msgs = await db('messages').where({ conversation_id: conv.id }).orderBy('id');
    expect(msgs.map((m) => m.body).join('\n')).toMatch(
      /Payment received ✅ We’re sending your MTN airtime to 08031112222 now/,
    );
    const detail = (await a.get(W(`/orders/${order.public_id}`))).body.order;
    expect(detail.items[0].delivery).toMatchObject({ waiting: 'manual' });
    // "Buy it now from VTpass": the network's service ID comes from the product name.
    const r = await a.post(W(`/orders/${order.public_id}/lines/${detail.items[0].id}/retry`));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    line = await db('order_items').where({ id: line.id }).first();
    expect(line.fulfil_status).toBe('delivered');
    const { serviceIdFor } = await import('../../src/modules/commerce/utility-fulfil.js');
    expect(serviceIdFor({ service: 'airtime' }, { name: '9mobile Airtime' })).toBe('etisalat');
    expect(serviceIdFor({ service: 'data' }, { name: 'Glo data' })).toBeNull();
  });

  it('WhatsApp: typing the number of a listed option picks it', async () => {
    for (const n of ['Glo', 'Airtel', '9mobile', 'Etisalat'])
      await product({
        name: `${n} airtime`,
        utility: { service: 'airtime', amountMode: 'custom', delivery: 'manual' },
      });
    await db('jobs').where({ status: 'pending' }).delete();
    const c = await a
      .post(W('/channels/connect'))
      .send({ provider: 'demo', type: 'whatsapp', botId });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    const chRow = await db('channels').where({ public_id: c.body.channel.id }).first();
    const { recordInbound } = await import('../../src/modules/messaging/inbound.js');
    const say = async (text) => {
      await recordInbound('demo', chRow.id, {
        kind: 'message',
        externalId: `u_${crypto.randomBytes(5).toString('hex')}`,
        address: chRow.address,
        from: '+2348031119999',
        at: new Date(),
        type: 'text',
        text,
      });
      await runJobs(3);
      const conv = await db('conversations').where({ channel_id: chRow.id }).first();
      const last = await db('messages')
        .where({ conversation_id: conv.id, direction: 'out' })
        .orderBy('id', 'desc')
        .first();
      return last.body;
    };
    await say('hello');
    const list = await say('please i want to buy airtime');
    const line = /Reply (\d+) for Glo airtime/.exec(list);
    expect(line, list).toBeTruthy();
    const step = await say(line[1]);
    expect(step).toMatch(/Glo airtime/);
    expect(step).toMatch(/phone number/i);
    await db('products')
      .whereIn('name', ['Glo airtime', 'Airtel airtime', '9mobile airtime', 'Etisalat airtime'])
      .update({ status: 'archived' });
    await a.delete(W(`/channels/${c.body.channel.id}`));
  });

  it('web chat: typing the number of a listed option picks it', async () => {
    const names = ['Glo airtime', 'Airtel airtime', '9mobile airtime', 'Etisalat airtime'];
    await db('products').whereIn('name', names).update({ status: 'active' });
    const { send } = await widget();
    // More than 3 choices: the web chat numbers them as well as showing buttons.
    const list = await send('please i want to buy airtime');
    const line = /Reply (\d+) for Glo airtime/.exec(list.text);
    expect(line, list.text).toBeTruthy();
    const step = await send(line[1]);
    expect(step.text).toMatch(/Glo airtime/);
    expect(step.text).toMatch(/phone number/i);
    await db('products').whereIn('name', names).update({ status: 'archived' });
  });

  it('parses what customers type and builds provider request ids', () => {
    expect(parseAmount('₦5,000')).toBe(500000);
    expect(parseAmount('5k please')).toBe(500000);
    expect(parseAmount('N 2,500.50')).toBe(250050);
    const phone = utilityOf({ kind: 'utility', utility: { service: 'airtime' } });
    expect(extractAccount(phone, 'send it to +234 803 111 2222')).toBe('08031112222');
    const meter = utilityOf({ kind: 'utility', utility: { service: 'electricity' } });
    expect(extractAccount(meter, 'my meter is 4501-2345-678')).toBe('45012345678');
    expect(newRequestId(new Date('2026-12-09T09:05:00Z'))).toMatch(/^202612091005[0-9a-f]{12}$/);
  });

  it('sells an electricity token in chat, then the team sends the token and the order completes', async () => {
    const token = await product({
      name: 'Ikeja Electric token',
      utility: {
        service: 'electricity',
        meterType: 'ask',
        amountMode: 'custom',
        min: 100000,
        max: 5000000,
        fee: 10000,
        delivery: 'manual',
        instructions: 'Type the 20 digits on your meter keypad.',
      },
    });
    expect(token).toMatchObject({ kind: 'utility', trackStock: false, inStock: true });
    expect(token.utility).toMatchObject({
      accountLabel: 'Meter number',
      serviceLabel: 'Electricity token',
    });
    expect(token.priceLabel).toMatch(/1,000.*50,000/);

    const { send, conv } = await widget();
    const ask = await send('I want to buy electricity token');
    expect(ask.text).toMatch(/send the meter number/);
    const bad = await send('12');
    expect(bad.text).toMatch(/doesn’t look like a 6–13 digit meter number/);
    const meter = await send('4501 2345 678');
    expect(meter.text).toMatch(/prepaid or postpaid/);
    const amount = await send('Prepaid', 'shop:umeter:prepaid');
    expect(amount.text).toMatch(/How much would you like to buy/);
    expect(amount.buttons.map((b) => b.id)).toContain('shop:uamt:200000');
    const confirm = await send('5k');
    expect(confirm.text).toContain('Meter number 45012345678');
    expect(confirm.text).toMatch(/Total: ₦5,100/);
    expect(confirm.buttons[0].id).toBe('shop:upay');
    const payNow = await send('Pay ₦5,100', 'shop:upay');
    expect(payNow.link.url).toMatch(/\/pay\/demo\//);
    expect(payNow.text).toMatch(/send your token in this chat/);

    const order = await db('orders').where({ conversation_id: conv.id }).first();
    expect(order).toMatchObject({ total: 510000, fulfilment: 'none', status: 'pending_payment' });
    const line = await db('order_items').where({ order_id: order.id }).first();
    expect(line.fulfil_status).toBe('pending');
    await payDemo(payNow.link.url);
    await runJobs();
    expect((await db('order_items').where({ id: line.id }).first()).fulfil_status).toBe('awaiting');
    const note = await db('notifications')
      .where({ workspace_id: owner.ws.id, user_id: owner.user.id })
      .where('title', 'like', `Send the token for order #${order.number}%`)
      .first();
    expect(note).toBeTruthy();

    const detail = (await a.get(W(`/orders/${order.public_id}`))).body.order;
    expect(detail.items[0]).toMatchObject({
      fulfilStatus: 'awaiting',
      utility: { account: '45012345678', meterType: 'prepaid', amount: 500000, fee: 10000 },
    });
    const sent = await a
      .post(W(`/orders/${order.public_id}/lines/${detail.items[0].id}/deliver`))
      .send({ token: '1234-5678-9012-3456-7890', units: '22.2' });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body.order.status).toBe('completed');
    expect(sent.body.order.items[0].delivery.token).toBe('1234-5678-9012-3456-7890');
    const msgs = await db('messages').where({ conversation_id: conv.id }).orderBy('id');
    expect(msgs.at(-1).body).toContain('1234-5678-9012-3456-7890');
    expect(msgs.at(-1).body).toContain('Units: 22.2 kWh');
    expect(msgs.at(-1).body).toContain('meter keypad');
    // The delivery carries a branded JPEG receipt (D-148).
    const att = await db('message_attachments as a')
      .join('files as f', 'f.id', 'a.file_id')
      .where('a.message_id', msgs.at(-1).id)
      .select('f.mime', 'f.filename', 'f.size', 'f.workspace_id');
    expect(att).toEqual([
      expect.objectContaining({ mime: 'image/jpeg', filename: `receipt-${order.number}.jpg` }),
    ]);
    expect(att[0].size).toBeGreaterThan(10_000);
    expect(att[0].workspace_id).toBe(conv.workspace_id);
    expect(
      (await a.post(W(`/orders/${order.public_id}/lines/${detail.items[0].id}/deliver`)).send({}))
        .body.error.code,
    ).toBe('ALREADY_DELIVERED');
    const page = await pub.get(`/o/${order.token}`);
    expect(page.text).toContain('1234-5678-9012-3456-7890');
    // The page offers the same receipt as an image to download (D-159).
    expect(page.text).toContain(`/o/${order.token}/receipt/1.jpg`);
    const jpg = await pub.get(`/o/${order.token}/receipt/1.jpg`);
    expect(jpg.status).toBe(200);
    expect(jpg.headers['content-type']).toBe('image/jpeg');
    expect(jpg.body.length).toBeGreaterThan(10_000);
    expect((await pub.get(`/o/${order.token}/receipt/2.jpg`)).status).toBe(404);
    // The team can view the receipt and send it to the chat again (D-160).
    const view = await a.get(
      W(`/orders/${order.public_id}/lines/${detail.items[0].id}/receipt.jpg`),
    );
    expect(view.status).toBe(200);
    expect(view.headers['content-type']).toBe('image/jpeg');
    const again = await a.post(W(`/orders/${order.public_id}/lines/${detail.items[0].id}/receipt`));
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    const last = (await db('messages').where({ conversation_id: conv.id }).orderBy('id')).at(-1);
    expect(last.body).toContain(`Your receipt for order #${order.number}`);
    expect(
      await db('message_attachments').where({ message_id: last.id }).count({ n: '*' }).first(),
    ).toMatchObject({ n: 1 });
    // Back from Paystack (?reference=...) counts as just paid.
    const back = await pub.get(`/o/${order.token}?trxref=ORD-X&reference=ORD-X`);
    expect(back.text).toContain('Payment received');

    // Cancel mid-way.
    await send('buy electricity token');
    const cancelled = await send('cancel');
    expect(cancelled.text).toMatch(/cancelled that/);
  });

  it('explains VTpass key problems and follows the VTpass docs for every call (D-138)', async () => {
    const denied = () =>
      new Response(JSON.stringify({ code: '087', message: 'INVALID CREDENTIALS' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    const keys = { apiKey: 'api-key-123456', publicKey: 'PK_123456789', secretKey: 'SK_123456789' };
    // Sandbox keys pasted with "Sandbox" off: live refuses, sandbox accepts → say so.
    fakeVtpass([
      [
        'vtpass.com/api/balance',
        (u) => (u.includes('sandbox.') ? ok({ code: 1, contents: { balance: 50 } }) : denied()),
      ],
    ]);
    let r = await a.put(W('/commerce/utility/provider')).send({ ...keys, sandbox: false });
    expect(r.status).toBe(422);
    expect(r.body.error.message).toMatch(/sandbox \(test\) VTpass keys/);
    // Refused everywhere: the steps (authentication type, regenerate the pair, all three keys).
    fakeVtpass([['/balance', denied]]);
    r = await a.put(W('/commerce/utility/provider')).send({ ...keys, sandbox: false });
    expect(r.status).toBe(422);
    expect(r.body.error.message).toMatch(/API Authentication Type to “API Keys” \(or “All”\)/);
    expect(r.body.error.message).toMatch(/generate a new public and secret key/);
    // Live answers 200 with another refusal code (023/027): show VTpass's real reason + code.
    fakeVtpass([
      ['/balance', () => ok({ code: '023', message: 'API ACCESS NOT ENABLE FOR USER' })],
    ]);
    r = await a.put(W('/commerce/utility/provider')).send({ ...keys, sandbox: false });
    expect(r.status).toBe(422);
    expect(r.body.error.message).toMatch(/activate API access/);
    expect(r.body.error.message).toMatch(/VTpass code 023/);
    // 027 (IP not whitelisted): name the IPv4 address VTpass sees and the mode.
    const { clearEgressCache } = await import('../../src/lib/egress.js');
    clearEgressCache();
    fakeVtpass([
      ['/balance', () => ok({ code: '027', response_description: 'IP NOT WHITELISTED' })],
      ['api.ipify.org', () => ok({ ip: '203.0.113.7' })],
      ['api6.ipify.org', () => ok({ ip: '2001:db8::7' })],
    ]);
    r = await a.put(W('/commerce/utility/provider')).send({ ...keys, sandbox: false });
    expect(r.status).toBe(422);
    expect(r.body.error.message).toMatch(/your live VTpass account \(VTpass code 027\)/);
    // VTpass calls go out over IPv4 only (D-147): only the IPv4 address matters.
    expect(r.body.error.message).toMatch(/from 203\.0\.113\.7 \(IPv4\)/);
    expect(r.body.error.message).not.toMatch(/2001:db8/);
    clearEgressCache();
    fakeVtpass([['/balance', () => ok({ code: '029', message: 'SOMETHING ELSE' })]]);
    r = await a.put(W('/commerce/utility/provider')).send({ ...keys, sandbox: false });
    expect(r.body.error.message).toMatch(/SOMETHING ELSE \(VTpass code 029\)/);

    // The driver, call by call.
    const { vtpassDriver } = await import('../../src/adapters/utilities/vtpass.js');
    const driver = vtpassDriver(keys, { baseUrl: 'https://sandbox.vtpass.com/api' });
    const replies = [];
    const calls = fakeVtpass([['/pay', () => ok(replies.shift())]]);
    const buy = (extra) =>
      driver.purchase({
        requestId: '202612140900abc',
        serviceId: 'mtn',
        service: 'airtime',
        account: '08011111111',
        amount: 20000,
        phone: '08099999999',
        ...extra,
      });
    // Airtime: the number to top up goes in `phone` (the buyer's chat number must not get it).
    replies.push({ code: '000', content: { transactions: { status: 'delivered' } } });
    expect((await buy()).status).toBe('delivered');
    expect(calls[0].body).toMatchObject({ serviceID: 'mtn', phone: '08011111111', amount: 200 });
    expect(calls[0].headers).toMatchObject({
      'api-key': keys.apiKey,
      'secret-key': keys.secretKey,
    });
    // Data: recipient in billersCode, the customer's number in phone.
    replies.push({ code: '000', content: { transactions: { status: 'delivered' } } });
    await buy({ serviceId: 'mtn-data', service: 'data', variationCode: 'mtn-10mb-100' });
    expect(calls[1].body).toMatchObject({
      billersCode: '08011111111',
      phone: '08099999999',
      variation_code: 'mtn-10mb-100',
    });
    // Codes: low wallet fails with a clear reason; anything unexpected is re-checked, never failed.
    replies.push({ code: '018', response_description: 'LOW WALLET BALANCE' });
    expect(await buy()).toMatchObject({
      status: 'failed',
      message: /wallet balance is too low/,
      accountProblem: true,
    });
    replies.push({ code: '099' });
    expect((await buy()).status).toBe('pending');
    replies.push({ code: '777', response_description: 'SOMETHING NEW' });
    expect((await buy()).status).toBe('pending');
    replies.push({ code: '000', content: { transactions: { status: 'reversed' } } });
    expect((await buy()).status).toBe('failed');

    // Keys revoked after connecting: the paid order fails at once (nothing was bought), the team
    // is told, and the dashboard shows why, instead of re-checking for minutes.
    fakeVtpass([
      ['/balance', () => ok({ code: 1, contents: { balance: 900 } })],
      ['/pay', denied],
    ]);
    expect(
      (await a.put(W('/commerce/utility/provider')).send({ ...keys, sandbox: true })).status,
    ).toBe(200);
    const airtime = await product({
      name: 'MTN airtime',
      utility: { service: 'airtime', amountMode: 'fixed', delivery: 'auto', serviceId: 'mtn' },
      price: 50000,
    });
    const cart = (await pub.post(S('/api/cart'))).body.token;
    const added = await pub
      .post(S(`/api/cart/${cart}/items`))
      .send({ productId: airtime.id, qty: 1, inputs: { account: '08031112222' } });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const out = await pub
      .post(S(`/api/cart/${cart}/checkout`))
      .send({ name: 'Ada', phone: '08035550000', fulfilment: 'pickup' });
    await payDemo(out.body.redirect);
    await runJobs(1);
    const order = await db('orders').orderBy('id', 'desc').first();
    const line = await db('order_items').where({ order_id: order.id }).first();
    expect(line.fulfil_status).toBe('failed');
    const delivery = typeof line.delivery === 'string' ? JSON.parse(line.delivery) : line.delivery;
    expect(delivery.error).toMatch(/rejected the API keys/);
    expect(delivery.retrying).toBe(true);
    const status = (await a.get(W('/commerce/utility'))).body.provider;
    expect(status.lastError).toMatch(/rejected the API keys/);
    // The owner fixes the keys: the automatic retry buys it with a new request, no tap needed (D-170).
    fakeVtpass([
      ['/balance', () => ok({ code: 1, contents: { balance: 900 } })],
      ['/pay', () => ok({ code: '000', content: { transactions: { status: 'delivered' } } })],
    ]);
    const retry = await db('jobs')
      .where({ name: 'commerce.utility.autoretry', status: 'pending' })
      .orderBy('id', 'desc')
      .first();
    expect(retry).toBeTruthy();
    await db('jobs')
      .where({ id: retry.id })
      .update({ run_at: new Date(Date.now() - 1000) });
    await runJobs(2);
    const done = await db('order_items').where({ id: line.id }).first();
    expect(done.fulfil_status).toBe('delivered');
    expect(done.fulfil_ref).not.toBe(line.fulfil_ref);
  });

  it('delivers automatically through the connected VTpass account (data plans, pending re-check)', async () => {
    const calls = fakeVtpass([
      ['/balance', () => ok({ code: 1, contents: { balance: 25000 } })],
      [
        '/service-variations',
        () =>
          ok({
            content: {
              variations: [
                { variation_code: 'mtn-10mb-100', name: 'N100 100MB', variation_amount: '100.00' },
                { variation_code: 'mtn-1gb', name: '1GB 30 days', variation_amount: '1000.00' },
              ],
            },
          }),
      ],
      [
        '/pay',
        () =>
          ok({
            code: '000',
            content: { transactions: { status: 'pending', transactionId: 'T1' } },
          }),
      ],
      [
        '/requery',
        () =>
          ok({
            code: '000',
            content: { transactions: { status: 'delivered', transactionId: 'T1' } },
            response_description: 'TRANSACTION SUCCESSFUL',
          }),
      ],
    ]);
    const bad = await a.put(W('/commerce/utility/provider')).send({ apiKey: 'short' });
    expect(bad.status).toBe(422);
    const conn = await a.put(W('/commerce/utility/provider')).send({
      apiKey: 'api-key-123456',
      publicKey: 'PK_123456789',
      secretKey: 'SK_123456789',
      sandbox: true,
    });
    expect(conn.status, JSON.stringify(conn.body)).toBe(200);
    expect(conn.body.provider).toMatchObject({ connected: true, sandbox: true, balance: 25000 });
    expect(calls[0].url).toBe('https://sandbox.vtpass.com/api/balance');
    expect(calls[0].headers).toMatchObject({
      'api-key': 'api-key-123456',
      'public-key': 'PK_123456789',
    });
    const row = await db('integrations')
      .where({ workspace_id: owner.ws.id, provider: 'vtpass' })
      .first();
    expect(String(row.credentials_enc)).not.toContain('SK_123456789');

    const plans = (await a.get(W('/commerce/utility/plans?serviceId=mtn-data'))).body.plans;
    expect(plans[1]).toEqual({ code: 'mtn-1gb', name: '1GB 30 days', amount: 100000 });
    const data = await product({
      name: 'MTN data',
      price: 100000,
      options: [{ name: 'Plan', values: ['1GB 30 days'] }],
      variants: [{ name: '1GB 30 days', sku: 'mtn-1gb', price: 100000 }],
      utility: { service: 'data', amountMode: 'fixed', delivery: 'auto', serviceId: 'mtn-data' },
    });

    // Hosted shop: the customer enters the phone number on the product.
    const cart = (await pub.post(S('/api/cart'))).body.token;
    const invalid = await pub.post(S(`/api/cart/${cart}/items`)).send({
      productId: data.id,
      variantId: data.variants[0].id,
      qty: 1,
      inputs: { account: '12' },
    });
    expect(invalid.body.error.details.fields.account).toMatch(/phone number/);
    const added = await pub.post(S(`/api/cart/${cart}/items`)).send({
      productId: data.id,
      variantId: data.variants[0].id,
      qty: 1,
      inputs: { account: '+2348031112222' },
    });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(added.body.lines[0].name).toBe('MTN data (1GB 30 days) · Phone number 08031112222');
    const out = await pub
      .post(S(`/api/cart/${cart}/checkout`))
      .send({ name: 'Ada', phone: '08031112222', fulfilment: 'pickup', payOnDelivery: true });
    expect(out.body.redirect).toMatch(/\/pay\/demo\//); // never pay-on-delivery
    await payDemo(out.body.redirect);
    await runJobs(1);
    const pay = calls.find((c) => c.url.endsWith('/pay'));
    expect(pay.headers).toMatchObject({
      'api-key': 'api-key-123456',
      'secret-key': 'SK_123456789',
    });
    expect(pay.body).toMatchObject({
      serviceID: 'mtn-data',
      billersCode: '08031112222',
      variation_code: 'mtn-1gb',
      amount: 1000,
    });
    const order = await db('orders').orderBy('id', 'desc').first();
    let line = await db('order_items').where({ order_id: order.id }).first();
    expect(line.fulfil_status).toBe('processing');
    await runJobs(1);
    expect(calls.find((c) => c.url.endsWith('/requery')).body.request_id).toBe(pay.body.request_id);
    line = await db('order_items').where({ order_id: order.id }).first();
    expect(line.fulfil_status).toBe('delivered');
    expect((await db('orders').where({ id: order.id }).first()).status).toBe('completed');
  });

  it('a wrong meter or a failing step never ends in "Something went wrong"', async () => {
    fakeVtpass([
      ['/balance', () => ok({ code: 1, contents: { balance: 100 } })],
      ['/merchant-verify', () => Promise.reject(new Error('socket hang up'))],
    ]);
    await a.put(W('/commerce/utility/provider')).send({
      apiKey: 'api-key-123456',
      publicKey: 'PK_123456789',
      secretKey: 'SK_123456789',
    });
    const pr = await product({
      name: 'Ikeja Electric (IKEDC) token',
      utility: {
        service: 'electricity',
        serviceId: 'ikeja-electric',
        meterType: 'ask',
        amountMode: 'custom',
        min: 100000,
        max: 10000000,
        delivery: 'auto',
      },
    });
    const { send, conv } = await widget();
    await send('Ikeja Electric (IKEDC) token', `shop:util:${pr.id}`);
    expect((await send('123456789099')).text).toMatch(/prepaid or postpaid/);
    // VTpass can't be reached: carry on without the owner's name instead of failing.
    expect((await send('prepaid')).text).toMatch(/amount/i);

    // Anything else that breaks mid-purchase: a clear next step, purchase kept open.
    const ws = await db('workspaces').where({ id: owner.ws.id }).first();
    const fresh = await db('conversations').where({ id: conv.id }).first();
    const replies = [];
    let fail = true;
    const reply = async (channel, text, extra) => {
      if (fail) {
        fail = false;
        throw new Error('boom');
      }
      replies.push({ text, extra });
      return { text };
    };
    await utilityChat({ ws, conv: fresh, id: null, text: 'abc', channel: 'widget', reply });
    expect(replies[0].text).toMatch(/couldn’t finish that step just now.*type cancel/);
    expect(replies[0].extra.buttons[0].id).toBe('shop:ucancel');
    expect((await send('5000')).text).toContain('Please confirm');
  });

  it('checks the meter owner before payment and hands failures to the team', async () => {
    fakeVtpass([
      ['/balance', () => ok({ code: 1, contents: { balance: 100 } })],
      [
        '/merchant-verify',
        (u, body) =>
          ok(
            body.billersCode === '11111111111'
              ? { code: '000', content: { error: 'This meter is not valid' } }
              : { code: '000', content: { Customer_Name: 'ADA OBI', Address: '1 Allen Ave' } },
          ),
      ],
      [
        '/pay',
        () =>
          ok({
            code: '016',
            content: { transactions: { status: 'failed' } },
            response_description: 'TRANSACTION FAILED',
          }),
      ],
    ]);
    await a.put(W('/commerce/utility/provider')).send({
      apiKey: 'api-key-123456',
      publicKey: 'PK_123456789',
      secretKey: 'SK_123456789',
    });
    await product({
      name: 'Eko Electric prepaid',
      utility: { service: 'electricity', delivery: 'auto', serviceId: 'eko-electric', min: 50000 },
    });
    const { send, conv } = await widget();
    await send('buy eko token');
    const wrong = await send('11111111111');
    expect(wrong.text).toMatch(/couldn’t find meter number 11111111111/);
    await send('22222222222');
    const confirm = await send('2000');
    expect(confirm.text).toContain('Name on it: ADA OBI');
    const payNow = await send('yes');
    expect(payNow.link.url).toMatch(/\/pay\/demo\//);
    await payDemo(payNow.link.url);
    await runJobs(1);
    const order = await db('orders').where({ conversation_id: conv.id }).first();
    const line = await db('order_items').where({ order_id: order.id }).first();
    expect(line.fulfil_status).toBe('failed');
    expect((await db('orders').where({ id: order.id }).first()).status).toBe('paid');
    const msgs = await db('messages').where({ conversation_id: conv.id }).orderBy('id');
    expect(msgs.at(-1).body).toMatch(/taking a little longer than usual/);

    // The team retries after topping up; the provider now delivers.
    fakeVtpass([
      [
        '/pay',
        () =>
          ok({
            code: '000',
            content: { transactions: { status: 'delivered', transactionId: 'T9' } },
            purchased_code: 'Token : 5555 6666 7777 8888 9999',
            units: '79.6',
          }),
      ],
    ]);
    const r = await a.post(W(`/orders/${order.public_id}/lines/${line.id}/retry`));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.order.items[0].delivery).toMatchObject({
      token: '5555 6666 7777 8888 9999',
      units: '79.6',
      by: 'auto',
    });
    expect(r.body.order.status).toBe('completed');
  });

  it('fills the catalogue from the connected VTpass account: review, edit, add, no duplicates (D-111)', async () => {
    fakeVtpass([
      ['/balance', () => ok({ code: 1, contents: { balance: 9000 } })],
      ['serviceID=gotv', () => ok({ response_description: 'error', content: { errors: 'down' } })],
      [
        '/service-variations',
        (u) =>
          ok({
            content: {
              variations: [
                {
                  variation_code: `${u.split('=').pop()}-a`,
                  name: 'Plan A',
                  variation_amount: '500.00',
                },
                {
                  variation_code: `${u.split('=').pop()}-b`,
                  name: 'Plan B',
                  variation_amount: '1500.00',
                },
              ],
            },
          }),
      ],
    ]);
    // Without a provider (Demo Mode) the sample plans are offered.
    const demo = await a.get(W('/commerce/utility/suggestions'));
    expect(demo.status, JSON.stringify(demo.body)).toBe(200);
    expect(demo.body.provider).toBe('demo');

    await a.put(W('/commerce/utility/provider')).send({
      apiKey: 'api-key-123456',
      publicKey: 'PK_123456789',
      secretKey: 'SK_123456789',
    });
    await product({
      name: 'My MTN airtime',
      utility: { service: 'airtime', serviceId: 'mtn', amountMode: 'custom', delivery: 'auto' },
    });
    const s = await a.get(W('/commerce/utility/suggestions'));
    expect(s.status).toBe(200);
    expect(s.body.provider).toBe('vtpass');
    const items = Object.fromEntries(s.body.groups.flatMap((g) => g.items).map((i) => [i.key, i]));
    expect(items['ikeja-electric']).toMatchObject({
      selected: true,
      utility: { service: 'electricity', meterType: 'ask', amountMode: 'custom', delivery: 'auto' },
    });
    expect(items.mtn).toMatchObject({ selected: false, existing: { name: 'My MTN airtime' } });
    expect(items['mtn-data'].variants).toEqual([
      { name: 'Plan A', price: 50000, sku: 'mtn-data-a' },
      { name: 'Plan B', price: 150000, sku: 'mtn-data-b' },
    ]);
    expect(items.gotv.selected).toBe(false);
    expect(items.gotv.error).toBeTruthy();

    const LONG_PLAN = 'MTN N5,000 20GB + 2GB YouTube Night + 200MB Social - Monthly (30 days)';
    expect(LONG_PLAN.length).toBeGreaterThan(60);
    const add = await a.post(W('/commerce/utility/import')).send({
      items: [
        {
          ...items['ikeja-electric'],
          name: 'IKEDC prepaid token',
          utility: { ...items['ikeja-electric'].utility, fee: 5000 },
        },
        // Real VTpass plan names can run past 60 characters.
        { ...items['mtn-data'], variants: [{ name: LONG_PLAN, price: 160000, sku: 'mtn-data-b' }] },
        { ...items.mtn },
      ],
    });
    expect(add.status, JSON.stringify(add.body)).toBe(201);
    expect(add.body.created.map((c) => c.name)).toEqual(['IKEDC prepaid token', 'MTN data bundle']);
    expect(add.body.failed).toEqual([
      expect.objectContaining({ key: 'mtn', message: 'Already in your products' }),
    ]);
    const data = await a.get(W(`/products/${add.body.created[1].id}`));
    expect(data.body.product).toMatchObject({ kind: 'utility', price: 160000 });
    expect(data.body.product.variants).toEqual([
      expect.objectContaining({ name: LONG_PLAN, price: 160000, sku: 'mtn-data-b' }),
    ]);
    const again = await a.get(W('/commerce/utility/suggestions'));
    const ikedc = again.body.groups[0].items.find((i) => i.key === 'ikeja-electric');
    expect(ikedc).toMatchObject({ selected: false, existing: { name: 'IKEDC prepaid token' } });
  });
});
