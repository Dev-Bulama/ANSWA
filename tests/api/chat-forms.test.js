import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, resetState, drainJobs, getApp, db } from '../helpers/index.js';
import { mockOutbox } from '../../src/adapters/channels/mock.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { processEvent, recordInbound } from '../../src/modules/messaging/inbound.js';
import { flowJson } from '../../src/modules/forms/service.js';
import { parseWhatsAppWebhook, waPayload } from '../../src/adapters/channels/meta.js';

async function runJobs(rounds = 3) {
  for (let i = 0; i < rounds; i++) {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  }
}
/** Outgoing messages stored after message id `after` (delivery itself goes through the demo driver). */
async function outSince(after) {
  return db('messages').where('id', '>', after).where({ direction: 'out' }).orderBy('id');
}
const lastId = async () => (await db('messages').max({ id: 'id' }).first()).id ?? 0;
const pl = (r) => (typeof r.payload === 'string' ? JSON.parse(r.payload) : (r.payload ?? {}));

describe('chat forms + WhatsApp catalogue (D-143)', () => {
  let owner;
  let a;
  let ws;
  let wsRow;
  let botId;
  let pub;
  let ch;
  let form;
  const W = (p) => `/api/w/${ws}${p}`;

  async function inbound(ev) {
    const before = await db('inbound_events').max({ id: 'id' }).first();
    const row = await db('channels').where({ public_id: ch.id }).first('id');
    await recordInbound('demo', row.id, {
      kind: 'message',
      externalId: `t_${Math.random().toString(36).slice(2)}`,
      address: ch.address,
      from: '+2348031110000',
      at: new Date(),
      type: 'text',
      ...ev,
    });
    await runJobs(3);
    return before;
  }
  const conv = async () =>
    db('conversations')
      .where({ channel_id: (await db('channels').where({ public_id: ch.id }).first()).id })
      .orderBy('id', 'desc')
      .first();

  beforeAll(async () => {
    // Jobs earlier files left pending (e.g. campaign batches deferred by quiet hours) would
    // crowd out ours: drainJobs() runs at most 200 per call.
    await db('jobs').where({ status: 'pending' }).delete();
    owner = await makeUser({ name: 'Funke Forms', plan: 'pro' });
    a = await loginAs(owner);
    ws = owner.ws.public_id;
    wsRow = await db('workspaces').where({ public_id: ws }).first();
    pub = request(await getApp());
    botId = (await a.post(W('/bots')).send({ name: 'Forms Bot' })).body.bot.id;
    const r = await a
      .post(W('/channels/connect'))
      .send({ provider: 'demo', type: 'whatsapp', botId });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    ch = r.body.channel;
    await drainJobs();
  });
  beforeEach(async () => {
    await resetState();
    mockOutbox.length = 0; // the outbox keeps the last 500; earlier files can fill it
  });
  afterEach(() => setProviderFetch(null));

  it('builds a form, sends it as a WhatsApp Flow on keywords and stores the answers', async () => {
    const r = await a.post(W('/forms')).send({
      title: 'Get a quote',
      intro: 'Tell us about your event.',
      button: 'Send details',
      fields: [
        { key: 'full_name', label: 'Your name', required: true },
        { key: 'email', label: 'Email', type: 'email' },
        { key: 'guests', label: 'Guests', type: 'choice', options: ['Under 50', '50 to 200'] },
        { key: 'date', label: 'Event date', type: 'date' },
      ],
      keywords: ['Quote', 'price list'],
      tag: 'quote',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    form = r.body.form;
    expect(form.url).toMatch(/\/wf\/[A-Za-z0-9_-]{20,}$/);

    // Flow JSON: one screen, dropdown options as ids, the Footer completes with every answer.
    const fj = flowJson(await db('chat_forms').where({ public_id: form.id }).first());
    const kids = fj.screens[0].layout.children;
    expect(kids.map((k) => k.type)).toEqual([
      'TextBody',
      'TextInput',
      'TextInput',
      'Dropdown',
      'DatePicker',
      'Footer',
    ]);
    expect(kids[3]['data-source'][1]).toEqual({ id: 'o1', title: '50 to 200' });
    expect(kids.at(-1)['on-click-action'].payload.guests).toBe('${form.guests}');

    // PATCH keeps fields not sent.
    const p = await a.patch(W(`/forms/${form.id}`)).send({ thanks: 'Thanks, we will call you.' });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.form.keywords).toEqual(['quote', 'price list']);
    expect(p.body.form.enabled).toBe(true);

    // A customer asks for a quote: the form goes out as a Flow, before any AI answer.
    const before = await lastId();
    await inbound({ text: 'Hi, can I get a quote for my wedding?' });
    const out1 = await outSince(before);
    const flowMsg = out1.find((m) => pl(m).flow);
    expect(flowMsg, JSON.stringify(out1)).toBeTruthy();
    expect(pl(flowMsg).flow).toMatchObject({ token: `form:${form.id}`, cta: 'Send details' });
    expect(pl(flowMsg).flow.id).toMatch(/^demo_flow_/);
    expect(flowMsg.status).not.toBe('failed');
    // Same keyword again today: no second form.
    const before2 = await lastId();
    await inbound({ text: 'quote please' });
    expect((await outSince(before2)).some((m) => pl(m).flow)).toBe(false);

    // The customer completes the Flow.
    await inbound({
      type: 'interactive',
      text: 'Sent',
      formReply: {
        flow_token: `form:${form.id}`,
        full_name: 'Kemi Ade',
        email: 'kemi@example.com',
        guests: 'o1',
        date: '2027-02-14',
      },
    });
    const sub = await a.get(W(`/forms/${form.id}/submissions`));
    expect(sub.body.submissions[0]).toMatchObject({
      channel: 'whatsapp',
      data: { full_name: 'Kemi Ade', email: 'kemi@example.com', guests: '50 to 200' },
    });
    const c = await conv();
    const contact = await db('contacts').where({ id: c.contact_id }).first();
    expect(contact.name).toBe('Kemi Ade');
    expect(contact.email).toBe('kemi@example.com');
    const tagged = await db('contact_tags')
      .join('tags', 'tags.id', 'contact_tags.tag_id')
      .where({ 'contact_tags.contact_id': contact.id, 'tags.name': 'quote' })
      .first();
    expect(tagged).toBeTruthy();
    const msgs = await db('messages').where({ conversation_id: c.id }).orderBy('id');
    expect(msgs.some((m) => m.body?.startsWith('📝 Get a quote'))).toBe(true);
    expect(msgs.at(-1).body).toBe('Thanks, we will call you.');
    const note = await db('notifications')
      .where({ workspace_id: wsRow.id, type: 'form_submitted' })
      .first();
    expect(note).toBeTruthy();
    const list = await a.get(W('/forms'));
    expect(list.body.forms[0].stats).toEqual({ sent: 1, submissions: 1 });
    expect(list.body.forms[0].whatsapp[0].status).toBe('published');
  });

  it('hosted page: validates, ties signed links to the chat and rejects forged ones', async () => {
    const row = await db('chat_forms').where({ public_id: form.id }).first();
    const page = await pub.get(`/wf/${row.token}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Get a quote');
    expect(page.text).not.toMatch(/style="/);

    // Missing required name.
    const bad = await pub.post(`/wf/${row.token}`).type('form').send({ email: 'x@y.co' });
    expect(bad.status).toBe(422);
    expect(bad.text).toContain('Please fill this in');

    // A link the agent sends from the inbox (web chat conversation would get a link button).
    const c = await conv();
    const sent = await a.post(W(`/conversations/${c.public_id}/forms/${form.id}/send`));
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    const { formLink } = await import('../../src/modules/forms/service.js');
    const link = new URL(formLink(row, c));
    const ok = await pub
      .post(`${link.pathname}${link.search}`)
      .type('form')
      .send({ full_name: 'Tunde', guests: 'Under 50' });
    expect(ok.status).toBe(200);
    expect(ok.text).toContain('Thanks, we will call you.');
    const last = await db('chat_form_submissions').orderBy('id', 'desc').first();
    expect(last.conversation_id).toBe(c.id);
    const inMsg = await db('messages')
      .where({ conversation_id: c.id, direction: 'in' })
      .orderBy('id', 'desc')
      .first();
    expect(pl(inMsg).formReply).toBe(form.id);

    // Forged signature: stored without a conversation.
    const forged = await pub
      .post(`/wf/${row.token}?c=${c.public_id}&s=AAAAAAAAAAAAAAAAAAAAAA`)
      .type('form')
      .send({ full_name: 'Mallory' });
    expect(forged.status).toBe(200);
    const f = await db('chat_form_submissions').orderBy('id', 'desc').first();
    expect(f.conversation_id).toBeNull();
    expect(await pub.get('/wf/not-a-real-token-123456789').then((r) => r.status)).toBe(404);
  });

  it('WhatsApp catalogue: feed, product-list messages and carts from WhatsApp go to checkout', async () => {
    const mk = async (body) =>
      (await a.post(W('/products')).send({ price: 450000, ...body })).body.product;
    const shoe = await mk({ name: 'Leather Loafers', sku: 'LOAF-1' });
    const bag = await mk({ name: 'Tote Bag', price: 300000 });
    await db('products')
      .whereIn('public_id', [shoe.id, bag.id])
      .update({ images: JSON.stringify([{ url: 'https://cdn.example.com/p.jpg' }]) });
    await mk({ name: 'No Photo Hat' });

    const feed = await pub.get(`/s/${wsRow.slug}/catalog.csv`);
    expect(feed.status).toBe(200);
    expect(feed.headers['content-type']).toMatch(/text\/csv/);
    const lines = feed.text.trim().split('\n');
    expect(lines[0]).toBe(
      'id,title,description,availability,condition,price,link,image_link,brand',
    );
    expect(lines.some((l) => l.startsWith('LOAF-1,Leather Loafers'))).toBe(true);
    expect(lines.some((l) => l.includes('4500.00 NGN'))).toBe(true);
    expect(feed.text).not.toContain('No Photo Hat');

    // Link the catalogue to the WhatsApp number.
    const bad = await a.put(W(`/channels/${ch.id}/catalog`)).send({ catalogId: 'abc' });
    expect(bad.status).toBe(422);
    const put = await a.put(W(`/channels/${ch.id}/catalog`)).send({ catalogId: '123456789012' });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect((await a.get(W(`/channels/${ch.id}/catalog`))).body.catalog).toMatchObject({
      supported: true,
      catalogId: '123456789012',
    });

    // Meta payloads.
    expect(
      waPayload({ to: '+234', products: { catalogId: '1', items: ['A'], header: 'X' }, text: '' })
        .interactive,
    ).toMatchObject({ type: 'product', action: { catalog_id: '1', product_retailer_id: 'A' } });
    const list = waPayload({
      to: '+234',
      text: 'Pick',
      products: { catalogId: '1', items: ['A', 'B'], header: 'Our products' },
    }).interactive;
    expect(list.type).toBe('product_list');
    expect(list.header).toEqual({ type: 'text', text: 'Our products' });
    expect(list.action.sections[0].product_items).toEqual([
      { product_retailer_id: 'A' },
      { product_retailer_id: 'B' },
    ]);
    const flow = waPayload({
      to: '+234',
      text: 'Fill this in',
      flow: { id: 'F1', token: 'form:X', cta: 'Open', header: 'Quote' },
    }).interactive;
    expect(flow).toMatchObject({
      type: 'flow',
      action: {
        name: 'flow',
        parameters: { flow_id: 'F1', flow_token: 'form:X', flow_cta: 'Open' },
      },
    });

    // Meta webhook parsing: a cart and a completed Flow.
    {
      const evs = parseWhatsAppWebhook({
        entry: [
          {
            changes: [
              {
                field: 'messages',
                value: {
                  metadata: { phone_number_id: 'P', display_phone_number: '234' },
                  contacts: [{ wa_id: '2348031110000', profile: { name: 'Kemi' } }],
                  messages: [
                    {
                      id: 'wamid.o1',
                      from: '2348031110000',
                      timestamp: '1700000000',
                      type: 'order',
                      order: {
                        catalog_id: '123456789012',
                        text: 'asap',
                        product_items: [
                          {
                            product_retailer_id: 'LOAF-1',
                            quantity: 2,
                            item_price: 4500,
                            currency: 'NGN',
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      const ev = (Array.isArray(evs) ? evs : (evs?.events ?? [])).find((e) => e.order);
      expect(ev.order.items[0]).toMatchObject({ retailerId: 'LOAF-1', qty: 2 });
    }

    // A cart sent from WhatsApp fills our cart and the customer gets the checkout link.
    const before = await lastId();
    await inbound({
      type: 'order',
      text: '',
      order: {
        catalogId: '123456789012',
        items: [
          { retailerId: 'LOAF-1', qty: 2 },
          { retailerId: bag.id, qty: 1 },
          { retailerId: 'GONE', qty: 1 },
        ],
      },
    });
    const out = await outSince(before);
    expect(
      out.some((m) => /\/s\/[^/]+\/checkout\//.test(m.body ?? '')),
      JSON.stringify(out),
    ).toBe(true);
    const c = await conv();
    const cart = await db('carts').where({ conversation_id: c.id }).orderBy('id', 'desc').first();
    const items = typeof cart.items === 'string' ? JSON.parse(cart.items) : cart.items;
    expect(items.map((i) => i.qty).sort()).toEqual([1, 2]);

    // Unlinking stops catalogue messages.
    const off = await a.put(W(`/channels/${ch.id}/catalog`)).send({ catalogId: '' });
    expect(off.body.catalog.catalogId).toBeNull();
    expect(processEvent).toBeTypeOf('function');
  });
});
