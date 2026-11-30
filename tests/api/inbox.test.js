import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  makeUser,
  loginAs,
  resetState,
  drainJobs,
  parseSse,
  getApp,
  db,
} from '../helpers/index.js';
import { wakeSnoozed } from '../../src/modules/inbox/service.js';
import { autoClose } from '../../src/modules/inbox/jobs.js';

describe('unified inbox', () => {
  let owner;
  let a;
  let ws;
  let bot;
  let pub;
  let agentUser;
  let agent;
  const W = (p) => `/api/widget/${bot.id}${p}`;
  const I = (p) => `/api/w/${ws}/inbox${p}`;

  async function visitor(id, text = 'Do you deliver to Yaba?', profile) {
    const s = await pub
      .post(W('/session'))
      .send({ visitorId: `inbox-visitor-${id}`.padEnd(14, 'x'), ...(profile ? { profile } : {}) });
    const r = await pub.post(W('/messages')).set('x-widget-token', s.body.token).send({ text });
    return { token: s.body.token, id: s.body.conversationId, events: parseSse(r.text) };
  }

  beforeAll(async () => {
    owner = await makeUser({ name: 'Ife Owner', plan: 'growth' });
    a = await loginAs(owner);
    ws = owner.ws.public_id;
    bot = (await a.post(`/api/w/${ws}/bots`).send({ name: 'Inbox Bot' })).body.bot;
    await a.post(`/api/w/${ws}/bots/${bot.id}/sources`).send({
      type: 'text',
      title: 'FAQ',
      text: 'We deliver to Yaba for ₦1,500. We are open every day from 9am to 9pm.',
    });
    await drainJobs();
    pub = request(await getApp());
    agentUser = await makeUser({ name: 'Tayo Agent', workspace: false });
    await db('workspace_members').insert({
      workspace_id: owner.ws.id,
      user_id: agentUser.user.id,
      role: 'agent',
    });
    agent = await loginAs(agentUser);
  });
  beforeEach(resetState);

  it('lists conversations with counts, previews and filters', async () => {
    const v = await visitor('list1');
    const list = await a.get(I('/conversations'));
    expect(list.status).toBe(200);
    const row = list.body.conversations.find((c) => c.id === v.id);
    expect(row).toMatchObject({ channel: 'web', status: 'open', unread: 1, lastFrom: 'bot' });
    expect(row.preview).toBeTruthy();
    const counts = await a.get(I('/counts'));
    expect(counts.body.counts.all).toBeGreaterThan(0);
    const search = await a.get(I('/conversations?q=Yaba'));
    expect(search.body.conversations.some((c) => c.id === v.id)).toBe(true);
    const none = await a.get(I('/conversations?q=zzzzzz'));
    expect(none.body.conversations).toEqual([]);
    expect(
      (await a.get(I('/conversations?folder=mine'))).body.conversations.some((c) => c.id === v.id),
    ).toBe(false);
  });

  it('agent replies (bot pauses), the widget receives it, notes stay internal and mention teammates', async () => {
    const v = await visitor('reply1');
    const r = await agent
      .post(I(`/conversations/${v.id}/messages`))
      .send({ body: 'Hi! I can help with that order.' });
    expect(r.status).toBe(201);
    expect(r.body.message).toMatchObject({
      from: 'agent',
      text: 'Hi! I can help with that order.',
    });
    const conv = await db('conversations').where({ public_id: v.id }).first();
    expect(conv).toMatchObject({ bot_paused: 1, unread: 0, assigned_user_id: agentUser.user.id });
    expect(conv.first_response_at).toBeTruthy();

    const note = await agent
      .post(I(`/conversations/${v.id}/messages`))
      .send({ body: `@[Ife Owner](${owner.user.public_id}) can you confirm stock?`, note: true });
    expect(note.body.message.type).toBe('note');
    const mention = await db('notifications')
      .where({ user_id: owner.user.id, type: 'mention' })
      .first();
    expect(mention.title).toContain('Tayo Agent');

    const poll = await pub.get(W('/messages')).set('x-widget-token', v.token);
    const texts = poll.body.messages.map((m) => m.text);
    expect(texts).toContain('Hi! I can help with that order.');
    expect(texts.join(' ')).not.toContain('confirm stock');
    expect(poll.body.messages.find((m) => m.from === 'agent').agentName).toBe('Tayo');

    // The visitor's next message waits for the person (bot paused).
    const next = await pub
      .post(W('/messages'))
      .set('x-widget-token', v.token)
      .send({ text: 'Great, 2 plates please' });
    expect(parseSse(next.text).map((e) => e.event)).toEqual(['ack', 'queued']);
  });

  it('assign, tag, snooze, wake, close and reopen are recorded as events', async () => {
    const v = await visitor('flow1');
    const tag = (await a.post(`/api/w/${ws}/tags`).send({ name: 'VIP', color: 'amber' })).body.tag;
    let r = await a
      .patch(I(`/conversations/${v.id}`))
      .send({ assigneeId: agentUser.user.public_id, tagIds: [tag.id], priority: 'high' });
    expect(r.status).toBe(200);
    expect(r.body.conversation).toMatchObject({
      assignee: { name: 'Tayo Agent' },
      priority: 'high',
      tags: [{ name: 'VIP' }],
    });
    expect(
      await db('notifications').where({ user_id: agentUser.user.id, type: 'assigned' }).first(),
    ).toBeTruthy();
    expect(
      (await agent.get(I('/conversations?folder=mine'))).body.conversations.map((c) => c.id),
    ).toContain(v.id);
    expect(
      (await a.get(I(`/conversations?tag=${tag.id}`))).body.conversations.map((c) => c.id),
    ).toEqual([v.id]);

    const past = await a
      .patch(I(`/conversations/${v.id}`))
      .send({ snoozedUntil: new Date(Date.now() - 1000).toISOString() });
    expect(past.status).toBe(422);
    r = await a
      .patch(I(`/conversations/${v.id}`))
      .send({ snoozedUntil: new Date(Date.now() + 3600_000).toISOString() });
    expect(r.body.conversation.status).toBe('snoozed');
    await db('conversations')
      .where({ public_id: v.id })
      .update({ snoozed_until: new Date(Date.now() - 1000) });
    expect(await wakeSnoozed()).toBeGreaterThan(0);
    expect((await db('conversations').where({ public_id: v.id }).first()).status).toBe('open');

    r = await a.patch(I(`/conversations/${v.id}`)).send({ status: 'closed' });
    expect(r.body.conversation.status).toBe('closed');
    const events = r.body.messages.filter((m) => m.type === 'event').map((m) => m.text);
    expect(events.join('\n')).toMatch(
      /assigned this to Tayo[\s\S]*snoozed[\s\S]*Snooze ended[\s\S]*closed this conversation/,
    );
    // Events and notes never reach the visitor.
    const poll = await pub.get(W('/messages')).set('x-widget-token', v.token);
    expect(poll.body.messages.some((m) => m.type === 'event')).toBe(false);
    // A new visitor message reopens it.
    await pub.post(W('/messages')).set('x-widget-token', v.token).send({ text: 'One more thing' });
    expect((await db('conversations').where({ public_id: v.id }).first()).status).toBe('open');
    // Assigning to a viewer is refused.
    const viewer = await makeUser({ name: 'View Only', workspace: false });
    await db('workspace_members').insert({
      workspace_id: owner.ws.id,
      user_id: viewer.user.id,
      role: 'viewer',
    });
    expect(
      (await a.patch(I(`/conversations/${v.id}`)).send({ assigneeId: viewer.user.public_id }))
        .status,
    ).toBe(422);
    const vAgent = await loginAs(viewer);
    expect((await vAgent.get(I('/conversations'))).status).toBe(200);
    expect(
      (await vAgent.post(I(`/conversations/${v.id}/messages`)).send({ body: 'hi' })).status,
    ).toBe(403);
  });

  it('hands back to the AI, typing and read receipts', async () => {
    const v = await visitor('back1');
    await pub.post(W('/handoff')).set('x-widget-token', v.token).send({});
    let d = await a.get(I(`/conversations/${v.id}`));
    expect(d.body.conversation).toMatchObject({ botPaused: true, handoffReason: 'manual' });
    await a.post(I(`/conversations/${v.id}/typing`)).send({});
    const poll = await pub.get(W('/messages?seen=1')).set('x-widget-token', v.token);
    expect(poll.body.agentTyping).toBe('Ife');
    d = await a.get(I(`/conversations/${v.id}`));
    expect(d.body.conversation.contactLastReadAt).toBeTruthy();
    await pub.post(W('/typing')).set('x-widget-token', v.token).send({});
    d = await a.get(I(`/conversations/${v.id}`));
    expect(d.body.conversation.visitorTyping).toBe(true);
    const back = await a.patch(I(`/conversations/${v.id}`)).send({ botPaused: false });
    expect(back.body.conversation).toMatchObject({ botPaused: false, handoffReason: null });
    expect(
      (
        await db('handoffs')
          .where({
            conversation_id: (await db('conversations').where({ public_id: v.id }).first()).id,
          })
          .first()
      ).resolved_at,
    ).toBeTruthy();
    await a.post(I(`/conversations/${v.id}/read`)).send({});
    expect((await db('conversations').where({ public_id: v.id }).first()).unread).toBe(0);
  });

  it('copilot: suggest (grounded), summarise, tone and translate in Demo Mode', async () => {
    const v = await visitor('cop1', 'Do you deliver to Yaba?');
    const s = await a.post(I(`/conversations/${v.id}/copilot`)).send({ action: 'suggest' });
    expect(s.status).toBe(200);
    expect(s.body.text).toMatch(/1,500/);
    expect(s.body.text).not.toMatch(/\[\d\]/);
    const sum = await a.post(I(`/conversations/${v.id}/copilot`)).send({ action: 'summarise' });
    expect(sum.body.text).toContain('first asked');
    const tone = await a
      .post(I(`/conversations/${v.id}/copilot`))
      .send({ action: 'tone', tone: 'formal', text: "we can't deliver today!" });
    expect(tone.body.text).toBe('we cannot deliver today.');
    const tr = await a
      .post(I(`/conversations/${v.id}/copilot`))
      .send({ action: 'translate', language: 'fr', text: 'Hello' });
    expect(tr.body).toMatchObject({ demo: true });
    expect(
      (await a.post(I(`/conversations/${v.id}/copilot`)).send({ action: 'tone' })).status,
    ).toBe(422);
  });

  it('canned responses: create, unique shortcut, use count', async () => {
    const c = await a
      .post(`/api/w/${ws}/canned-responses`)
      .send({ shortcut: 'Hours', title: 'Opening hours', body: 'We are open 9am to 9pm daily.' });
    expect(c.status).toBe(201);
    expect(c.body.response.shortcut).toBe('hours');
    expect(
      (
        await a
          .post(`/api/w/${ws}/canned-responses`)
          .send({ shortcut: 'hours', title: 'x', body: 'y' })
      ).status,
    ).toBe(422);
    const v = await visitor('can1');
    await a
      .post(I(`/conversations/${v.id}/messages`))
      .send({ body: c.body.response.body, cannedId: c.body.response.id });
    const list = await agent.get(`/api/w/${ws}/canned-responses`);
    expect(list.body.responses.find((r) => r.shortcut === 'hours').uses).toBe(1);
    expect((await agent.delete(`/api/w/${ws}/canned-responses/${c.body.response.id}`)).status).toBe(
      200,
    );
  });

  it('routing rules: keyword handoff, round-robin assignment and auto-close', async () => {
    const r = await a
      .patch(I('/settings'))
      .send({ assignment: 'round_robin', handoffKeywords: ['refund'], autoCloseHours: 24 });
    expect(r.body.rules).toMatchObject({ assignment: 'round_robin', handoffKeywords: ['refund'] });
    expect((await agent.patch(I('/settings')).send({ assignment: 'manual' })).status).toBe(403);
    const v = await visitor('rule1', 'I want a refund for my order');
    const conv = await db('conversations').where({ public_id: v.id }).first();
    expect(conv.handoff_reason).toBe('keyword');
    expect(conv.assigned_user_id).toBeTruthy();
    await db('conversations')
      .where({ id: conv.id })
      .update({ last_message_at: new Date(Date.now() - 25 * 3600_000) });
    expect(await autoClose()).toBeGreaterThan(0);
    expect((await db('conversations').where({ id: conv.id }).first()).status).toBe('closed');
    await a
      .patch(I('/settings'))
      .send({ assignment: 'manual', handoffKeywords: [], autoCloseHours: 0 });
  });

  it('agent can attach a file to a reply', async () => {
    const v = await visitor('file1');
    const PNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    const up = await a.raw
      .post(I(`/conversations/${v.id}/upload`))
      .set('X-CSRF-Token', a.token)
      .set('content-type', 'image/png')
      .set('x-filename', 'menu.png')
      .send(PNG);
    expect(up.status).toBe(201);
    const m = await a
      .post(I(`/conversations/${v.id}/messages`))
      .send({ body: 'Here is our menu', files: [up.body.file.id] });
    expect(m.body.message.files[0].name).toBe('menu.png');
    const poll = await pub.get(W('/messages')).set('x-widget-token', v.token);
    expect(poll.body.messages.find((x) => x.text === 'Here is our menu').files).toHaveLength(1);
  });
});
