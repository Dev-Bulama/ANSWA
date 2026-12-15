/** D-140: chat ratings asked when a chat ends (widget + WhatsApp) and proactive website popups. */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, resetState, drainJobs, getApp, db } from '../helpers/index.js';
import { mockOutbox } from '../../src/adapters/channels/mock.js';
import { parseRating, askOnChannel } from '../../src/modules/widget/csat.js';
import { csat, period } from '../../src/modules/analytics/service.js';

async function runJobs(rounds = 3) {
  for (let i = 0; i < rounds; i++) {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  }
}

describe('chat ratings and popups', () => {
  let owner;
  let a;
  let ws;
  let wsRow;
  let botId;
  let pub;
  const W = (p) => `/api/w/${ws}${p}`;
  const P = (p) => `/api/widget/${botId}${p}`;

  beforeAll(async () => {
    owner = await makeUser({ name: 'Rating Owner', plan: 'pro' });
    a = await loginAs(owner);
    ws = owner.ws.public_id;
    wsRow = await db('workspaces').where({ public_id: ws }).first();
    botId = (await a.post(W('/bots')).send({ name: 'Rate Bot' })).body.bot.id;
    await a.post(W(`/bots/${botId}/sources`)).send({
      type: 'text',
      title: 'FAQ',
      text: 'We are open 9am to 9pm daily. Delivery to Yaba costs ₦1,500.',
    });
    await drainJobs();
    pub = request(await getApp());
  });
  beforeEach(resetState);

  it('reads ratings from replies', () => {
    expect(parseRating('5')).toBe(5);
    expect(parseRating(' 4/5 ')).toBe(4);
    expect(parseRating('3 stars')).toBe(3);
    expect(parseRating('⭐⭐')).toBe(2);
    expect(parseRating('6')).toBeNull();
    expect(parseRating('5 bags of rice please')).toBeNull();
    expect(parseRating('hello')).toBeNull();
  });

  it('validates popups and sends only enabled ones to the widget', async () => {
    const bad = await a
      .patch(W(`/bots/${botId}/widget`))
      .send({ popups: [{ id: 'p1', message: '', trigger: 'time' }] });
    expect(bad.status).toBe(422);
    expect(Object.keys(bad.body.error.details.fields)).toContain('popups.0.message');

    const ok = await a.patch(W(`/bots/${botId}/widget`)).send({
      popups: [
        {
          id: 'p1',
          message: 'Questions about prices?',
          trigger: 'time',
          delaySec: 5,
          pages: '/Pricing, /shop',
        },
        { id: 'p2', message: 'Off popup', enabled: false },
      ],
    });
    expect(ok.status).toBe(200);
    expect(ok.body.config.popups[0]).toMatchObject({ repeat: 'visit', scrollPct: 50 });
    const cfg = (await pub.get(P('/config'))).body.config;
    expect(cfg.ratingAuto).toBe(true);
    expect(cfg.popups).toEqual([
      {
        id: 'p1',
        message: 'Questions about prices?',
        trigger: 'time',
        delaySec: 5,
        scrollPct: 50,
        pages: ['/pricing', '/shop'],
        repeat: 'visit',
      },
    ]);
  });

  it('counts popup views and clicks, and a chat started from a popup opens with its message', async () => {
    expect((await pub.post(P('/popup')).send({ id: 'p1', event: 'shown' })).status).toBe(200);
    await pub.post(P('/popup')).send({ id: 'p1', event: 'shown' });
    await pub.post(P('/popup')).send({ id: 'p1', event: 'clicked' });
    await pub.post(P('/popup')).send({ id: 'p2', event: 'shown' }); // disabled: not counted
    const s = await pub
      .post(P('/session'))
      .send({ visitorId: 'visitor-popup-000001', popup: 'p1' });
    expect(s.status).toBe(200);
    expect(s.body.messages[0]).toMatchObject({ from: 'bot', text: 'Questions about prices?' });
    const conv = await db('conversations').where({ public_id: s.body.conversationId }).first();
    expect(conv.popup_id).toBe('p1');
    const stats = (await a.get(W(`/bots/${botId}/widget`))).body.popupStats;
    expect(stats).toEqual({ p1: { shown: 2, clicked: 1, chats: 1 } });
    const sat = await csat(wsRow.id, period({ range: '7d' }));
    expect(sat.popupChats).toBe(1);
  });

  it('asks website visitors to rate when the chat ends, and alerts on a bad rating', async () => {
    const s = await pub.post(P('/session')).send({ visitorId: 'visitor-rate-0000001' });
    const token = s.body.token;
    expect(s.body.askRating).toBe(false);
    await pub.post(P('/messages')).set('x-widget-token', token).send({ text: 'Are you open now?' });
    let poll = await pub.get(P('/messages')).set('x-widget-token', token);
    expect(poll.body.askRating).toBe(false); // still talking
    // The team closes it from the inbox.
    const closed = await a
      .patch(W(`/inbox/conversations/${s.body.conversationId}`))
      .send({ status: 'closed' });
    expect(closed.status).toBe(200);
    poll = await pub.get(P('/messages')).set('x-widget-token', token);
    expect(poll.body.askRating).toBe(true);

    const r = await pub
      .post(P('/rating'))
      .set('x-widget-token', token)
      .send({ rating: 2, comment: 'Too slow' });
    expect(r.status).toBe(200);
    poll = await pub.get(P('/messages')).set('x-widget-token', token);
    expect(poll.body.askRating).toBe(false);
    const conv = await db('conversations').where({ public_id: s.body.conversationId }).first();
    expect(conv.rating_at).toBeTruthy();
    const note = await db('notifications')
      .where({ workspace_id: wsRow.id, type: 'low_rating' })
      .orderBy('id', 'desc')
      .first();
    expect(note.title).toMatch(/rated a chat 2\/5/);
    expect(note.body).toMatch(/Too slow/);

    const detail = await a.get(W(`/inbox/conversations/${s.body.conversationId}`));
    expect(detail.body.conversation ?? detail.body).toBeTruthy();
    const list = await a.get(W('/inbox/conversations?folder=closed'));
    const row = list.body.conversations.find((c) => c.id === s.body.conversationId);
    expect(row).toMatchObject({ rating: 2, ratingComment: 'Too slow' });

    const sat = await csat(wsRow.id, period({ range: '7d' }));
    expect(sat).toMatchObject({ rated: 1, score: 0, average: 2 });
    expect(sat.breakdown).toEqual([0, 1, 0, 0, 0]);
    expect(sat.low[0]).toMatchObject({ rating: 2, comment: 'Too slow' });
    const ov = await a.get(W('/analytics?range=7d'));
    expect(ov.body.overview.satisfaction.rated).toBe(1);
  });

  it('asks quiet website visitors after a few messages', async () => {
    const s = await pub.post(P('/session')).send({ visitorId: 'visitor-quiet-000001' });
    const token = s.body.token;
    await pub.post(P('/messages')).set('x-widget-token', token).send({ text: 'Hi' });
    await pub
      .post(P('/messages'))
      .set('x-widget-token', token)
      .send({ text: 'Do you deliver to Yaba?' });
    const conv = await db('conversations').where({ public_id: s.body.conversationId }).first();
    await db('conversations')
      .where({ id: conv.id })
      .update({ last_message_at: new Date(Date.now() - 5 * 60_000) });
    const poll = await pub.get(P('/messages')).set('x-widget-token', token);
    expect(poll.body.askRating).toBe(true);
    // Turned off in the widget settings: no card.
    await a.patch(W(`/bots/${botId}/widget`)).send({ ratingAuto: false });
    expect((await pub.get(P('/messages')).set('x-widget-token', token)).body.askRating).toBe(false);
    await a.patch(W(`/bots/${botId}/widget`)).send({ ratingAuto: true });
  });

  it('asks on WhatsApp when a chat closes and records a 1–5 reply without an AI answer', async () => {
    const ch = (
      await a.post(W('/channels/connect')).send({ provider: 'demo', type: 'whatsapp', botId })
    ).body.channel;
    await a.post(W(`/channels/${ch.id}/simulate`)).send({ from: '08031234567', text: 'Hello' });
    await runJobs();
    const chRow = await db('channels').where({ public_id: ch.id }).first();
    let conv = await db('conversations')
      .where({ channel_id: chRow.id })
      .orderBy('id', 'desc')
      .first();
    const before = mockOutbox.length;
    await a.patch(W(`/inbox/conversations/${conv.public_id}`)).send({ status: 'closed' });
    const job = await db('jobs').where({ name: 'csat.ask' }).orderBy('id', 'desc').first();
    expect(job).toBeTruthy();
    await runJobs();
    conv = await db('conversations').where({ id: conv.id }).first();
    expect(conv.rating_asked_at).toBeTruthy();
    expect(conv.status).toBe('closed');
    const asked = mockOutbox.slice(before).find((m) => /How did we do/.test(m.text ?? ''));
    expect(asked).toMatchObject({ kind: 'whatsapp', to: '+2348031234567' });
    // Asking twice does nothing.
    expect(await askOnChannel(conv.id)).toBeNull();

    const botReplies = async () =>
      db('messages').where({ conversation_id: conv.id, sender: 'bot' }).count({ n: '*' }).first();
    const n0 = Number((await botReplies()).n);
    await a.post(W(`/channels/${ch.id}/simulate`)).send({ from: '08031234567', text: '5' });
    await runJobs();
    conv = await db('conversations').where({ id: conv.id }).first();
    expect(conv.rating).toBe(5);
    expect(conv.status).toBe('closed');
    expect(Number((await botReplies()).n)).toBe(n0); // no AI reply to "5"
    const thanks = await db('messages')
      .where({ conversation_id: conv.id, sender: 'system' })
      .orderBy('id', 'desc')
      .first();
    expect(thanks.body).toMatch(/Thank you/);

    // Turned off for messaging apps: no question.
    await a.patch(W('/inbox/settings')).send({ csatChannels: false });
    await a.post(W(`/channels/${ch.id}/simulate`)).send({ from: '08039999999', text: 'Hi again' });
    await runJobs();
    const other = await db('conversations')
      .where({ channel_id: chRow.id })
      .orderBy('id', 'desc')
      .first();
    await a.patch(W(`/inbox/conversations/${other.public_id}`)).send({ status: 'closed' });
    await runJobs();
    expect((await db('conversations').where({ id: other.id }).first()).rating_asked_at).toBeNull();
    await a.patch(W('/inbox/settings')).send({ csatChannels: true });
  });
});
