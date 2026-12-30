/** OSM discovery (D-100/D-105): identifying User-Agent, Overpass fallback after a 406, big areas clamped. */
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { setProviderFetch } from '../../src/adapters/http.js';
import {
  clampBox,
  findBusinesses,
  osmProblem,
  resetOverpassCoolDown,
} from '../../src/adapters/prospects/index.js';
import { env } from '../../src/config/env.js';
import { setSecret } from '../../src/modules/platform/settings.service.js';

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('OSM business discovery', () => {
  const calls = [];
  afterEach(() => {
    setProviderFetch();
    resetOverpassCoolDown();
    calls.length = 0;
  });
  afterAll(() => setProviderFetch());

  it.skipIf(env.DEMO_MODE === 'on')(
    'names the app, falls back to the second server after a 406, and clamps big areas',
    async () => {
      setProviderFetch(async (url, init) => {
        calls.push({ url: String(url), headers: init.headers, body: init.body });
        if (String(url).includes('nominatim'))
          // Texas: a huge bounding box; its centre point is what we search around.
          return json([
            {
              boundingbox: ['25.8', '36.5', '-106.6', '-93.5'],
              lat: '31.0',
              lon: '-100.0',
              display_name: 'Texas, United States',
              address: { country_code: 'us' },
            },
          ]);
        if (String(url).includes('overpass-api.de'))
          return new Response('<html><title>406 Not Acceptable</title></html>', { status: 406 });
        return json({
          elements: [
            {
              type: 'node',
              id: 1,
              tags: { name: 'Austin Diner', website: 'https://diner.example' },
            },
          ],
        });
      });
      const q = {
        categories: [
          { key: 'restaurant', label: 'Restaurants', osm: ['["amenity"="restaurant"]'] },
        ],
        place: 'Texas',
        limit: 10,
      };
      const r = await findBusinesses(q);
      expect(r.listings.map((l) => l.name)).toEqual(['Austin Diner']);
      expect(r).toMatchObject({ country: 'US', clamped: true });
      const ua = calls[0].headers['user-agent'];
      expect(ua).toMatch(/GrowthAgent\/1\.0 \(\+http/);
      expect(ua).not.toMatch(/Mozilla/);
      expect(ua).toContain(env.APP_URL);
      const servers = calls.slice(1).map((c) => new URL(c.url).host);
      expect(servers).toEqual(['overpass-api.de', 'overpass.private.coffee']);
      // The search box is city-sized around the centre, not the whole state.
      const query = decodeURIComponent(calls[1].body.slice(5));
      expect(query).toContain('(30.8,-100.2,31.2,-99.8)');

      // The refusing server is left alone for a while: the next search goes straight to the fallback.
      calls.length = 0;
      await findBusinesses(q);
      expect(calls.slice(1).map((c) => new URL(c.url).host)).toEqual(['overpass.private.coffee']);
    },
  );

  it.skipIf(env.DEMO_MODE === 'on')(
    'searches with Nominatim when every Overpass server is busy (D-220)',
    async () => {
      setProviderFetch(async (url, init) => {
        const u = String(url);
        calls.push({ url: u, body: init.body });
        if (u.includes('nominatim') && new URL(u).searchParams.get('extratags'))
          return json([
            {
              osm_type: 'node',
              osm_id: 77,
              name: 'Yaba Pharmacy',
              extratags: { website: 'https://yabapharm.example', phone: '+234 801 000 0000' },
              address: { city: 'Lagos', country_code: 'ng' },
            },
            { osm_type: 'node', osm_id: 78, name: 'No Contact Chemist', extratags: {} },
          ]);
        if (u.includes('nominatim'))
          return json([
            {
              boundingbox: ['6.4', '6.6', '3.3', '3.5'],
              lat: '6.5',
              lon: '3.4',
              display_name: 'Yaba, Lagos, Nigeria',
              addresstype: 'suburb',
              address: { country_code: 'ng' },
            },
          ]);
        return new Response('<html>busy</html>', { status: 503 });
      });
      const r = await findBusinesses({
        categories: [{ key: 'pharmacy', label: 'Pharmacies', osm: ['["amenity"="pharmacy"]'] }],
        place: 'Yaba, Lagos',
        limit: 5,
      });
      expect(r.listings).toEqual([
        expect.objectContaining({
          name: 'Yaba Pharmacy',
          website: 'https://yabapharm.example',
          country: 'NG',
          sourceRef: 'node/77',
        }),
      ]);
      expect(r.broad).toBe(false);
      // Every mirror was tried before falling back.
      expect(calls.filter((c) => !c.url.includes('nominatim')).length).toBeGreaterThanOrEqual(3);
      const search = new URL(calls.at(-1).url).searchParams;
      expect(search.get('q')).toBe('pharmacy');
      expect(search.get('bounded')).toBe('1');
    },
  );

  it('uses Google Places first when a key is saved, and keeps going when OSM is down', async () => {
    await setSecret('growth.google.apiKey', 'test-google-key');
    try {
      setProviderFetch(async (url, init) => {
        calls.push({ url: String(url), headers: init.headers, body: init.body });
        if (String(url).includes('places.googleapis.com'))
          return json({
            places: [
              {
                id: 'abc',
                displayName: { text: 'Ikeja Bakes' },
                websiteUri: 'https://ikejabakes.example',
                internationalPhoneNumber: '+234 800 000 0000',
                addressComponents: [
                  { longText: 'Ikeja', shortText: 'Ikeja', types: ['locality'] },
                  { longText: 'Nigeria', shortText: 'NG', types: ['country', 'political'] },
                ],
              },
              { id: 'nosite', displayName: { text: 'No Site' } },
            ],
          });
        return new Response('busy', { status: 504 });
      });
      const r = await findBusinesses({
        categories: [
          { key: 'restaurant', label: 'Restaurants', osm: ['["amenity"="restaurant"]'] },
        ],
        place: 'Ikeja, Lagos',
        limit: 5,
      });
      expect(r.listings).toEqual([
        expect.objectContaining({
          name: 'Ikeja Bakes',
          website: 'https://ikejabakes.example',
          city: 'Ikeja',
          country: 'NG',
          source: 'google',
          sourceRef: 'g/abc',
        }),
      ]);
      const g = calls.find((c) => c.url.includes('places.googleapis.com'));
      expect(g.headers['x-goog-api-key']).toBe('test-google-key');
      expect(g.headers['x-goog-fieldmask']).toContain('places.websiteUri');
      expect(JSON.parse(g.body)).toMatchObject({
        textQuery: 'Restaurants in Ikeja, Lagos',
        pageSize: 20,
      });
    } finally {
      await setSecret('growth.google.apiKey', '');
    }
  });

  it('uses the Google reviews key when the Growth Agent has none of its own (D-191)', async () => {
    await setSecret('integrations.googlePlaces.apiKey', 'reviews-places-key');
    try {
      let seen = null;
      setProviderFetch(async (url, init) => {
        if (String(url).includes('places.googleapis.com')) {
          seen = init.headers['x-goog-api-key'];
          return json({ places: [] });
        }
        return new Response('busy', { status: 504 });
      });
      await findBusinesses({
        categories: [{ key: 'tutor', label: 'Tutors', osm: ['["amenity"="school"]'] }],
        place: 'Yaba, Lagos',
        limit: 5,
      }).catch(() => null);
      expect(seen).toBe('reviews-places-key');
    } finally {
      await setSecret('integrations.googlePlaces.apiKey', '');
    }
  });

  it('reports a bad Google key in plain words', () => {
    expect(osmProblem({ status: 403, source: 'google' })).toMatch(
      /Google Places refused the platform’s key/,
    );
  });

  it('says what went wrong in plain words', () => {
    expect(
      osmProblem({ status: 406, message: '406 <html><body>Not Acceptable</body></html>' }),
    ).toBe('the free map service is limiting requests from this server');
    expect(osmProblem({ status: 504, message: 'x' })).toBe('the free map service is busy (504)');
    expect(osmProblem({ message: '<b>odd</b> failure' })).toBe('odd failure');
  });

  it('leaves small areas alone', () => {
    const box = { south: 6.55, west: 3.3, north: 6.65, east: 3.4 };
    expect(clampBox(box, { lat: 6.6, lon: 3.35 }, 0.6)).toEqual({ ...box, clamped: false });
  });
});
