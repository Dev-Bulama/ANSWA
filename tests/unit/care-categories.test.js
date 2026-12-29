/** D-207: care settings (hospitals, care homes, group homes, rehab, day programs) for home/elder care sellers. */
import { afterEach, describe, expect, it } from 'vitest';
import { setProviderFetch } from '../../src/adapters/http.js';
import { findBusinesses, searchWords } from '../../src/adapters/prospects/index.js';
import { setSecret } from '../../src/modules/platform/settings.service.js';
import { CATEGORY_KEYS, categoryBy } from '../../src/modules/growth/catalog.js';
import { heuristicPlan } from '../../src/modules/growth/plan.js';

const json = (body) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

describe('care settings as kinds of business', () => {
  afterEach(() => setProviderFetch());

  it('lists them and reads them from a plain description', () => {
    for (const k of ['hospital', 'care_home', 'group_home', 'rehab', 'day_program'])
      expect(CATEGORY_KEYS).toContain(k);
    expect(searchWords(categoryBy('care_home'))).toEqual([
      'nursing homes',
      'retirement homes',
      'long-term care homes',
    ]);
    expect(searchWords(categoryBy('gym'))).toEqual(['Gyms & fitness studios']);
    const plan = heuristicPlan(
      'Hospitals, group homes, rehab facilities, nursing homes, retirement homes, long term care homes and adult day programs in Toronto',
    );
    expect(plan.categories).toEqual(
      expect.arrayContaining(['hospital', 'care_home', 'group_home', 'rehab', 'day_program']),
    );
  });

  it('searches Google once per search word and keeps each place once', async () => {
    await setSecret('growth.google.apiKey', 'test-google-key');
    const queries = [];
    try {
      setProviderFetch(async (url, init) => {
        if (String(url).includes('places.googleapis.com')) {
          queries.push(JSON.parse(init.body).textQuery);
          return json({
            places: [
              {
                id: 'same',
                displayName: { text: 'Maple Grove Care' },
                websiteUri: 'https://maplegrove.example',
                addressComponents: [
                  { longText: 'Toronto', shortText: 'Toronto', types: ['locality'] },
                  { longText: 'Canada', shortText: 'CA', types: ['country'] },
                ],
              },
            ],
          });
        }
        return new Response('busy', { status: 504 });
      });
      const r = await findBusinesses({
        categories: [categoryBy('care_home')],
        place: 'Toronto, Ontario',
        limit: 10,
      });
      expect(queries).toEqual([
        'nursing homes in Toronto, Ontario',
        'retirement homes in Toronto, Ontario',
        'long-term care homes in Toronto, Ontario',
      ]);
      expect(r.listings.map((l) => l.sourceRef)).toEqual(['g/same']);
      expect(r.listings[0]).toMatchObject({ category: 'care_home', country: 'CA' });
    } finally {
      await setSecret('growth.google.apiKey', '');
    }
  });

  it('does not blame the free map when Google searched fine and found nothing new', async () => {
    await setSecret('growth.google.apiKey', 'test-google-key');
    try {
      setProviderFetch(async (url) =>
        String(url).includes('places.googleapis.com')
          ? json({ places: [] })
          : new Response('busy', { status: 503 }),
      );
      const r = await findBusinesses({
        categories: [categoryBy('care_home')],
        place: 'Hamilton, Canada',
        limit: 10,
      });
      expect(r.listings).toEqual([]);
      expect(r.notFound).toBeFalsy();
      // Without a working Google search, the map outage is still reported.
      setProviderFetch(async () => new Response('busy', { status: 503 }));
      await expect(
        findBusinesses({ categories: [categoryBy('care_home')], place: 'Hamilton', limit: 10 }),
      ).rejects.toMatchObject({ status: 503 });
    } finally {
      await setSecret('growth.google.apiKey', '');
    }
  });
});
