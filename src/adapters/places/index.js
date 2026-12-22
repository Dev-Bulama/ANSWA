/**
 * Google Places API (New) for review reading (D-145): works for any business with a Google listing,
 * with no Business Profile API approval and no sign-in. Read-only: replies are posted by the owner
 * on Google (we draft them).
 *
 *   search(query)      → [{ id, name, address, rating, total, mapsUrl }]
 *   listings(query)    → up to 20 × { …search fields, website, phone, reviews } for Admin → Review
 *                         leads (D-187; one Text Search call with contact + review fields)
 *   details(placeId)   → { id, name, address, rating, total, mapsUrl, reviews: [{ id, author,
 *                         authorUrl, rating, body, postedAt, url }] }   (Google returns up to 5)
 *
 * Base URL in settings `integrations.googlePlaces.apiBase`; key `integrations.googlePlaces.apiKey`,
 * falling back to the Growth Agent's Places key (`growth.google.apiKey`). Field masks keep each call
 * on the cheapest SKU that has the fields. Tests swap with setPlacesDriverFactory or setProviderFetch.
 */
import { getSetting, getSecret } from '../../modules/platform/settings.service.js';
import { providerFetch } from '../http.js';

let override = null;
export function setPlacesDriverFactory(fn) {
  override = fn;
}

export async function placesKey() {
  return (
    (await getSecret('integrations.googlePlaces.apiKey')) ||
    (await getSecret('growth.google.apiKey'))
  );
}

export async function placesDriver({ demo = false } = {}) {
  if (override) return override({ demo });
  if (demo) return demoPlacesDriver();
  const cfg = (await getSetting('integrations')).googlePlaces ?? {};
  return placesClient(cfg, await placesKey());
}

const placeOf = (p) => ({
  id: p.id,
  name: p.displayName?.text ?? '',
  address: p.formattedAddress ?? '',
  rating: p.rating ?? null,
  total: p.userRatingCount ?? 0,
  mapsUrl: p.googleMapsUri ?? null,
});

const reviewOf = (r) => ({
  id: r.name,
  author: r.authorAttribution?.displayName ?? null,
  authorUrl: r.authorAttribution?.uri ?? null,
  rating: r.rating ?? 0,
  body: r.originalText?.text ?? r.text?.text ?? '',
  postedAt: r.publishTime ?? null,
  url: r.googleMapsUri ?? null,
});

export function placesClient(cfg, apiKey) {
  const base = String(cfg.apiBase || 'https://places.googleapis.com/v1').replace(/\/+$/, '');
  const headers = (mask) => ({
    'content-type': 'application/json',
    'x-goog-api-key': apiKey,
    'x-goog-fieldmask': mask,
  });
  return {
    async search(query) {
      const { json } = await providerFetch(`${base}/places:searchText`, {
        method: 'POST',
        headers: headers(
          'places.id,places.displayName,places.formattedAddress,places.rating,places.userRatingCount,places.googleMapsUri',
        ),
        body: JSON.stringify({ textQuery: query, pageSize: 5 }),
        timeoutMs: 15_000,
      });
      return (json?.places ?? []).map(placeOf);
    },
    async listings(query) {
      const { json } = await providerFetch(`${base}/places:searchText`, {
        method: 'POST',
        headers: headers(
          'places.id,places.displayName,places.formattedAddress,places.rating,places.userRatingCount,places.googleMapsUri,places.websiteUri,places.internationalPhoneNumber,places.nationalPhoneNumber,places.reviews',
        ),
        body: JSON.stringify({ textQuery: query, pageSize: 20 }),
        timeoutMs: 20_000,
      });
      return (json?.places ?? []).map((p) => ({
        ...placeOf(p),
        website: p.websiteUri ?? null,
        phone: p.internationalPhoneNumber ?? p.nationalPhoneNumber ?? null,
        reviews: (p.reviews ?? []).map(reviewOf),
      }));
    },
    async details(placeId) {
      const { json } = await providerFetch(`${base}/places/${encodeURIComponent(placeId)}`, {
        headers: headers(
          'id,displayName,formattedAddress,rating,userRatingCount,googleMapsUri,reviews',
        ),
        timeoutMs: 15_000,
      });
      return {
        ...placeOf(json ?? {}),
        reviews: (json?.reviews ?? []).map(reviewOf),
      };
    },
  };
}

/** Demo Mode: one pretend listing whose reviews change with the day, so syncs find new ones. */
export function demoPlacesDriver() {
  const place = {
    id: 'demo-place-1',
    name: 'Demo Business',
    address: '12 Admiralty Way, Lekki, Lagos',
    rating: 4.6,
    total: 87,
    mapsUrl: null,
  };
  const day = new Date().toISOString().slice(0, 10);
  return {
    async search(query) {
      return [{ ...place, name: String(query).slice(0, 80) || place.name }];
    },
    async listings(query) {
      const what = String(query).slice(0, 60) || 'Business';
      const rows = [
        ['Prime', 2.8, 41, 'Waited two hours and nobody answered my calls.'],
        ['Royal', 3.4, 126, 'Rude staff at the front desk and no reply to my messages.'],
        ['Sunrise', 4.7, 210, null],
        ['City', 3.1, 3, 'Never got a reply.'],
        ['Golden', 3.6, 58, 'Ordered twice, wrong items both times. No one responds on WhatsApp.'],
      ];
      return rows.map(([w, rating, total, bad], i) => ({
        id: `demo-lead-${w.toLowerCase()}`,
        name: `${w} ${what}`,
        address: `${10 + i} Allen Avenue, Ikeja, Lagos`,
        rating,
        total,
        mapsUrl: null,
        website: i === 3 ? null : `https://${w.toLowerCase()}-demo.example`,
        phone: `+234 80${i} 555 01${i}${i}`,
        reviews: bad
          ? [
              {
                id: `r-${i}-1`,
                author: 'Ada N.',
                rating: 1,
                body: bad,
                postedAt: new Date().toISOString(),
              },
              {
                id: `r-${i}-2`,
                author: 'Tunde B.',
                rating: 5,
                body: 'Great when they get it right.',
                postedAt: new Date().toISOString(),
              },
            ]
          : [],
      }));
    },
    async details() {
      return {
        ...place,
        reviews: [
          {
            id: `places/demo-place-1/reviews/${day}-a`,
            author: 'Chioma A.',
            rating: 5,
            body: 'Lovely service and very quick delivery. Will order again!',
            postedAt: new Date().toISOString(),
          },
          {
            id: `places/demo-place-1/reviews/${day}-b`,
            author: 'Bayo O.',
            rating: 2,
            body: 'Nobody picked up when I called on Saturday.',
            postedAt: new Date(Date.now() - 3600e3).toISOString(),
          },
        ],
      };
    },
  };
}
