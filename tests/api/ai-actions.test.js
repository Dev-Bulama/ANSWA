/** D-144: custom AI actions — the assistant calls the business's own API while answering. */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db } from '../helpers/index.js';
import { setActionFetcher, buildRequest, toolName } from '../../src/modules/ai/actions.js';
import { respond } from '../../src/modules/ai/chat.service.js';
import { mockToolCall } from '../../src/adapters/ai/mock.js';
import { openaiDriver } from '../../src/adapters/ai/openai.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { newPublicId } from '../../src/lib/ids.js';

function fakeApi(handler) {
  const calls = [];
  setActionFetcher(async (url, init = {}) => {
    calls.push({ url, ...init });
    const { status = 200, body } = await handler(url, init);
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    return { status, text: () => text };
  });
  return calls;
}

describe('custom AI actions', () => {
  let owner;
  let a;
  let bot;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;

  beforeAll(async () => {
    owner = await makeUser({ name: 'Action Shop', plan: 'pro' });
    a = await loginAs(owner);
    const id = (await a.post(W('/bots')).send({ name: 'Shop Bot' })).body.bot.id;
    bot = await db('bots').where({ public_id: id }).first();
  });
  afterEach(() => {
    setActionFetcher(null);
    setProviderFetch(null);
  });

  it('validates the address and keeps the secret header hidden', async () => {
    let r = await a.post(W('/ai-actions')).send({
      title: 'Check order status',
      description: 'Look up where a customer’s order is.',
      url: 'http://shop.example.org/api/orders/{order_number}',
      params: [{ key: 'order_number', description: 'The order number' }],
    });
    expect(r.status).toBe(422);
    r = await a.post(W('/ai-actions')).send({
      title: 'Check order status',
      description: 'Look up where a customer’s order is.',
      url: 'https://shop.example.org/api/orders/{order_id}',
      params: [{ key: 'order_number' }],
    });
    expect(r.status).toBe(422);
    expect(r.body.error.message).toMatch(/order_id/);

    r = await a.post(W('/ai-actions')).send({
      title: 'Check order status',
      description: 'Look up where a customer’s order is, using the order number.',
      url: 'https://shop.example.org/api/orders/{order_number}?phone={contact.phone}',
      params: [{ key: 'order_number', description: 'The order number, like ORD-123' }],
      headerName: 'X-Api-Key',
      headerValue: 'sk_secret_123',
      replyHint: 'Give the status and the delivery date.',
    });
    expect(r.status).toBe(201);
    expect(r.body.action).toMatchObject({
      name: 'check_order_status',
      headerName: 'X-Api-Key',
      headerSet: true,
      method: 'GET',
    });
    expect(JSON.stringify(r.body)).not.toContain('sk_secret_123');
    expect(toolName('Check stock!')).toBe('check_stock');
  });

  it('fills contact details itself and sends the secret header', async () => {
    const row = await db('ai_actions').where({ workspace_id: owner.ws.id }).first();
    const req = buildRequest(row, { order_number: 'ORD 7' }, { phone_e164: '+2348031234567' });
    expect(req.url).toBe('https://shop.example.org/api/orders/ORD%207?phone=%2B2348031234567');
    expect(req.headers['X-Api-Key']).toBe('sk_secret_123');
    expect(() => buildRequest(row, {}, null)).toThrow(/order_number/);
  });

  it('tests an action from the dashboard and logs the run', async () => {
    const calls = fakeApi(() => ({ body: { status: 'Out for delivery', eta: 'Today 4pm' } }));
    const id = (await a.get(W('/ai-actions'))).body.actions[0].id;
    const r = await a.post(W(`/ai-actions/${id}/test`)).send({ input: { order_number: 'ORD-55' } });
    expect(r.body).toMatchObject({ ok: true });
    expect(r.body.output).toContain('Out for delivery');
    expect(calls[0].url).toContain('/orders/ORD-55');
    const runs = (await a.get(W(`/ai-actions/${id}/runs`))).body.runs;
    expect(runs[0]).toMatchObject({ ok: true, status: 200, channel: 'test' });
  });

  it('lets the assistant call the action in a chat (demo model)', async () => {
    const calls = fakeApi(() => ({ body: { status: 'Shipped', courier: 'GIG' } }));
    const contactId = (
      await db('contacts').insert({
        public_id: newPublicId(),
        workspace_id: owner.ws.id,
        name: 'Ada',
        phone_e164: '+2348000000001',
      })
    )[0];
    const ws = await db('workspaces').where({ id: owner.ws.id }).first();
    const r = await respond({
      workspace: ws,
      bot,
      message: 'What is the status of my order ORD-991?',
      channel: 'widget',
      contactId,
    });
    expect(r.actions).toEqual(['check_order_status']);
    expect(r.answer).toMatch(/Shipped/);
    expect(calls[0].url).toBe('https://shop.example.org/api/orders/ORD-991?phone=%2B2348000000001');

    // A failing API: the assistant is told, nothing crashes.
    fakeApi(() => ({ status: 500, body: 'boom' }));
    const r2 = await respond({
      workspace: ws,
      bot,
      message: 'Order status for ORD-992 please',
      channel: 'widget',
    });
    expect(r2.answer).toMatch(/couldn’t check/);
    const list = (await a.get(W('/ai-actions'))).body.actions[0];
    expect(list.stats.failures).toBe(1);

    // Turned off: not offered to the model.
    await a.patch(W(`/ai-actions/${list.id}`)).send({ enabled: false });
    const r3 = await respond({ workspace: ws, bot, message: 'Status of order ORD-993?' });
    expect(r3.actions).toEqual([]);
  });

  it('demo tool picking needs a match and the required details', () => {
    const tools = [
      {
        name: 'check_order_status',
        description: 'Look up an order status by order number',
        parameters: { properties: { order_number: {} }, required: ['order_number'] },
      },
    ];
    expect(mockToolCall('order status ORD-1', tools)?.input).toEqual({ order_number: 'ORD-1' });
    expect(mockToolCall('what is the order status?', tools)).toBeNull();
    expect(mockToolCall('opening hours?', tools)).toBeNull();
  });

  it('OpenAI driver streams tool calls and builds the follow-up', async () => {
    const sse = [
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_1',
                  function: { name: 'check_order_status', arguments: '{"order_' },
                },
              ],
            },
          },
        ],
      },
      {
        choices: [
          {
            delta: { tool_calls: [{ index: 0, function: { arguments: 'number":"A1"}' } }] },
            finish_reason: 'tool_calls',
          },
        ],
      },
      { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } },
    ]
      .map((e) => `data: ${JSON.stringify(e)}\n\n`)
      .join('');
    let sent;
    setProviderFetch(async (url, init) => {
      sent = JSON.parse(init.body);
      return new Response(`${sse}data: [DONE]\n\n`, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    const d = openaiDriver({ apiKey: 'k' });
    const r = await d.chat({
      model: 'm',
      system: 's',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [{ name: 'check_order_status', description: 'd', parameters: { type: 'object' } }],
    });
    expect(sent.tools[0].function.name).toBe('check_order_status');
    expect(r.toolCalls).toEqual([
      { id: 'call_1', name: 'check_order_status', input: { order_number: 'A1' } },
    ]);
    const follow = d.toolFollowUp(r, ['{"status":"ok"}']);
    expect(follow[0].tool_calls[0].id).toBe('call_1');
    expect(follow[1]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: '{"status":"ok"}' });
  });
});
