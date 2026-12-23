/** Bookings: "Fill in from my business info" drafts services and hours from the business's knowledge (D-190). */
import { afterAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db } from '../helpers/index.js';
import { newPublicId } from '../../src/lib/ids.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { setSecret } from '../../src/modules/platform/settings.service.js';
import { cleanHours, parseHours } from '../../src/modules/bookings/suggest.js';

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
const claudeReply = (text) =>
  sse([
    [
      'message_start',
      {
        type: 'message_start',
        message: {
          id: 'm1',
          type: 'message',
          role: 'assistant',
          model: 'claude-opus-5-5',
          content: [],
          stop_reason: null,
          usage: { input_tokens: 500, output_tokens: 1 },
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
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 80 } },
    ],
    ['message_stop', { type: 'message_stop' }],
  ]);

async function knowledge(owner, provider, facts) {
  const [botId] = await db('bots').insert({
    public_id: newPublicId(),
    workspace_id: owner.ws.id,
    name: 'Care bot',
    slug: `care-${newPublicId().toLowerCase()}`,
    provider,
    model: provider === 'anthropic' ? 'claude-opus-5-5' : 'mock',
  });
  for (const [question, answer] of facts)
    await db('kb_qa_pairs').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      bot_id: botId,
      question,
      answer,
      status: 'active',
    });
}

describe('booking services drafted from business knowledge (D-190)', () => {
  afterAll(async () => {
    setProviderFetch(null);
    await setSecret('ai.anthropic.apiKey', '');
  });

  it('reads opening hours from everyday wording', () => {
    expect(parseHours('Open Mon–Fri 8am–6pm, Sat 10am to 4pm, Sunday closed.')).toEqual({
      mon: [['08:00', '18:00']],
      tue: [['08:00', '18:00']],
      wed: [['08:00', '18:00']],
      thu: [['08:00', '18:00']],
      fri: [['08:00', '18:00']],
      sat: [['10:00', '16:00']],
    });
    expect(parseHours('Weekdays 9-5')?.mon).toEqual([['09:00', '17:00']]);
    expect(parseHours('Our carers are available 24/7')?.sun).toEqual([['00:00', '23:59']]);
    expect(parseHours('Call us any time')).toBeNull();
    expect(cleanHours({ Monday: ['9am', '5pm'], tue: [['18:00', '09:00']] })).toEqual({
      mon: [['09:00', '17:00']],
    });
  });

  it('without an AI key: a template for the business type, prices and hours from its info, then saves what was kept', async () => {
    const owner = await makeUser({ name: 'Divine Home Care', plan: 'growth' });
    await db('workspaces').where({ id: owner.ws.id }).update({ industry: 'home care' });
    await knowledge(owner, 'mock', [
      ['When are you open?', 'Our office is open Monday to Saturday, 8am - 6pm.'],
      ['How much is a nursing visit?', 'A nursing visit costs ₦15,000.'],
    ]);
    const a = await loginAs(owner);
    const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
    const r = await a.post(W('/services/suggest')).send({});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const s = r.body.suggestion;
    expect(s.source).toBe('template');
    const nursing = s.services.find((x) => x.name === 'Nursing visit');
    expect(nursing.price).toBe(1500000);
    expect(s.services.find((x) => x.name === 'Overnight care').durationMin).toBe(720);
    expect(s.hours.sat).toEqual([['08:00', '18:00']]);
    expect(s.hours.sun).toBeUndefined();

    // The owner edits a row, keeps two and adjusts Saturday.
    const kept = s.services.slice(0, 2).map((x, i) => (i === 0 ? { ...x, price: 500000 } : x));
    const hours = { ...s.hours, sat: [['10:00', '14:00']] };
    const ap = await a.post(W('/services/suggest/apply')).send({ services: kept, hours });
    expect(ap.status, JSON.stringify(ap.body)).toBe(200);
    expect(ap.body).toMatchObject({ added: 2, skipped: [], hoursSaved: true });
    const list = (await a.get(W('/services'))).body.services;
    expect(list.map((x) => x.name)).toEqual(expect.arrayContaining(kept.map((x) => x.name)));
    expect(list.find((x) => x.name === kept[0].name).price).toBe(500000);
    const settings = (await a.get(W('/bookings-settings'))).body;
    expect(JSON.stringify(settings)).toContain('"sat":[["10:00","14:00"]]');

    // Asking again marks what already exists; applying it again adds nothing twice.
    const again = (await a.post(W('/services/suggest')).send({})).body.suggestion;
    expect(again.existing).toEqual(expect.arrayContaining(kept.map((x) => x.name)));
    const twice = await a.post(W('/services/suggest/apply')).send({ services: kept });
    expect(twice.body).toMatchObject({ added: 0, skipped: kept.map((x) => x.name) });
  });

  it('with an AI key: the assistant drafts services and hours from the knowledge base (no invented extras)', async () => {
    await setSecret('ai.anthropic.apiKey', 'sk-ant-api03-platformplatformplatform');
    const owner = await makeUser({ name: 'Glow Spa', plan: 'growth' });
    await knowledge(owner, 'anthropic', [
      [
        'What do you offer?',
        'Swedish massage (1 hour, ₦20,000) and facials (45 minutes, ₦12,000).',
      ],
      ['Opening times', 'Tuesday to Sunday 10am to 7pm.'],
    ]);
    let prompt = '';
    setProviderFetch(async (url, init = {}) => {
      if (String(url).includes('anthropic.com')) {
        prompt = JSON.parse(init.body).messages[0].content;
        return claudeReply(
          'Here you go: {"services":[{"name":"Swedish massage","description":"Full-body relaxing massage.","durationMin":60,"price":20000,"deposit":5000},' +
            '{"name":"Facial","durationMin":47,"price":12000,"deposit":50000}],' +
            '"hours":{"tue":[["10:00","19:00"]],"sun":[["10:00","19:00"]],"funday":[["1","2"]]}}',
        );
      }
      return new Response('{}', { status: 404 });
    });
    const a = await loginAs(owner);
    const r = await a.post(`/api/w/${owner.ws.public_id}/services/suggest`).send({});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const s = r.body.suggestion;
    expect(JSON.stringify(prompt)).toContain('Swedish massage');
    expect(s.source).toBe('ai');
    expect(s.services).toEqual([
      expect.objectContaining({
        name: 'Swedish massage',
        durationMin: 60,
        price: 2000000,
        deposit: 500000,
      }),
      // Rounded to 5 minutes; a deposit never exceeds the price.
      expect.objectContaining({
        name: 'Facial',
        durationMin: 45,
        price: 1200000,
        deposit: 1200000,
      }),
    ]);
    expect(s.hours).toEqual({ tue: [['10:00', '19:00']], sun: [['10:00', '19:00']] });
  });

  it('team without an AI key: own days read from the info, business hours otherwise, then saved', async () => {
    await setSecret('ai.anthropic.apiKey', '');
    setProviderFetch(null);
    const owner = await makeUser({ name: 'Bright Smile Dental', plan: 'growth' });
    await knowledge(owner, 'mock', [
      ['Who is on duty?', 'Dr. Kemi Lawal sees patients Tuesday and Thursday, 10am - 3pm.'],
      ['When are you open?', 'We are open Monday to Friday, 8am - 5pm.'],
    ]);
    const a = await loginAs(owner);
    const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
    const svc = (await a.post(W('/services')).send({ name: 'Check-up', durationMin: 30 })).body
      .service;
    const kemi = (await a.post(W('/staff')).send({ name: 'Kemi Lawal' })).body.staff;
    const tobi = (await a.post(W('/staff')).send({ name: 'Tobi Ade' })).body.staff;
    const r = await a.post(W('/staff/suggest')).send({});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const s = r.body.suggestion;
    const k = s.people.find((p) => p.id === kemi.id);
    expect(k.hours).toEqual({ tue: [['10:00', '15:00']], thu: [['10:00', '15:00']] });
    expect(k.found).toBe(true);
    expect(s.people.find((p) => p.id === tobi.id)).toMatchObject({ hours: null, found: false });

    const ap = await a.post(W('/staff/suggest/apply')).send({
      people: [
        { id: kemi.id, name: 'Kemi Lawal', hours: k.hours, serviceIds: [svc.id] },
        { id: tobi.id, name: 'Tobi Ade', hours: null },
        { name: 'Ngozi Eze', hours: { sat: [['09:00', '13:00']] }, serviceIds: [svc.id] },
      ],
    });
    expect(ap.body).toEqual({ added: 1, updated: 2 });
    const staff = (await a.get(W('/staff'))).body.staff;
    expect(staff.find((m) => m.id === kemi.id)).toMatchObject({
      hours: k.hours,
      serviceIds: [svc.id],
    });
    expect(staff.find((m) => m.name === 'Ngozi Eze').hours).toEqual({ sat: [['09:00', '13:00']] });
    expect(staff.find((m) => m.id === tobi.id).hours).toBeNull();
  });

  it('team with an AI key: people named in the info are suggested with their services', async () => {
    await setSecret('ai.anthropic.apiKey', 'sk-ant-api03-platformplatformplatform');
    const owner = await makeUser({ name: 'Crown Cuts', plan: 'growth' });
    await knowledge(owner, 'anthropic', [
      [
        'Our barbers',
        'Musa does fades and beard trims, Monday to Wednesday 9am-6pm. Ada does braids.',
      ],
    ]);
    const a = await loginAs(owner);
    const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
    const fade = (await a.post(W('/services')).send({ name: 'Skin fade', durationMin: 45 })).body
      .service;
    const braids = (await a.post(W('/services')).send({ name: 'Braids', durationMin: 180 })).body
      .service;
    const musa = (await a.post(W('/staff')).send({ name: 'Musa' })).body.staff;
    setProviderFetch(async (url) =>
      String(url).includes('anthropic.com')
        ? claudeReply(
            '{"people":[{"name":"Musa","hours":{"mon":[["09:00","18:00"]],"wed":[["9am","6pm"]]},"services":["Skin fade"]},' +
              '{"name":"Ada","hours":null,"services":["braids","Nail art"]}]}',
          )
        : new Response('{}', { status: 404 }),
    );
    const s = (await a.post(W('/staff/suggest')).send({})).body.suggestion;
    expect(s.source).toBe('ai');
    expect(s.people).toEqual([
      expect.objectContaining({
        id: musa.id,
        hours: { mon: [['09:00', '18:00']], wed: [['09:00', '18:00']] },
        serviceIds: [fade.id],
      }),
      // A new person; a service we don't offer ("Nail art") is ignored.
      expect.objectContaining({ id: null, name: 'Ada', hours: null, serviceIds: [braids.id] }),
    ]);
  });
});
