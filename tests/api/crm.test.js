import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, resetState, drainJobs, getApp, db } from '../helpers/index.js';
import { scoreContact, ruleScore, DEFAULT_SCORING } from '../../src/modules/crm/scoring.js';
import { sendReminders } from '../../src/modules/crm/tasks.js';

describe('contacts & leads', () => {
  let owner;
  let a;
  let ws;
  const C = (p = '') => `/api/w/${ws}/contacts${p}`;

  beforeAll(async () => {
    owner = await makeUser({ name: 'Ngozi Owner', plan: 'growth' });
    a = await loginAs(owner);
    ws = owner.ws.public_id;
  });
  beforeEach(resetState);

  it('creates contacts with normalised phones and refuses duplicates', async () => {
    const r = await a
      .post(C())
      .send({ name: 'Chidi Okafor', phone: '0803 555 0101', email: 'Chidi@Mail.example' });
    expect(r.status).toBe(201);
    expect(r.body.contact).toMatchObject({
      phone: '+2348035550101',
      email: 'chidi@mail.example',
      lifecycle: 'lead',
      source: 'manual',
    });
    expect(r.body.timeline.map((t) => t.summary)).toContain('Contact created from the dashboard');
    const dupe = await a.post(C()).send({ name: 'C. Okafor', phone: '+234 803 555 0101' });
    expect(dupe.status).toBe(409);
    expect(dupe.body.error.details.existingId).toBe(r.body.contact.id);
    expect((await a.post(C()).send({ phone: 'call me' })).status).toBe(422);
  });

  it('filters, sorts, segments and paginates', async () => {
    const vip = (await a.post(`/api/w/${ws}/tags`).send({ name: 'Wholesale', color: 'green' })).body
      .tag;
    const c1 = (
      await a
        .post(C())
        .send({ name: 'Amaka Bello', email: 'amaka@mail.example', lifecycle: 'customer' })
    ).body.contact;
    await a.post(C()).send({ name: 'Bayo Ade', phone: '08035550199' });
    await a.put(C(`/${c1.id}/tags`)).send({ tagIds: [vip.id] });
    expect((await a.get(C('?lifecycle=customer'))).body.contacts.map((c) => c.name)).toEqual([
      'Amaka Bello',
    ]);
    expect((await a.get(C(`?tags=${vip.id}`))).body.contacts.map((c) => c.name)).toEqual([
      'Amaka Bello',
    ]);
    expect((await a.get(C('?q=bayo'))).body.contacts[0].phone).toBe('+2348035550199');
    expect((await a.get(C('?hasEmail=1'))).body.contacts.every((c) => c.email)).toBe(true);
    const page = await a.get(C('?per=1&page=2&sort=name'));
    expect(page.body).toMatchObject({ page: 2, per: 1 });
    expect(page.body.total).toBeGreaterThanOrEqual(3);
    const seg = await a
      .post(`/api/w/${ws}/segments`)
      .send({ name: 'Wholesale customers', filters: { tags: [vip.id], lifecycle: 'customer' } });
    expect(seg.status).toBe(201);
    const segs = await a.get(`/api/w/${ws}/segments`);
    expect(segs.body.segments.find((s) => s.name === 'Wholesale customers').count).toBe(1);
    expect(
      (await a.get(C(`?segment=${seg.body.segment.id}`))).body.contacts.map((c) => c.name),
    ).toEqual(['Amaka Bello']);
  });

  it('custom fields are validated and stored', async () => {
    await a.post(`/api/w/${ws}/contact-fields`).send({ label: 'Birthday', type: 'date' });
    await a
      .post(`/api/w/${ws}/contact-fields`)
      .send({ label: 'Preferred branch', type: 'select', options: ['Ikeja', 'Lekki'] });
    expect(
      (await a.post(`/api/w/${ws}/contact-fields`).send({ label: 'Empty', type: 'select' })).status,
    ).toBe(422);
    const c = (await a.post(C()).send({ name: 'Field Test' })).body.contact;
    const bad = await a
      .patch(C(`/${c.id}`))
      .send({ customFields: { preferred_branch: 'Abuja', birthday: 'soon' } });
    expect(bad.status).toBe(422);
    expect(Object.keys(bad.body.error.details.fields)).toEqual(
      ['customFields.birthday', 'customFields.preferred_branch'].sort().filter(Boolean).length
        ? expect.arrayContaining(['customFields.birthday', 'customFields.preferred_branch'])
        : [],
    );
    const ok = await a
      .patch(C(`/${c.id}`))
      .send({ customFields: { preferred_branch: 'Lekki', birthday: '1990-04-12' } });
    expect(ok.body.contact.customFields).toEqual({
      preferred_branch: 'Lekki',
      birthday: '1990-04-12',
    });
    expect((await a.get(C(`?segment=`))).status).toBe(422);
  });

  it('merges duplicates, moving conversations, tags and timeline', async () => {
    const keep = (await a.post(C()).send({ name: 'Funke', email: 'funke@mail.example' })).body
      .contact;
    // A second record for the same person created through import with a different key.
    const other = (
      await a.post(C()).send({ name: 'Funke A.', phone: '+2348035550188', company: 'Funke Foods' })
    ).body.contact;
    const tag = (await a.post(`/api/w/${ws}/tags`).send({ name: 'Caterer' })).body.tag;
    await a.put(C(`/${other.id}/tags`)).send({ tagIds: [tag.id] });
    const m = await a.post(C(`/${keep.id}/merge`)).send({ otherId: other.id });
    expect(m.status).toBe(200);
    expect(m.body.contact).toMatchObject({
      email: 'funke@mail.example',
      phone: '+2348035550188',
      company: 'Funke Foods',
    });
    expect(m.body.contact.tags.map((t) => t.name)).toEqual(['Caterer']);
    expect(m.body.timeline.some((t) => t.type === 'merged')).toBe(true);
    expect((await a.get(C(`/${other.id}`))).status).toBe(404);
    expect((await a.post(C(`/${keep.id}/merge`)).send({ otherId: keep.id })).status).toBe(422);
  });

  it('a widget visitor who shares a known email is merged into the existing contact', async () => {
    const known = (
      await a.post(C()).send({ name: 'Kunle Known', email: 'kunle.known@mail.example' })
    ).body.contact;
    const bot = (await a.post(`/api/w/${ws}/bots`).send({ name: 'Merge Bot' })).body.bot;
    const pub = request(await getApp());
    const s = await pub.post(`/api/widget/${bot.id}/session`).send({
      visitorId: 'merge-visitor-123456',
      profile: { email: 'KUNLE.KNOWN@mail.example', phone: '0803 555 0177' },
    });
    expect(s.body.contact.email).toBe('kunle.known@mail.example');
    const detail = await a.get(C(`/${known.id}`));
    expect(detail.body.conversations).toHaveLength(1);
    expect(detail.body.contact.phone).toBe('+2348035550177');
    expect(detail.body.contact.channels.map((c) => c.type)).toContain('web');
  });

  it('notes, consents, do-not-contact and lifecycle on the timeline', async () => {
    const c = (await a.post(C()).send({ name: 'Timeline', phone: '08035550111' })).body.contact;
    await a.post(C(`/${c.id}/notes`)).send({ body: 'Prefers delivery after 6pm' });
    await a.post(C(`/${c.id}/consents`)).send({
      channel: 'whatsapp',
      status: 'granted',
      source: 'in-store form',
      wording: 'Yes, send me offers on WhatsApp',
    });
    await a
      .post(C(`/${c.id}/consents`))
      .send({ channel: 'whatsapp', status: 'revoked', source: 'STOP reply' });
    const d = await a.patch(C(`/${c.id}`)).send({ lifecycle: 'customer', doNotContact: true });
    expect(d.body.consents).toEqual([
      expect.objectContaining({ channel: 'whatsapp', status: 'revoked' }),
    ]);
    const types = d.body.timeline.map((t) => t.type);
    expect(types).toEqual(expect.arrayContaining(['note', 'consent', 'lifecycle', 'dnc']));
    expect((await a.get(C('?consent=whatsapp'))).body.contacts.some((x) => x.id === c.id)).toBe(
      false,
    );
  });

  it('imports CSV with mapping, de-duplication and tags; exports safely', async () => {
    const csv =
      'Full Name,E-mail,Mobile,Company,Labels\nTola Adeyemi,tola@mail.example,0803 555 0300,Tola Bakes,"Bakery, VIP"\nChidi Okafor,,0803 555 0101,,Repeat\n,,,,\nBad Email,not-an-email,,,\n=HYPERLINK("x"),evil@mail.example,,,\n';
    const pv = await a.raw
      .post(C('/import/preview'))
      .set('X-CSRF-Token', a.token)
      .set('content-type', 'text/csv')
      .send(csv);
    expect(pv.body.mapping).toMatchObject({
      'Full Name': 'name',
      'E-mail': 'email',
      Mobile: 'phone',
      Company: 'company',
      Labels: 'tags',
    });
    expect(pv.body.total).toBe(4);
    const imp = await a.post(C('/import')).send({ csv, mapping: pv.body.mapping });
    expect(imp.body).toMatchObject({ created: 2, updated: 1, skipped: 1 });
    expect(imp.body.errors[0].message).toMatch(/not-an-email/);
    const tola = (await a.get(C('?q=tola@mail.example'))).body.contacts[0];
    expect(tola.tags.map((t) => t.name).sort()).toEqual(['Bakery', 'VIP']);
    const exp = await a.get(C('/export.csv'));
    expect(exp.headers['content-type']).toContain('text/csv');
    expect(exp.text).toContain("'=HYPERLINK");
    expect(exp.text).toContain('+2348035550300');
  });

  it('GDPR export and erase', async () => {
    const c = (await a.post(C()).send({ name: 'Erase Me', email: 'erase@mail.example' })).body
      .contact;
    const ex = await a.get(C(`/${c.id}/export`));
    expect(ex.body.contact.email).toBe('erase@mail.example');
    expect((await a.delete(C(`/${c.id}`))).status).toBe(200);
    expect(await db('contacts').where({ public_id: c.id }).first()).toBeUndefined();
  });

  it('lead scoring: rules with reasons, re-scored in the background', async () => {
    const reasons = ruleScore(DEFAULT_SCORING, {
      email: true,
      phone: false,
      inbound: 3,
      lastSeenAt: new Date(),
      lifecycle: 'lead',
      highValue: false,
      openDeal: false,
      text: 'how much to order 20 trays?',
    });
    expect(reasons.map((r) => r.label)).toEqual(
      expect.arrayContaining([
        'Shared an email address',
        '3 messages sent',
        'Mentioned “order”',
        'Mentioned “how much”',
      ]),
    );
    const c = (await a.post(C()).send({ name: 'Score Me', email: 'score@mail.example' })).body
      .contact;
    await db('jobs').where({ name: 'crm.score' }).update({ run_at: new Date() });
    await drainJobs();
    const row = await db('contacts').where({ public_id: c.id }).first();
    expect(row.lead_score).toBeGreaterThanOrEqual(15);
    expect((await scoreContact(row.id)).reasons[0].label).toBe('Shared an email address');
    const s = await a.patch(`/api/w/${ws}/crm/settings`).send({ scoring: { email: 40 } });
    expect(s.body.scoring.email).toBe(40);
    expect((await scoreContact(row.id)).score).toBeGreaterThanOrEqual(40);
  });
});

describe('pipeline, deals and tasks', () => {
  let owner;
  let a;
  let ws;
  beforeAll(async () => {
    owner = await makeUser({ name: 'Deal Owner', plan: 'growth' });
    a = await loginAs(owner);
    ws = owner.ws.public_id;
  });
  beforeEach(resetState);

  it('creates a default pipeline, moves deals across stages and marks won deals as customers', async () => {
    const p = (await a.get(`/api/w/${ws}/pipelines`)).body.pipelines[0];
    expect(p.stages.map((s) => s.name)).toEqual([
      'New lead',
      'Qualified',
      'Proposal sent',
      'Won',
      'Lost',
    ]);
    const contact = (
      await a
        .post(`/api/w/${ws}/contacts`)
        .send({ name: 'Wedding Client', email: 'wedding@mail.example' })
    ).body.contact;
    const d = await a.post(`/api/w/${ws}/deals`).send({
      title: 'Wedding catering, 200 guests',
      value: 450_000_00,
      stageId: p.stages[0].id,
      contactId: contact.id,
    });
    expect(d.status).toBe(201);
    expect(d.body.deal).toMatchObject({
      value: 45_000_000,
      currency: 'NGN',
      contact: { name: 'Wedding Client' },
    });
    let board = await a.get(`/api/w/${ws}/pipelines/${p.id}/board`);
    expect(board.body.stages[0]).toMatchObject({ count: 1, total: 45_000_000 });
    const won = await a
      .patch(`/api/w/${ws}/deals/${d.body.deal.id}`)
      .send({ stageId: p.stages[3].id });
    expect(won.body.deal.closedAt).toBeTruthy();
    expect((await db('contacts').where({ public_id: contact.id }).first()).lifecycle).toBe(
      'customer',
    );
    const detail = await a.get(`/api/w/${ws}/deals/${d.body.deal.id}`);
    expect(detail.body.timeline.map((t) => t.summary).join('\n')).toMatch(
      /moved from New lead to Won/,
    );
    expect(
      await db('notifications').where({ user_id: owner.user.id, type: 'deal_won' }).first(),
    ).toBeTruthy();
    board = await a.get(`/api/w/${ws}/pipelines/${p.id}/board?q=wedding`);
    expect(board.body.stages[3].count).toBe(1);
    // Stages with deals can't be removed.
    const keep = p.stages
      .filter((s) => s.name !== 'Won')
      .map((s) => ({ id: s.id, name: s.name, kind: s.kind }));
    expect((await a.patch(`/api/w/${ws}/pipelines/${p.id}`).send({ stages: keep })).status).toBe(
      409,
    );
    const renamed = await a.patch(`/api/w/${ws}/pipelines/${p.id}`).send({
      stages: [
        ...p.stages.map((s) => ({
          id: s.id,
          name: s.name === 'Qualified' ? 'Tasting booked' : s.name,
          kind: s.kind,
          color: s.color,
        })),
        { name: 'On hold', kind: 'open' },
      ],
    });
    expect(renamed.body.pipelines[0].stages.map((s) => s.name)).toContain('Tasting booked');
    expect((await a.delete(`/api/w/${ws}/pipelines/${p.id}`)).status).toBe(409);
  });

  it('tasks with due dates and reminders', async () => {
    const contact = (await a.post(`/api/w/${ws}/contacts`).send({ name: 'Task Contact' })).body
      .contact;
    const t = await a.post(`/api/w/${ws}/tasks`).send({
      title: 'Call back about the quote',
      contactId: contact.id,
      dueAt: new Date(Date.now() - 3600_000).toISOString(),
      remindAt: new Date(Date.now() - 60_000).toISOString(),
    });
    expect(t.status).toBe(201);
    expect(t.body.task).toMatchObject({
      overdue: true,
      contact: { name: 'Task Contact' },
      assignee: { name: 'Deal Owner' },
    });
    expect(await sendReminders()).toBe(1);
    expect(await sendReminders()).toBe(0);
    expect(
      (await db('notifications').where({ user_id: owner.user.id, type: 'task_reminder' }).first())
        .title,
    ).toMatch(/Call back/);
    const done = await a.patch(`/api/w/${ws}/tasks/${t.body.task.id}`).send({ completed: true });
    expect(done.body.task.completedAt).toBeTruthy();
    expect(
      (await a.get(`/api/w/${ws}/tasks`)).body.tasks.some((x) => x.id === t.body.task.id),
    ).toBe(false);
    expect((await a.get(`/api/w/${ws}/tasks?status=done`)).body.tasks[0].id).toBe(t.body.task.id);
    const ov = await a.get(`/api/w/${ws}/overview`);
    expect(ov.body.metrics).toHaveProperty('pipeline');
  });
});
