/** D-145: Google reviews through the Places API (no Business Profile access needed). */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db } from '../helpers/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { setSecret } from '../../src/modules/platform/settings.service.js';

const ok = (body) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

describe('google reviews via places', () => {
  let owner;
  let a;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;

  beforeAll(async () => {
    owner = await makeUser({ name: 'Places Shop', plan: 'pro' });
    a = await loginAs(owner);
  });
  afterEach(() => setProviderFetch(null));
  afterAll(async () => {
    await setSecret('integrations.googlePlaces.apiKey', '');
  });

  it('works in Demo Mode without a key', async () => {
    let r = await a.get(W('/reviews/places'));
    expect(r.body).toMatchObject({ available: false, demo: true, integration: null });
    r = await a.post(W('/reviews/places/search')).send({ query: 'Places Shop Lekki' });
    expect(r.body.demo).toBe(true);
    const id = r.body.places[0].id;
    r = await a.post(W('/reviews/places')).send({ placeId: id, demo: true });
    expect(r.status).toBe(201);
    expect(r.body.integration).toMatchObject({ demo: true, imported: 2 });
    const reviews = (await a.get(W('/reviews?source=google'))).body.reviews;
    expect(reviews).toHaveLength(2);
    expect(reviews.every((x) => x.onGoogle === false && x.replyDraft)).toBe(true);
    // Checking again doesn't duplicate.
    r = await a.post(W('/reviews/places/sync'));
    expect(r.body.integration.imported).toBe(2);
    // The review link is filled in for review requests.
    const ws = await db('workspaces').where({ id: owner.ws.id }).first();
    const settings = typeof ws.settings === 'string' ? JSON.parse(ws.settings) : ws.settings;
    expect(settings.reviews.links.google).toContain('writereview?placeid=demo-place-1');
    expect((await a.delete(W('/reviews/places'))).status).toBe(204);
  });

  it('searches and reads reviews with the platform key and field masks', async () => {
    await setSecret('integrations.googlePlaces.apiKey', 'AIza-test');
    const calls = [];
    setProviderFetch(async (url, init = {}) => {
      calls.push({ url: String(url), headers: init.headers, body: init.body });
      if (String(url).endsWith('places:searchText'))
        return ok({
          places: [
            {
              id: 'ChIJ123',
              displayName: { text: 'Places Shop' },
              formattedAddress: 'Lekki, Lagos',
              rating: 4.4,
              userRatingCount: 31,
            },
          ],
        });
      return ok({
        id: 'ChIJ123',
        displayName: { text: 'Places Shop' },
        formattedAddress: 'Lekki, Lagos',
        rating: 4.4,
        userRatingCount: 31,
        googleMapsUri: 'https://maps.google.com/?cid=1',
        reviews: [
          {
            name: 'places/ChIJ123/reviews/r1',
            rating: 1,
            originalText: { text: 'Very late delivery.' },
            authorAttribution: { displayName: 'Kemi' },
            publishTime: '2026-12-01T10:00:00Z',
            googleMapsUri: 'https://maps.google.com/review/r1',
          },
        ],
      });
    });
    let r = await a.post(W('/reviews/places/search')).send({ query: 'Places Shop' });
    expect(r.body).toMatchObject({ demo: false, places: [{ id: 'ChIJ123', total: 31 }] });
    expect(calls[0].headers['x-goog-api-key']).toBe('AIza-test');
    expect(calls[0].headers['x-goog-fieldmask']).toContain('places.id');
    r = await a.post(W('/reviews/places')).send({ placeId: 'ChIJ123' });
    expect(r.status).toBe(201);
    expect(calls[1].url).toMatch(/\/places\/ChIJ123$/);
    expect(calls[1].headers['x-goog-fieldmask']).toContain('reviews');
    const kemi = (await a.get(W('/reviews?source=google'))).body.reviews.find(
      (x) => x.author === 'Kemi',
    );
    expect(kemi).toMatchObject({
      rating: 1,
      url: 'https://maps.google.com/review/r1',
      onGoogle: false,
    });
    const note = await db('notifications')
      .where({ workspace_id: owner.ws.id, type: 'review_new' })
      .where('title', 'like', '%Kemi%')
      .first();
    expect(note.title).toMatch(/1★ Google review from Kemi/);
  });

  it('explains a refused Google search instead of failing silently', async () => {
    await setSecret('integrations.googlePlaces.apiKey', 'AIza-test');
    setProviderFetch(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              code: 403,
              message:
                'Places API (New) has not been used in project 123 before or it is disabled.',
              status: 'PERMISSION_DENIED',
            },
          }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        ),
    );
    const r = await a.post(W('/reviews/places/search')).send({ query: 'Places Shop Lekki' });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('PLACES_REFUSED');
    expect(r.body.error.message).toMatch(/Enable “Places API \(New\)”/);
    setProviderFetch(null);
    await setSecret('integrations.googlePlaces.apiKey', null);
  });

  it('steps aside when Google Business Profile is connected', async () => {
    await db('integrations').insert({
      workspace_id: owner.ws.id,
      provider: 'google_business',
      status: 'connected',
      config: '{}',
    });
    const r = await a.get(W('/reviews/places'));
    expect(r.body.businessProfile).toBe(true);
    await a.delete(W('/reviews/places'));
    const again = await a.post(W('/reviews/places')).send({ placeId: 'ChIJ123' });
    expect(again.status).toBe(409);
  });
});
