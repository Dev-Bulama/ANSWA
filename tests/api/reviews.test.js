import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, getApp, db, drainJobs } from '../helpers/index.js';
import { emit } from '../../src/lib/events.js';

async function runJobs(rounds = 2) {
  for (let i = 0; i < rounds; i++) {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  }
}
const sitesOf = (html) => [...html.matchAll(/Review us on (\w+)/g)].map((m) => m[1]);

describe('reviews', () => {
  let owner;
  let a;
  let pub;
  let wsRow;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
  const newContact = async (name, phone) => {
    const c = (await a.post(W('/contacts')).send({ name, phone })).body.contact;
    return db('contacts').where({ public_id: c.id }).first();
  };

  beforeAll(async () => {
    owner = await makeUser({ name: 'Review Spa', plan: 'growth' });
    a = await loginAs(owner);
    pub = request(await getApp());
    wsRow = await db('workspaces').where({ id: owner.ws.id }).first();
    await a.patch(W('/receptionist/compliance')).send({ quietHours: { enabled: false } });
    await a.post(W('/channels/connect')).send({ provider: 'demo', type: 'sms' });
  });

  it('validates settings: a public link is required and the message needs {{link}}', async () => {
    expect((await a.put(W('/review-settings')).send({ enabled: true })).status).toBe(422);
    expect((await a.put(W('/review-settings')).send({ message: 'Please review us!' })).status).toBe(
      422,
    );
    expect(
      (await a.put(W('/review-settings')).send({ links: { google: 'http://insecure.example' } }))
        .status,
    ).toBe(422);
    const r = await a.put(W('/review-settings')).send({
      enabled: true,
      delayHours: 0,
      links: {
        google: 'https://g.page/r/review-spa/review',
        facebook: 'https://facebook.com/reviewspa/reviews',
      },
    });
    expect(r.status).toBe(200);
    expect(r.body.settings).toMatchObject({ enabled: true, privateFeedback: true });
  });

  it('asks every customer after a completed booking, with the same public links', async () => {
    const happy = await newContact('Happy Ada', '+2348035550001');
    const unhappy = await newContact('Grumpy Ben', '+2348035550002');
    await emit('booking.completed', {
      workspaceId: wsRow.id,
      bookingId: null,
      contactId: happy.id,
    });
    await emit('order.status_changed', {
      workspaceId: wsRow.id,
      orderId: null,
      status: 'completed',
      contactId: unhappy.id,
    });
    // Not twice within 30 days.
    await emit('booking.completed', {
      workspaceId: wsRow.id,
      bookingId: null,
      contactId: happy.id,
    });
    const { enqueue } = await import('../../src/jobs/queue.js');
    await enqueue('reviews.send', {});
    await runJobs();
    const reqs = await db('review_requests').where({ workspace_id: wsRow.id }).orderBy('id');
    expect(reqs).toHaveLength(2);
    expect(reqs.map((r) => r.status)).toEqual(['sent', 'sent']);
    const msg = await db('messages')
      .where({ workspace_id: wsRow.id })
      .where('body', 'like', 'Hi Happy%')
      .first();
    expect(msg.body).toContain(`/review/${reqs[0].token}`);

    // The page shows both public sites to everyone, before and after feedback, whatever the rating.
    const page = await pub.get(`/review/${reqs[0].token}`);
    expect(sitesOf(page.text)).toEqual(['Google', 'Facebook']);
    const low = await pub
      .post(`/review/${reqs[1].token}`)
      .type('form')
      .send({ rating: '1', comment: 'Cold food' });
    const high = await pub
      .post(`/review/${reqs[0].token}`)
      .type('form')
      .send({ rating: '5', comment: 'Lovely!' });
    expect(sitesOf(low.text)).toEqual(['Google', 'Facebook']);
    expect(sitesOf(high.text)).toEqual(sitesOf(low.text));
    expect(low.text).toMatch(/Thanks for your feedback/);
    expect((await pub.post(`/review/${reqs[1].token}`).type('form').send({})).status).toBe(200); // already sent: no duplicate
    const go = await pub.get(`/review/${reqs[1].token}/go/google`);
    expect(go.status).toBe(302);
    expect(go.headers.location).toBe('https://g.page/r/review-spa/review');
    const after = await db('review_requests').where({ id: reqs[1].id }).first();
    expect(after).toMatchObject({ status: 'clicked', clicked_site: 'google' });
    const list = (await a.get(W('/reviews'))).body;
    expect(list.reviews.map((r) => [r.source, r.rating])).toEqual(
      expect.arrayContaining([
        ['private', 1],
        ['private', 5],
      ]),
    );
    expect(list.stats.requests).toMatchObject({ sent: 2, clicked: 1 });
    expect(
      await db('notifications')
        .where({ workspace_id: wsRow.id, type: 'review_new' })
        .count({ n: '*' })
        .first(),
    ).toMatchObject({ n: 2 });
  });

  it('logs public reviews and drafts replies', async () => {
    const r = await a
      .post(W('/reviews'))
      .send({ source: 'google', author: 'Tolu A.', rating: 2, body: 'Waited 40 minutes.' });
    expect(r.status).toBe(201);
    const d = await a.post(W(`/reviews/${r.body.review.id}/draft`));
    expect(d.body.review.replyDraft).toMatch(/^Hi Tolu, we’re sorry/);
    expect(d.body.review.replyDraft).not.toMatch(/discount|free|change your rating/i);
    const done = await a.patch(W(`/reviews/${r.body.review.id}`)).send({ replied: true });
    expect(done.body.review.repliedAt).toBeTruthy();
    const s = (await a.get(W('/reviews'))).body.stats;
    expect(s).toMatchObject({ average: 2, count: 1, privateFeedback: 2 });
  });

  it('asks chosen customers on demand', async () => {
    const c = await newContact('Past Client', '+2348035550003');
    const r = await a.post(W('/review-requests')).send({ contactIds: [c.public_id] });
    expect(r.body.requested).toBe(1);
    expect((await a.get(W('/review-requests'))).body.requests[0]).toMatchObject({
      status: 'sent',
      source: 'manual',
      channel: 'sms',
    });
  });

  it('asks customers typed in who are not in Contacts yet (D-193)', async () => {
    const r = await a
      .post(W('/review-requests'))
      .send({ people: [{ name: 'Walk-in Ada', phone: '0803 555 0009' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.requested).toBe(1);
    const c = await db('contacts')
      .where({ workspace_id: owner.ws.id, phone_e164: '+2348035550009' })
      .first();
    expect(c?.name).toBe('Walk-in Ada');
    // The same person again reuses the contact.
    await a.post(W('/review-requests')).send({ people: [{ phone: '+2348035550009' }] });
    expect(
      await db('contacts')
        .where({ workspace_id: owner.ws.id, phone_e164: '+2348035550009' })
        .count({ n: '*' })
        .first(),
    ).toMatchObject({ n: 1 });
    const none = await a.post(W('/review-requests')).send({ people: [{ name: 'No details' }] });
    expect(none.status).toBe(422);
  });
});
