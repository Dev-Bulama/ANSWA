/**
 * Where the Growth Agent finds businesses (D-100). Each source returns plain listings:
 *   { name, category, website, email, phone, city, country, sourceRef, source, socials?, signals? }
 *
 * - osm (default, free, no key): Nominatim turns the place into a bounding box, then Overpass lists
 *   businesses of the chosen kinds inside it that publish a website or email. Both are community
 *   services with usage policies: one request at a time, an identifying User-Agent, small batches.
 * - brave (optional, admin key): web search for "<kind> in <place>" adds businesses missing from OSM.
 * - demo: deterministic sample businesses (tests and Demo Mode); already enriched, no network.
 *
 * Tests swap the whole thing with `setProspectSource(fn)`; HTTP goes through providerFetch, so
 * `setProviderFetch` works too.
 */
import { providerFetch } from '../http.js';
import { env } from '../../config/env.js';
import { SETTING_DEFAULTS } from '../../config/defaults.js';
import { getSetting, getSecret, brandName } from '../../modules/platform/settings.service.js';
import { logger } from '../../lib/logger.js';

let override = null;
/** Replace discovery in tests: fn({ categories, place, country, limit }) → listings. */
export function setProspectSource(fn) {
  override = fn;
}

let lastOsmCall = 0;

/** Host of a website, without www (matches growth/enrich.js hostOf). */
const hostOfUrl = (url) => {
  try {
    return new URL(/^https?:/i.test(url) ? url : `https://${url}`).hostname
      .replace(/^www\./, '')
      .toLowerCase();
  } catch {
    return null;
  }
};
/**
 * True when the agent already has this listing (`exclude` holds source refs and website hosts). Sources
 * look past known listings so a second run in the same area finds new businesses instead of the same top
 * results again.
 */
export const knownListing = (l, exclude) =>
  Boolean(
    exclude?.size &&
    ((l.sourceRef && exclude.has(l.sourceRef)) ||
      (l.website && exclude.has(hostOfUrl(l.website))) ||
      (l.email && exclude.has(String(l.email).toLowerCase()))),
  );

/** Categories in a different order each run (`rotate`), so every kind gets searched over time. */
const rotated = (list, n = 0) => list.map((_, i) => list[(i + (n % list.length)) % list.length]);

/**
 * Take up to `limit` listings from per-category lists, a fair share from each first, then the rest.
 * @param {object[][]} lists
 */
export function fairMerge(lists, limit) {
  const per = Math.max(1, Math.ceil(limit / Math.max(1, lists.length)));
  const out = lists.flatMap((l) => l.slice(0, per));
  for (const l of lists) for (const x of l.slice(per)) out.push(x);
  return out.slice(0, limit);
}
// Overpass servers that refused us recently (406/429): left alone for a while, as their policy asks.
const coolDown = new Map();

/** OSM services want a User-Agent that names the app and how to reach it. */
async function osmHeaders(cfg) {
  let ua = cfg.osm?.userAgent;
  if (!ua) {
    const brand = (await brandName()).replace(/[^A-Za-z0-9.-]+/g, '') || 'App';
    ua = `${brand}-GrowthAgent/1.0 (+${env.APP_URL})`;
  }
  return { 'user-agent': ua, referer: env.APP_URL };
}

/** Plain-words reason for a failed map search (never the server's HTML page). */
export function osmProblem(err) {
  const s = Number(err?.status);
  if (err?.source === 'google') {
    if (s === 400 || s === 401 || s === 403)
      return 'Google Places refused the platform’s key (we’ve told the admin: it needs “Places API (New)” enabled), so only the free map was searched';
    if (s === 429) return 'Google Places usage limit reached for today';
    return 'Google Places is busy';
  }
  if (s === 406 || s === 403 || s === 429)
    return 'the free map service is limiting requests from this server';
  if (s >= 500 || /timeout|abort/i.test(String(err?.message)))
    return `the free map service is busy (${s || 'no answer in time'})`;
  return String(err?.message ?? 'unknown error')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/** Keep the search box to a city-sized area around the place's centre. */
export function clampBox(box, center, maxSpan) {
  const span = Math.max(0.05, Number(maxSpan) || 0.6);
  if (box.north - box.south <= span && box.east - box.west <= span)
    return { ...box, clamped: false };
  const lat = center?.lat ?? (box.north + box.south) / 2;
  const lon = center?.lon ?? (box.east + box.west) / 2;
  const h = span / 2;
  return { ...box, south: lat - h, north: lat + h, west: lon - h, east: lon + h, clamped: true };
}
async function politeGap(ms) {
  const wait = lastOsmCall + ms - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastOsmCall = Date.now();
}

/** Place name → { south, west, north, east, country, label } via Nominatim. */
export async function geocode(place, cfg) {
  await politeGap(cfg.osm.minGapMs);
  const q = new URLSearchParams({ q: place, format: 'jsonv2', limit: '1', addressdetails: '1' });
  const { json } = await providerFetch(`${cfg.osm.nominatimUrl}?${q}`, {
    headers: { ...(await osmHeaders(cfg)), 'accept-language': 'en' },
    timeoutMs: 15_000,
  });
  const hit = Array.isArray(json) ? json[0] : null;
  if (!hit?.boundingbox) return null;
  const [south, north, west, east] = hit.boundingbox.map(Number);
  const box = clampBox(
    { south, west, north, east },
    { lat: Number(hit.lat), lon: Number(hit.lon) },
    cfg.osm.maxSpanDeg,
  );
  return {
    ...box,
    country: String(hit.address?.country_code ?? '').toUpperCase() || null,
    label: hit.display_name ?? place,
    // A whole country or state: searched around its centre; the agent adds its towns (D-220).
    broad: ['country', 'state', 'region', 'province'].includes(hit.addresstype),
  };
}

/** The plain words in a category's OSM filters: '["amenity"~"^(cafe|bar)$"]' → ['cafe', 'bar']. */
export function osmWords(filters) {
  const out = [];
  for (const f of filters ?? []) {
    const m = String(f).match(/"[^"]+"\s*(=|~)\s*"\^?\(?([^"$)]+)\)?\$?"/);
    if (m) out.push(...m[2].split('|').map((w) => w.replace(/[_:]/g, ' ').trim()));
  }
  return [...new Set(out.filter((w) => /^[a-z ]{3,}$/i.test(w)))];
}

/**
 * Second free source (D-220): Nominatim's own "<kind> in <place>" search, used when every Overpass
 * server is busy. Fewer results (40 a search), but a separate service, so one outage doesn't stop
 * discovery. Only businesses that publish a website, email or phone are kept.
 */
async function nominatimKind(c, box, place, cfg) {
  const out = [];
  for (const word of (osmWords(c.osm).length ? osmWords(c.osm) : [c.label]).slice(0, 3)) {
    await politeGap(cfg.osm.minGapMs);
    const q = new URLSearchParams({
      q: word,
      format: 'jsonv2',
      limit: '40',
      extratags: '1',
      addressdetails: '1',
      viewbox: `${box.west},${box.north},${box.east},${box.south}`,
      bounded: '1',
    });
    const { json } = await providerFetch(`${cfg.osm.nominatimUrl}?${q}`, {
      headers: { ...(await osmHeaders(cfg)), 'accept-language': 'en' },
      timeoutMs: 15_000,
    });
    for (const h of Array.isArray(json) ? json : []) {
      const t = h.extratags ?? {};
      const name = h.name || String(h.display_name ?? '').split(',')[0];
      if (
        !name ||
        !tag(t, 'website', 'contact:website', 'email', 'contact:email', 'phone', 'contact:phone')
      )
        continue;
      out.push(
        ...fromOverpass([{ type: h.osm_type, id: h.osm_id, tags: { ...t, name } }], {
          category: c.key,
          country: String(h.address?.country_code ?? box.country ?? '').toUpperCase() || null,
          city: h.address?.city ?? h.address?.town ?? place.split(',')[0].trim(),
        }),
      );
    }
  }
  return out;
}

/** Overpass QL for businesses of the given tag filters that publish a website or an email. */
export function overpassQuery(filters, box, limit) {
  const bbox = `${box.south},${box.west},${box.north},${box.east}`;
  const hasContact =
    '(if: is_tag("website") || is_tag("contact:website") || is_tag("email") || is_tag("contact:email"))';
  const parts = filters.map((f) => `nwr${f}${hasContact}(${bbox});`).join('');
  return `[out:json][timeout:25];(${parts});out tags center ${Math.min(limit, 300)};`;
}

const tag = (t, ...keys) => keys.map((k) => t[k]).find(Boolean) ?? null;
const SOCIAL_TAGS = {
  facebook: ['contact:facebook', 'facebook'],
  instagram: ['contact:instagram', 'instagram'],
  x: ['contact:twitter', 'twitter'],
  linkedin: ['contact:linkedin', 'linkedin'],
  tiktok: ['contact:tiktok', 'tiktok'],
  whatsapp: ['contact:whatsapp', 'whatsapp'],
};

export function fromOverpass(elements, { category, country, city }) {
  return (elements ?? [])
    .filter((e) => e.tags?.name)
    .map((e) => {
      const t = e.tags;
      const socials = {};
      for (const [k, keys] of Object.entries(SOCIAL_TAGS)) {
        const v = tag(t, ...keys);
        if (v) socials[k] = v;
      }
      return {
        name: t.name,
        category,
        website: tag(t, 'website', 'contact:website', 'url'),
        email: tag(t, 'email', 'contact:email'),
        phone: tag(t, 'phone', 'contact:phone'),
        city: tag(t, 'addr:city') ?? city,
        country: (tag(t, 'addr:country') ?? country ?? '').toUpperCase().slice(0, 2) || null,
        socials,
        source: 'osm',
        sourceRef: `${e.type}/${e.id}`,
      };
    });
}

/** POST a query to the first Overpass server that answers; skips servers cooling down. */
async function overpass(query, cfg) {
  // Saved settings keep their own list: the built-in mirrors are always tried after it (D-220).
  const urls = [
    ...new Set(
      [
        cfg.osm.overpassUrl,
        ...(cfg.osm.overpassFallbacks ?? []),
        SETTING_DEFAULTS.growth.osm.overpassUrl,
        ...SETTING_DEFAULTS.growth.osm.overpassFallbacks,
      ].filter(Boolean),
    ),
  ];
  const headers = {
    ...(await osmHeaders(cfg)),
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json',
  };
  let last = null;
  for (const url of urls) {
    if ((coolDown.get(url) ?? 0) > Date.now()) continue;
    try {
      const { json } = await providerFetch(url, {
        method: 'POST',
        headers,
        body: `data=${encodeURIComponent(query)}`,
        timeoutMs: 40_000,
      });
      return json;
    } catch (err) {
      last = err;
      const s = Number(err.status);
      // Refused: leave this server alone for 30 minutes. Overloaded: a couple of minutes.
      if (s === 406 || s === 429 || s === 403) coolDown.set(url, Date.now() + 30 * 60_000);
      else if (!s || s >= 500) coolDown.set(url, Date.now() + 2 * 60_000);
      else throw err; // a real error in our query: another server won't help
    }
  }
  throw last ?? Object.assign(new Error('busy'), { status: 503 });
}

/** Tests: forget servers that are cooling down. */
export const resetOverpassCoolDown = () => coolDown.clear();

async function osmFind({ categories, place, limit, exclude, rotate = 0 }, cfg) {
  const box = await geocode(place, cfg);
  if (!box) return { listings: [], placeLabel: null, country: null, notFound: true };
  // A wide window per kind (the server returns the same first rows every time), minus what the agent
  // already has; kinds are visited in a rotating order until enough new ones are found.
  const lists = [];
  let total = 0;
  // Overpass busy (every server): the rest of this search goes through Nominatim instead (D-220).
  let busy = null;
  for (const c of rotated(categories, rotate)) {
    if (total >= limit) break;
    let rows;
    if (!busy) {
      await politeGap(cfg.osm.minGapMs);
      try {
        const json = await overpass(overpassQuery(c.osm, box, cfg.osm.window ?? 300), cfg);
        rows = fromOverpass(json?.elements, {
          category: c.key,
          country: box.country,
          city: place.split(',')[0].trim(),
        });
      } catch (err) {
        const s = Number(err.status);
        if (s && s < 500 && ![403, 406, 429].includes(s)) throw err;
        busy = err;
      }
    }
    if (busy) {
      if (cfg.osm.nominatimFallback === false) throw busy;
      rows = await nominatimKind(c, box, place, cfg).catch((err) => {
        throw Object.assign(err, { overpass: busy });
      });
    }
    const fresh = rows.filter((l) => !knownListing(l, exclude));
    lists.push(fresh);
    total += fresh.length;
  }
  return {
    listings: fairMerge(lists, limit),
    placeLabel: box.label,
    country: box.country,
    clamped: box.clamped,
    broad: box.broad,
    via: busy ? 'nominatim' : 'overpass',
  };
}

const GOOGLE_FIELDS = [
  'places.id',
  'places.displayName',
  'places.websiteUri',
  'places.internationalPhoneNumber',
  'places.addressComponents',
  'nextPageToken',
].join(',');

const component = (place, type) =>
  (place.addressComponents ?? []).find((c) => (c.types ?? []).includes(type));

/** What to type into a search box for a kind of business: its own search words, else its label. */
export const searchWords = (c) => (c.queries?.length ? c.queries : [c.label]);

/** Google Places API (New) Text Search: "<category> in <place>", up to 20 a page, 2 pages. */
async function googleFind({ categories, place, limit, exclude, rotate = 0 }, cfg, key) {
  const lists = [];
  let total = 0;
  const per = Math.max(1, Math.ceil(limit / Math.max(1, categories.length)));
  for (const c of rotated(categories, rotate)) {
    if (total >= limit) break;
    const out = [];
    for (const words of searchWords(c)) {
      let pageToken;
      // Up to three pages, skipping businesses already on the list.
      for (let page = 0; page < (cfg.google?.maxPages ?? 3) && out.length < per; page += 1) {
        const { json } = await providerFetch(cfg.google.apiBase, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-goog-api-key': key,
            'x-goog-fieldmask': GOOGLE_FIELDS,
          },
          body: JSON.stringify({
            textQuery: `${words} in ${place}`,
            pageSize: 20,
            languageCode: 'en',
            ...(pageToken ? { pageToken } : {}),
          }),
          timeoutMs: 20_000,
        });
        for (const g of json?.places ?? []) {
          if (!g.websiteUri) continue; // we need a website to find an email and say something useful
          const l = {
            name: String(g.displayName?.text ?? '').slice(0, 200) || g.websiteUri,
            category: c.key,
            website: g.websiteUri,
            email: null,
            phone: g.internationalPhoneNumber ?? null,
            city: component(g, 'locality')?.longText ?? place.split(',')[0].trim(),
            country: component(g, 'country')?.shortText?.toUpperCase() ?? null,
            socials: {},
            source: 'google',
            sourceRef: `g/${g.id}`.slice(0, 120),
          };
          // The same place can come back for two search words (nursing homes, retirement homes).
          if (!knownListing(l, exclude) && !out.some((o) => o.sourceRef === l.sourceRef))
            out.push(l);
        }
        pageToken = json?.nextPageToken;
        if (!pageToken) break;
      }
    }
    lists.push(out);
    total += out.length;
  }
  return fairMerge(lists, limit);
}

async function braveFind({ categories, place, limit, exclude, rotate = 0 }, cfg) {
  const key = await getSecret('growth.brave.apiKey');
  if (!cfg.brave.enabled || !key) return [];
  const out = [];
  for (const c of rotated(categories, rotate)) {
    for (const words of searchWords(c)) {
      // Later result pages (offset) once the first page only holds businesses already on the list.
      for (let offset = 0; offset < 3; offset += 1) {
        const before = out.length;
        const q = new URLSearchParams({
          q: `${words} in ${place}`,
          count: '20',
          offset: String(offset),
        });
        const { json } = await providerFetch(`${cfg.brave.apiBase}?${q}`, {
          headers: { 'x-subscription-token': key, accept: 'application/json' },
        });
        const results = json?.web?.results ?? [];
        for (const r of results) {
          if (
            !r.url ||
            /facebook\.com|instagram\.com|linkedin\.com|yelp\.|tripadvisor\./i.test(r.url)
          )
            continue;
          const l = {
            name:
              String(r.title ?? '')
                .split(/[|–-]/)[0]
                .trim()
                .slice(0, 200) || r.url,
            category: c.key,
            website: r.url,
            email: null,
            city: place.split(',')[0].trim(),
            country: null,
            source: 'brave',
            sourceRef: r.url.slice(0, 120),
          };
          // The same place can come back for two search words (nursing homes, retirement homes).
          if (!knownListing(l, exclude) && !out.some((o) => o.sourceRef === l.sourceRef))
            out.push(l);
        }
        if (out.length > before || results.length < 20 || out.length >= limit) break;
      }
      if (out.length >= limit) break;
    }
    if (out.length >= limit) break;
  }
  return out.slice(0, limit);
}

// ---------------------------------------------------------------- intent search (D-165)

let intentOverride = null;
/** Tests: replace the web search used for intent signals (fn({ query, count }) → results). */
export function setIntentSource(fn) {
  intentOverride = fn;
}

// Job boards, social networks and encyclopaedias: a result there is about a company, not its own site.
const NOT_A_COMPANY_SITE =
  /linkedin\.|indeed\.|jobberman|myjobmag|hotnigerianjobs|ngcareers|glassdoor|brightermonday|careers24|jobzilla|jobberman|facebook\.|instagram\.|twitter\.|\bx\.com|youtube\.|tiktok\.|wikipedia\.|nairaland|reddit\.|quora\.|medium\.com|google\.|bing\.|yelp\.|tripadvisor\.|publicprocurement|etenders|tendersinfo|globaltenders|tendersontime|dgmarket/i;

/**
 * Web results for one intent query (a tender, a job post, a request) as { title, url, description }.
 * Brave Search only (admin key); nothing without it. Demo Mode returns one fixed example.
 */
export async function searchIntent({ query, count = 8 }) {
  if (intentOverride) return intentOverride({ query, count });
  if (env.DEMO_MODE === 'on')
    return [
      {
        title: 'Greenfield College | Request for proposals: school management software',
        url: 'https://greenfield-college.example/news/rfp-school-portal',
        description:
          'Greenfield College invites proposals for a school management software and student portal to replace manual records.',
      },
    ];
  const cfg = await getSetting('growth');
  const key = await getSecret('growth.brave.apiKey');
  if (!cfg.brave.enabled || !key || cfg.intentSearch?.enabled === false) return [];
  const q = new URLSearchParams({ q: query, count: String(Math.min(20, count)) });
  const { json } = await providerFetch(`${cfg.brave.apiBase}?${q}`, {
    headers: { 'x-subscription-token': key, accept: 'application/json' },
  });
  return (json?.web?.results ?? [])
    .filter((r) => r.url && !NOT_A_COMPANY_SITE.test(r.url))
    .map((r) => ({
      title: String(r.title ?? '').slice(0, 200),
      url: String(r.url).slice(0, 500),
      description: String(r.description ?? '')
        .replace(/<[^>]+>/g, '')
        .slice(0, 400),
    }));
}

/**
 * Find businesses the agent doesn't have yet. Returns { listings, placeLabel, country }.
 * `exclude` (source refs, website hosts, emails already on the list) makes every source look past known
 * businesses; `rotate` changes which kind of business is searched first.
 * @param {{categories: {key:string,label:string,osm:string[]}[], place: string, limit: number, exclude?: Set<string>, rotate?: number}} q
 */
let placesAlertAt = 0;
/** The platform's Places key was refused: tell staff (once every 6 hours), since businesses can't fix it. */
async function placesKeyRefused(err) {
  if (Date.now() - placesAlertAt < 6 * 3600_000) return;
  placesAlertAt = Date.now();
  const { notifyStaff } = await import('../../modules/notifications/service.js');
  await notifyStaff({
    type: 'growth.places_key',
    title: 'Google Places refused the Growth Agent key',
    body: `Enable “Places API (New)” for the key (Google Cloud → APIs & Services → Credentials → the key → API restrictions) and make sure billing is on. Google said: ${String(err.message ?? '').slice(0, 200)}`,
    link: '/app/admin/growth',
  });
}

export async function findBusinesses(q) {
  const fresh = (r) =>
    r && !r.notFound
      ? {
          ...r,
          listings: (r.listings ?? [])
            .filter((l) => !knownListing(l, q.exclude))
            .slice(0, q.limit ?? Infinity),
        }
      : r;
  if (override) return fresh(await override(q));
  if (env.DEMO_MODE === 'on') return fresh(demoFind({ ...q, limit: 1000 }));
  const cfg = await getSetting('growth');
  // The Growth Agent's own Places key, else the one saved for Google reviews (same API, D-191).
  const googleKey =
    cfg.google?.enabled !== false
      ? (await getSecret('growth.google.apiKey')) ||
        (await getSecret('integrations.googlePlaces.apiKey'))
      : null;
  let listings = [];
  let country = null;
  let placeLabel = null;
  let clamped = false;
  let broad = false;
  let firstError = null;
  // Google searched this place without trouble: the free map only tops it up, so its outages (and its
  // "place not found") are not the business's problem and aren't reported.
  let googleOk = false;
  if (googleKey) {
    try {
      listings = await googleFind(q, cfg, googleKey);
      country = listings.find((l) => l.country)?.country ?? null;
      googleOk = true;
    } catch (err) {
      err.source = 'google';
      firstError = err;
      if ([400, 401, 403].includes(Number(err.status))) placesKeyRefused(err).catch(() => {});
    }
  }
  // OpenStreetMap: free, tops up Google (or is the only source without a key).
  if (listings.length < q.limit) {
    try {
      const osm = await osmFind({ ...q, limit: q.limit - listings.length }, cfg);
      if (osm.notFound && !listings.length && !firstError && !googleOk) return osm;
      listings = [...listings, ...osm.listings];
      country = country ?? osm.country;
      placeLabel = osm.placeLabel;
      clamped = osm.clamped;
      broad = osm.broad;
    } catch (err) {
      if (googleOk)
        logger.info({ err: err.message, place: q.place }, 'growth: free map top-up skipped');
      else firstError = firstError ?? err;
    }
  }
  if (listings.length < q.limit) listings.push(...(await braveFind(q, cfg).catch(() => [])));
  // Only report a failure when nothing worked.
  if (!listings.length && firstError) throw firstError;
  return { listings: listings.slice(0, q.limit), placeLabel, country, clamped, broad };
}

// ---------------------------------------------------------------- demo

const DEMO_NAMES = {
  restaurant: [
    'Mama Put Kitchen',
    'Jollof Republic',
    'Suya Spot Lekki',
    'The Pepper Pot',
    'Amala Hub',
  ],
  clinic: [
    'Bright Smile Dental',
    'CarePlus Clinic',
    'Victoria Island Family Practice',
    'Wellspring Medical',
  ],
  salon: ['Glow Beauty Lounge', 'Crown Barbers', 'Nails by Tolu'],
  hotel: ['Harbour View Suites', 'Lagoon Guest House'],
  realestate: ['Prime Homes Realty', 'Keystone Properties'],
  school: ['Little Stars Academy', 'Greenfield College'],
  gym: ['Iron Paradise Gym', 'FitLife Studio'],
  shop: ['Ankara Avenue', 'GadgetHub Ikeja', 'Fresh Mart'],
  events: ['Eko Event Centre', 'The Grand Hall Lekki', 'Oriental Gardens Venue'],
  pharmacy: ['MedPlus Corner', 'HealthFirst Pharmacy'],
  professional: ['Okafor & Co Chambers', 'Ledger Accountants'],
  auto: ['Lekki Auto Care', 'Prime Motors'],
};

export function demoFind({ categories, place, limit }) {
  const city = place.split(',')[0].trim() || 'Lagos';
  const out = [];
  for (const c of categories) {
    (DEMO_NAMES[c.key] ?? [`${c.label} One`, `${c.label} Two`]).forEach((name, i) => {
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '');
      out.push({
        name,
        category: c.key,
        website: `https://${slug}.example`,
        email: i % 4 === 3 ? null : `hello@${slug}.example`,
        phone: null,
        city,
        country: 'NG',
        socials: { instagram: `https://instagram.com/${slug}` },
        signals: { hasChat: i % 3 === 0, hasBooking: false, title: name, enriched: true },
        source: 'demo',
        sourceRef: `demo/${slug}`,
      });
    });
  }
  return { listings: out.slice(0, limit), placeLabel: city, country: 'NG' };
}

// ---------------------------------------------------------------- buyer posts (D-171)

let postOverride = null;
/** Tests: replace the search used for public buyer posts (fn({ query, count, freshness }) → results). */
export function setPostSource(fn) {
  postOverride = fn;
}

/**
 * Public posts and pages for one query (social networks, forums, classifieds, the open web) as
 * { title, url, description, age }. Uses the search engine's index of public pages (Brave Search, admin
 * key), so it only sees what anyone could see without logging in, and never scrapes a network directly.
 * Demo Mode returns two fixed examples.
 */
export async function searchPosts({ query, count = 10, freshness = 'pm' }) {
  if (postOverride) return postOverride({ query, count, freshness });
  if (env.DEMO_MODE === 'on')
    return [
      {
        title: 'Please who can recommend a good caterer for my sister’s wedding in Lekki?',
        url: 'https://www.facebook.com/groups/lagosweddings/posts/demo-1',
        description:
          'We need a caterer for about 200 guests on the 14th of next month in Lekki. Budget is flexible. Please drop contacts. Email bride.demo@example.com',
        age: '2 days ago',
      },
      {
        title: 'We offer catering services for all occasions',
        url: 'https://www.instagram.com/p/demo-2',
        description: 'Book us for your weddings and parties. Call 0800 000 0000.',
        age: '1 week ago',
      },
    ];
  const cfg = await getSetting('growth');
  const key = await getSecret('growth.brave.apiKey');
  if (!cfg.brave.enabled || !key) return [];
  const q = new URLSearchParams({ q: query, count: String(Math.min(20, count)) });
  if (freshness) q.set('freshness', freshness);
  const { json } = await providerFetch(`${cfg.brave.apiBase}?${q}`, {
    headers: { 'x-subscription-token': key, accept: 'application/json' },
  });
  return (json?.web?.results ?? [])
    .filter((r) => r.url)
    .map((r) => ({
      title: String(r.title ?? '')
        .replace(/<[^>]+>/g, '')
        .slice(0, 300),
      url: String(r.url).slice(0, 500),
      description: String(r.description ?? '')
        .replace(/<[^>]+>/g, '')
        .slice(0, 600),
      age: r.age ? String(r.age).slice(0, 40) : (r.page_age ?? null),
    }));
}

/** True when web and social-post search can run (demo, or Brave switched on with a key). */
export async function searchReady() {
  if (postOverride || env.DEMO_MODE === 'on') return true;
  const cfg = await getSetting('growth');
  return Boolean(cfg.brave?.enabled && (await getSecret('growth.brave.apiKey')));
}
