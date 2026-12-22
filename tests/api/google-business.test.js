/** D-134: Google Business Profile: reviews in, AI replies out, posts and hours. */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db, drainJobs } from '../helpers/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { gbpClient, toGoogleHours, fromGoogleHours } from '../../src/adapters/gbp/index.js';
import { setSecret, setSetting } from '../../src/modules/platform/settings.service.js';

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('Google Business Profile', () => {
  let owner;
  let a;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
  const runJobs = async () => {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  };

  beforeAll(async () => {
    owner = await makeUser({ name: 'Lekki Grill', plan: 'growth' });
    a = await loginAs(owner);
  });
  afterEach(() => setProviderFetch(null));
  afterAll(async () => {
    await setSetting('integrations', { google: { clientId: '' } });
    await setSecret('integrations.google.clientSecret', null);
  });

  it('pulls Google reviews, answers good ones automatically and drafts the rest', async () => {
    let r = await a.get(W('/reviews/google'));
    expect(r.body).toMatchObject({ available: false, demo: true, integration: null });
    expect((await a.post(W('/reviews/google/connect'))).status).toBe(422);

    r = await a.post(W('/reviews/google/demo'));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.integration.location.title).toBe('Demo Business (Google)');
    await runJobs();

    const reviews = (await a.get(W('/reviews?source=google'))).body.reviews;
    expect(reviews).toHaveLength(3);
    const happy = reviews.find((x) => x.author === 'Tolu A.');
    expect(happy).toMatchObject({ onGoogle: true, rating: 5 });
    expect(happy.repliedAt).toBeTruthy();
    expect(happy.replyText).toMatch(/thank you/i);
    const unhappy = reviews.find((x) => x.author === 'Chidi O.');
    expect(unhappy.repliedAt).toBeNull();
    expect(unhappy.replyDraft).toMatch(/sorry/i);
    const note = await db('notifications')
      .where({ user_id: owner.user.id, type: 'review_new' })
      .first();
    expect(note.title).toMatch(/2★ Google review from Chidi O\./);

    // The owner posts the (edited) reply with one tap.
    r = await a
      .post(W(`/reviews/${unhappy.id}/google-reply`))
      .send({ text: 'Sorry Chidi, Saturday was busy. Your next meal is on us, just ask for Ada.' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.review).toMatchObject({ replyText: expect.stringMatching(/Ada/) });
    expect(r.body.review.repliedAt).toBeTruthy();

    // A second sync imports nothing new.
    await a.post(W('/reviews/google/sync'));
    await runJobs();
    expect((await a.get(W('/reviews?source=google'))).body.reviews).toHaveLength(3);
    const g = (await a.get(W('/reviews/google'))).body.integration;
    expect(g.totals).toEqual({ imported: 3, replied: 2 });

    // Switches, posts, hours.
    r = await a.patch(W('/reviews/google')).send({ autoReplyMin: 5 });
    expect(r.body.integration.autoReplyMin).toBe(5);
    r = await a.post(W('/reviews/google/posts')).send({ summary: 'Free delivery this weekend!' });
    expect(r.status).toBe(201);
    r = await a.put(W('/reviews/google/hours')).send({
      periods: [
        { day: 'MONDAY', open: '08:00', close: '20:00' },
        { day: 'SATURDAY', open: '10:00', close: '23:00' },
      ],
    });
    expect(r.body.integration.location.hours).toHaveLength(2);
    expect((await a.put(W('/reviews/google/hours')).send({ periods: [{ day: 'X' }] })).status).toBe(
      422,
    );

    // Manual reviews can't be posted to Google.
    const manual = await a.post(W('/reviews')).send({ source: 'facebook', rating: 5 });
    r = await a.post(W(`/reviews/${manual.body.review.id}/google-reply`)).send({ text: 'Thanks!' });
    expect(r.status).toBe(422);

    expect((await a.delete(W('/reviews/google'))).status).toBe(204);
    expect((await a.get(W('/reviews/google'))).body.integration).toBeNull();
  });

  it('hides the Google buttons from businesses until verified, but not from testers (D-184)', async () => {
    await setSetting('integrations', { google: { clientId: 'cid.apps.googleusercontent.com' } });
    await setSecret('integrations.google.clientSecret', 'shh');
    expect((await a.get(W('/reviews/google'))).body.available).toBe(true);
    expect((await a.get(W('/staff'))).body.googleConfigured).toBe(true);

    await setSetting('integrations', {
      google: { calendarEnabled: false, testers: [] },
      googleBusiness: { enabled: false },
    });
    expect((await a.get(W('/reviews/google'))).body.available).toBe(false);
    expect((await a.post(W('/reviews/google/connect'))).status).toBe(422);
    expect((await a.get(W('/staff'))).body.googleConfigured).toBe(false);

    await setSetting('integrations', { google: { testers: [owner.user.email.toUpperCase()] } });
    expect((await a.get(W('/reviews/google'))).body.available).toBe(true);
    expect((await a.get(W('/staff'))).body.googleConfigured).toBe(true);

    await setSetting('integrations', {
      google: { clientId: '', calendarEnabled: true, testers: [] },
      googleBusiness: { enabled: true },
    });
    await setSecret('integrations.google.clientSecret', null);
  });

  it('Free plan: 2 Google review replies a month, then a drafted reply and an upgrade prompt (D-185)', async () => {
    const free = await makeUser({ name: 'Free Grill', plan: 'free' });
    const f = await loginAs(free);
    const F = (p) => `/api/w/${free.ws.public_id}${p}`;
    let r = await f.get(F('/reviews/google'));
    expect(r.body.replies).toEqual({ max: 2, used: 0, left: 2 });
    expect((await f.post(F('/reviews/google/demo'))).status).toBe(200);
    await runJobs();
    // The 5★ and 4★ reviews were answered automatically: that's the month's two.
    const reviews = (await f.get(F('/reviews?source=google'))).body.reviews;
    expect(reviews.filter((x) => x.repliedAt)).toHaveLength(2);
    r = await f.get(F('/reviews/google'));
    expect(r.body.replies).toEqual({ max: 2, used: 2, left: 0 });
    // A third reply needs an upgrade; editing one already on Google doesn't count again.
    const unhappy = reviews.find((x) => x.author === 'Chidi O.');
    r = await f.post(F(`/reviews/${unhappy.id}/google-reply`)).send({ text: 'Sorry Chidi!' });
    expect(r.status).toBe(402);
    expect(r.body.error.details.limit).toBe('google_review_replies');
    const happy = reviews.find((x) => x.author === 'Tolu A.');
    r = await f.post(F(`/reviews/${happy.id}/google-reply`)).send({ text: 'Thanks Tolu!!' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await f.get(F('/billing'))).body.usage.google_review_replies).toBe(2);
    const plans = (await f.get(F('/billing/plans'))).body.plans ?? [];
    if (plans.length)
      expect(plans.find((p) => p.code === 'free').limits.google_review_replies).toBe(2);
  });

  it('answers reviews that were already on Google, from a chosen rating up (D-186)', async () => {
    const u = await makeUser({ name: 'Older Grill', plan: 'growth' });
    const c = await loginAs(u);
    const C = (p) => `/api/w/${u.ws.public_id}${p}`;
    expect((await c.post(C('/reviews/google/demo'))).status).toBe(200);
    await c.patch(C('/reviews/google')).send({ autoReply: false });
    await runJobs();
    let r = await c.get(C('/reviews/google'));
    expect(r.body.unanswered).toEqual({ total: 3, byRating: { 2: 1, 4: 1, 5: 1 } });
    r = await c.post(C('/reviews/google/answer-existing')).send({ minRating: 4 });
    expect(r.body).toEqual({ queued: 2 });
    await runJobs();
    const reviews = (await c.get(C('/reviews?source=google'))).body.reviews;
    expect(
      reviews
        .filter((x) => x.repliedAt)
        .map((x) => x.rating)
        .sort(),
    ).toEqual([4, 5]);
    r = await c.get(C('/reviews/google'));
    expect(r.body.unanswered.total).toBe(1);
    const note = await db('notifications')
      .where({ user_id: u.user.id })
      .where('title', 'like', 'Answered 2 older%')
      .first();
    expect(note).toBeTruthy();
  });

  it('talks to the real Business Profile APIs with the right shapes', async () => {
    const calls = [];
    setProviderFetch(async (url, init = {}) => {
      const u = String(url);
      calls.push({ url: u, method: init.method ?? 'GET', body: init.body ?? null });
      if (u.includes('/token')) return json(200, { access_token: 'at', expires_in: 3600 });
      if (u.endsWith('/accounts')) return json(200, { accounts: [{ name: 'accounts/9' }] });
      if (u.includes('/accounts/9/locations?'))
        return json(200, {
          locations: [
            {
              name: 'locations/1',
              title: 'Lekki Grill',
              storefrontAddress: { addressLines: ['1 Admiralty Way'], locality: 'Lagos' },
              regularHours: {
                periods: [
                  {
                    openDay: 'MONDAY',
                    openTime: { hours: 9 },
                    closeDay: 'MONDAY',
                    closeTime: { hours: 17, minutes: 30 },
                  },
                ],
              },
              metadata: { mapsUri: 'https://maps.google.com/?cid=1' },
            },
          ],
        });
      if (u.includes('/reviews?'))
        return json(200, {
          reviews: [
            {
              name: 'accounts/9/locations/1/reviews/abc',
              reviewId: 'abc',
              reviewer: { displayName: 'Ada' },
              starRating: 'FOUR',
              comment: 'Nice',
              createTime: '2026-12-01T10:00:00Z',
            },
          ],
        });
      return json(200, {});
    });
    const c = gbpClient(
      {
        clientId: 'cid',
        tokenUrl: 'https://oauth2.googleapis.com/token',
        authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
        scope: 'https://www.googleapis.com/auth/business.manage',
        accountsBase: 'https://mybusinessaccountmanagement.googleapis.com/v1',
        infoBase: 'https://mybusinessbusinessinformation.googleapis.com/v1',
        v4Base: 'https://mybusiness.googleapis.com/v4',
      },
      'secret',
    );
    const auth = new URL(c.authUrl({ redirectUri: 'https://x/oauth/google/business', state: 's' }));
    expect(auth.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/business.manage');
    expect(auth.searchParams.get('access_type')).toBe('offline');
    const [loc] = await c.locations('at');
    expect(loc).toMatchObject({
      name: 'locations/1',
      account: 'accounts/9',
      address: '1 Admiralty Way, Lagos',
      hours: [{ day: 'MONDAY', open: '09:00', close: '17:30' }],
    });
    const [rev] = await c.reviews('at', loc);
    expect(rev).toMatchObject({ id: 'abc', rating: 4, author: 'Ada' });
    await c.reply('at', loc, 'abc', 'Thank you!');
    await c.createPost('at', loc, { summary: 'Hi', url: 'https://x.ng' });
    await c.updateHours('at', loc, [{ day: 'FRIDAY', open: '18:00', close: '02:00' }]);
    const put = calls.find((x) => x.method === 'PUT');
    expect(put.url).toBe(
      'https://mybusiness.googleapis.com/v4/accounts/9/locations/1/reviews/abc/reply',
    );
    expect(JSON.parse(put.body)).toEqual({ comment: 'Thank you!' });
    const post = calls.find((x) => x.url.endsWith('/localPosts'));
    expect(JSON.parse(post.body)).toMatchObject({
      topicType: 'STANDARD',
      summary: 'Hi',
      callToAction: { actionType: 'LEARN_MORE', url: 'https://x.ng' },
    });
    const patch = calls.find((x) => x.method === 'PATCH');
    expect(patch.url).toBe(
      'https://mybusinessbusinessinformation.googleapis.com/v1/locations/1?updateMask=regularHours',
    );
    // A night shift closes the next day.
    expect(JSON.parse(patch.body).regularHours.periods[0]).toMatchObject({
      openDay: 'FRIDAY',
      closeDay: 'SATURDAY',
      closeTime: { hours: 2 },
    });
    expect(
      fromGoogleHours(toGoogleHours([{ day: 'MONDAY', open: '09:15', close: '17:00' }])),
    ).toEqual([{ day: 'MONDAY', open: '09:15', close: '17:00' }]);
  });
});
