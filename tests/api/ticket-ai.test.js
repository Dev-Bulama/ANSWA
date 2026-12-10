/**
 * D-117: AI-first support tickets. The support assistant answers new tickets; a person is brought in
 * (assigned, notified, emailed) only when it can't answer, the customer asks, or it runs out of tries.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, drainJobs, db, lastEmailTo } from '../helpers/index.js';
import { setSetting } from '../../src/modules/platform/settings.service.js';
import { SETTING_DEFAULTS } from '../../src/config/defaults.js';
import { setTicketResponder } from '../../src/modules/help/ai.js';

const answer = (text, extra = {}) => ({
  answer: text,
  answerable: true,
  lowConfidence: false,
  handoff: null,
  sources: [{ n: 1, title: 'Connect WhatsApp', url: 'https://example.test/guide/whatsapp' }],
  citations: [1],
  ...extra,
});

describe('AI-first support tickets', () => {
  let owner;
  let a;
  let staff;
  let s;
  const asked = [];
  let next = () => answer('Open Channels and press Reconnect [1].');
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;

  async function open(body = 'Since this morning the AI does not answer on WhatsApp.', extra = {}) {
    const t = await a.post(W('/help/tickets')).send({
      subject: 'WhatsApp not replying',
      category: 'problem',
      body,
      ...extra,
    });
    expect(t.status, JSON.stringify(t.body)).toBe(201);
    expect(t.body.ticket).toMatchObject({ handler: 'ai', aiPending: true });
    await drainJobs();
    return (await a.get(W(`/help/tickets/${t.body.ticket.id}`))).body.ticket;
  }

  beforeAll(async () => {
    owner = await makeUser({ name: 'Ticket Owner' });
    a = await loginAs(owner);
    staff = await makeUser({ platformRole: 'support', workspace: false, twoFactor: true });
    s = await loginAs(staff);
    setTicketResponder(async (input) => {
      asked.push(input);
      return next(input);
    });
  });
  afterAll(async () => {
    setTicketResponder(null);
    await setSetting('help', SETTING_DEFAULTS.help);
  });

  it('the assistant answers first, with sources, and nobody on the team is bothered', async () => {
    const t = await open();
    expect(asked.at(-1).question).toContain('WhatsApp not replying');
    expect(t).toMatchObject({ handler: 'ai', status: 'waiting', aiPending: false });
    expect(t.messages.map((m) => m.author)).toEqual(['customer', 'bot']);
    expect(t.messages[1].name).toBe('AI assistant');
    expect(t.messages[1].body).toContain('press Reconnect.');
    expect(t.messages[1].body).toContain('https://example.test/guide/whatsapp');
    const row = await db('support_tickets').where({ public_id: t.id }).first();
    expect(row.assigned_to).toBeNull();
    const mail = await lastEmailTo(owner.email, 'support_ticket');
    expect(mail.vars.headline).toBe('Our assistant answered your ticket');

    // Follow-up questions keep going to the assistant, with the conversation so far.
    next = () => answer('Then check the number is verified.');
    const back = await a.post(W(`/help/tickets/${t.id}/replies`)).send({ body: 'Still broken' });
    expect(back.body.ticket.aiPending).toBe(true);
    await drainJobs();
    expect(asked.at(-1).history.map((h) => h.role)).toEqual(['user', 'assistant']);
    const solved = await a.post(W(`/help/tickets/${t.id}/solve`));
    expect(solved.body.ticket.status).toBe('solved');
  });

  it('brings in a person when the assistant can’t answer', async () => {
    next = () => answer('', { answerable: false });
    const t = await open('My invoice shows the wrong amount.');
    expect(t).toMatchObject({ handler: 'team', status: 'open' });
    expect(t.escalationReason).toBe('The assistant didn’t know the answer');
    expect(t.messages.at(-1)).toMatchObject({ author: 'bot' });
    expect(t.messages.at(-1).body).toContain('a person will reply');
    const row = await db('support_tickets').where({ public_id: t.id }).first();
    const assignee = await db('users').where({ id: row.assigned_to }).first();
    expect(['owner', 'admin', 'support']).toContain(assignee.platform_role);
    const note = await db('notifications')
      .where({ user_id: assignee.id, type: 'support_ticket' })
      .orderBy('id', 'desc')
      .first();
    expect(note.title).toContain('needs you');

    // Admin sees who it's assigned to; a staff reply keeps it with the team.
    const list = await s.get('/api/admin/support/tickets?handler=team');
    expect(list.body.tickets.find((x) => x.id === t.id)).toMatchObject({
      assignee: assignee.name,
    });
    await s.post(`/api/admin/support/tickets/${t.id}/replies`).send({ body: 'Fixed it.' });
    const count = asked.length;
    await a.post(W(`/help/tickets/${t.id}/replies`)).send({ body: 'Thanks!' });
    await drainJobs();
    expect(asked.length).toBe(count); // the assistant stays out once a person has it
  });

  it('escalates on low confidence, when asked for a person, and on the button', async () => {
    next = () => answer('Maybe?', { lowConfidence: true });
    expect((await open('How do I export contacts?')).escalationReason).toBe(
      'The assistant wasn’t sure enough',
    );

    next = () => answer('One moment', { handoff: 'asked' });
    expect((await open('I want to talk to a human please')).handler).toBe('team');

    next = () => answer('Here is how.');
    const t = await open('How do I add a teammate?');
    expect(t.handler).toBe('ai');
    const b = await a.post(W(`/help/tickets/${t.id}/escalate`));
    expect(b.body.ticket).toMatchObject({ handler: 'team', status: 'open' });
    expect(b.body.ticket.escalationReason).toContain('Talk to a person');
  });

  it('hands over after the reply limit, sends feature requests to people, and can be switched off', async () => {
    await setSetting('help', { aiMaxReplies: 1 });
    next = () => answer('Try this.');
    const t = await open('The calendar is slow.');
    await a.post(W(`/help/tickets/${t.id}/replies`)).send({ body: 'Did not help' });
    await drainJobs();
    const after = (await a.get(W(`/help/tickets/${t.id}`))).body.ticket;
    expect(after.handler).toBe('team');
    expect(after.escalationReason).toContain('Still unsolved');

    const f = await a.post(W('/help/tickets')).send({
      subject: 'Dark mode for invoices',
      category: 'feature',
      body: 'Please add a dark invoice template.',
    });
    await drainJobs();
    const fr = (await a.get(W(`/help/tickets/${f.body.ticket.id}`))).body.ticket;
    expect(fr).toMatchObject({ handler: 'team', escalationReason: 'Feature request' });

    await setSetting('help', { aiFirst: false });
    const off = await a.post(W('/help/tickets')).send({
      subject: 'Straight to people',
      category: 'question',
      body: 'Please answer as a person.',
    });
    expect(off.body.ticket).toMatchObject({ handler: 'team', status: 'open', aiPending: false });
  });
});

describe('built-in support assistant (D-118)', () => {
  it('with no Site chat bot, a bot trained on the help guides answers tickets', async () => {
    const { ARTICLES } = await import('../../src/modules/help/articles.js');
    const owner = await makeUser({ name: 'Guide Reader' });
    const a = await loginAs(owner);
    const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
    const t = await a.post(W('/help/tickets')).send({
      subject: 'How do I connect WhatsApp?',
      category: 'question',
      body: 'I want customers to message my business on WhatsApp. How do I connect it?',
    });
    expect(t.status, JSON.stringify(t.body)).toBe(201);
    expect(t.body.ticket).toMatchObject({ handler: 'ai', aiPending: true });

    const ws = await db('workspaces').where({ slug: 'system-help-centre' }).first();
    expect(ws).toBeTruthy();
    const bot = await db('bots').where({ workspace_id: ws.id }).whereNull('deleted_at').first();
    const sources = await db('kb_sources').where({ bot_id: bot.id }).whereNull('deleted_at');
    expect(sources).toHaveLength(ARTICLES.length);

    await drainJobs();
    // The answer waited (20 s) for the guides to be read; run it now.
    await db('jobs')
      .where({ name: 'help.ai_reply', status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
    const docs = await db('kb_documents').whereIn(
      'source_id',
      sources.map((s) => s.id),
    );
    expect(docs.length).toBe(ARTICLES.length);
    expect(docs.every((d) => /\/guide\/[a-z0-9-]+$/.test(d.url))).toBe(true);

    const got = (await a.get(W(`/help/tickets/${t.body.ticket.id}`))).body.ticket;
    expect(got).toMatchObject({ handler: 'ai', status: 'waiting', aiPending: false });
    expect(got.messages.map((m) => m.author)).toEqual(['customer', 'bot']);
    expect(got.messages[1].body).toMatch(/\/guide\/whatsapp/);

    // Training happens once: asking again doesn't re-create the sources.
    const { supportBot } = await import('../../src/modules/help/ai.js');
    const sb = await supportBot();
    expect(sb.builtin).toBe(true);
    const again = await db('kb_sources').where({ bot_id: bot.id }).whereNull('deleted_at');
    expect(again.map((s) => s.id)).toEqual(sources.map((s) => s.id));
  });
});
