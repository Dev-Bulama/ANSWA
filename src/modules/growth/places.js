/**
 * "Suggest places" for the Growth Agent (D-196): fills "Where to look" with cities in an area (the owner's
 * words, else the business's own city/country), and flags entries that can't be right, like "Ohio, Canada".
 * With AI the model picks towns that fit the business; without it a built-in list of large cities per
 * country is used. Nothing is saved here: the owner adds what they want, then presses Save.
 */
import { env } from '../../config/env.js';
import { aiText } from '../toolkit/ai.js';
import { brandKit } from '../content/brandkit.js';

const COUNTRY_NAMES = {
  NG: 'Nigeria',
  GH: 'Ghana',
  KE: 'Kenya',
  ZA: 'South Africa',
  CA: 'Canada',
  US: 'USA',
  GB: 'United Kingdom',
  AU: 'Australia',
  NZ: 'New Zealand',
  IE: 'Ireland',
};

// Large cities per country, "City, Region" (region used to narrow "Ontario, Canada" etc.).
const CITIES = {
  NG: [
    'Ikeja, Lagos',
    'Lekki, Lagos',
    'Victoria Island, Lagos',
    'Surulere, Lagos',
    'Yaba, Lagos',
    'Wuse, Abuja',
    'Garki, Abuja',
    'Port Harcourt, Rivers',
    'Ibadan, Oyo',
    'Kano, Kano',
    'Benin City, Edo',
    'Enugu, Enugu',
    'Kaduna, Kaduna',
    'Abeokuta, Ogun',
    'Owerri, Imo',
    'Uyo, Akwa Ibom',
    'Jos, Plateau',
    'Ilorin, Kwara',
    'Warri, Delta',
    'Asaba, Delta',
  ],
  GH: [
    'Accra, Greater Accra',
    'East Legon, Greater Accra',
    'Tema, Greater Accra',
    'Kumasi, Ashanti',
    'Takoradi, Western',
    'Cape Coast, Central',
    'Tamale, Northern',
  ],
  KE: [
    'Nairobi, Nairobi',
    'Westlands, Nairobi',
    'Mombasa, Mombasa',
    'Kisumu, Kisumu',
    'Nakuru, Nakuru',
    'Eldoret, Uasin Gishu',
    'Thika, Kiambu',
  ],
  ZA: [
    'Johannesburg, Gauteng',
    'Sandton, Gauteng',
    'Pretoria, Gauteng',
    'Cape Town, Western Cape',
    'Durban, KwaZulu-Natal',
    'Port Elizabeth, Eastern Cape',
    'Bloemfontein, Free State',
  ],
  CA: [
    'Toronto, Ontario',
    'Mississauga, Ontario',
    'Brampton, Ontario',
    'Hamilton, Ontario',
    'Ottawa, Ontario',
    'London, Ontario',
    'Markham, Ontario',
    'Vaughan, Ontario',
    'Kitchener, Ontario',
    'Windsor, Ontario',
    'Oakville, Ontario',
    'Burlington, Ontario',
    'Oshawa, Ontario',
    'Barrie, Ontario',
    'Guelph, Ontario',
    'Montreal, Quebec',
    'Quebec City, Quebec',
    'Laval, Quebec',
    'Gatineau, Quebec',
    'Vancouver, British Columbia',
    'Surrey, British Columbia',
    'Burnaby, British Columbia',
    'Victoria, British Columbia',
    'Calgary, Alberta',
    'Edmonton, Alberta',
    'Winnipeg, Manitoba',
    'Saskatoon, Saskatchewan',
    'Regina, Saskatchewan',
    'Halifax, Nova Scotia',
    'Moncton, New Brunswick',
    "St. John's, Newfoundland and Labrador",
  ],
  US: [
    'New York, New York',
    'Los Angeles, California',
    'Chicago, Illinois',
    'Houston, Texas',
    'Phoenix, Arizona',
    'Philadelphia, Pennsylvania',
    'San Antonio, Texas',
    'San Diego, California',
    'Dallas, Texas',
    'Austin, Texas',
    'Jacksonville, Florida',
    'Columbus, Ohio',
    'Cleveland, Ohio',
    'Cincinnati, Ohio',
    'Charlotte, North Carolina',
    'Indianapolis, Indiana',
    'Seattle, Washington',
    'Denver, Colorado',
    'Atlanta, Georgia',
    'Miami, Florida',
    'Boston, Massachusetts',
    'Detroit, Michigan',
    'Minneapolis, Minnesota',
    'Las Vegas, Nevada',
    'Baltimore, Maryland',
  ],
  GB: [
    'London, England',
    'Manchester, England',
    'Birmingham, England',
    'Leeds, England',
    'Liverpool, England',
    'Bristol, England',
    'Sheffield, England',
    'Leicester, England',
    'Nottingham, England',
    'Glasgow, Scotland',
    'Edinburgh, Scotland',
    'Cardiff, Wales',
    'Belfast, Northern Ireland',
  ],
  AU: [
    'Sydney, New South Wales',
    'Melbourne, Victoria',
    'Brisbane, Queensland',
    'Perth, Western Australia',
    'Adelaide, South Australia',
    'Gold Coast, Queensland',
    'Canberra, Australian Capital Territory',
    'Newcastle, New South Wales',
  ],
  NZ: [
    'Auckland, Auckland',
    'Wellington, Wellington',
    'Christchurch, Canterbury',
    'Hamilton, Waikato',
    'Tauranga, Bay of Plenty',
    'Dunedin, Otago',
  ],
  IE: [
    'Dublin, Leinster',
    'Cork, Munster',
    'Galway, Connacht',
    'Limerick, Munster',
    'Waterford, Munster',
  ],
};

const US_STATES =
  /\b(alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming)\b/i;
const CA_PROVINCES =
  /\b(ontario|quebec|british columbia|alberta|manitoba|saskatchewan|nova scotia|new brunswick|newfoundland|prince edward island|yukon|nunavut|northwest territories)\b/i;
const NG_STATES =
  /\b(lagos|abuja|fct|rivers|oyo|kano|edo|enugu|kaduna|ogun|imo|akwa ibom|plateau|kwara|delta|anambra|abia|osun|ondo|ekiti|cross river|bayelsa|benue|borno|niger|sokoto)\b/i;

/** Which country a place line names (by country word), or null. */
function countryIn(line) {
  const s = String(line).toLowerCase();
  if (/\b(canada)\b/.test(s)) return 'CA';
  if (/\b(usa|united states|u\.s\.a?\.?)\b/.test(s)) return 'US';
  if (/\b(nigeria)\b/.test(s)) return 'NG';
  if (/\b(united kingdom|uk|england|scotland|wales)\b/.test(s)) return 'GB';
  return null;
}

/**
 * Entries that can't be right: a US state said to be in Canada ("Ohio, Canada"), a Canadian province in
 * the USA, a Nigerian state outside Nigeria. Returns `[{ from, to, why }]`.
 */
export function checkPlaces(lines) {
  const out = [];
  for (const raw of lines ?? []) {
    const line = String(raw).trim();
    if (!line) continue;
    const c = countryIn(line);
    const strip = (s) =>
      s.replace(/,?\s*(canada|usa|united states|nigeria|united kingdom|uk)\s*$/i, '').trim();
    if (c === 'CA' && US_STATES.test(line) && !CA_PROVINCES.test(line))
      out.push({
        from: line,
        to: `${strip(line)}, USA`,
        why: `${line.match(US_STATES)[0]} is a US state, not in Canada`,
      });
    else if (c === 'US' && CA_PROVINCES.test(line) && !US_STATES.test(line))
      out.push({
        from: line,
        to: `${strip(line)}, Canada`,
        why: `${line.match(CA_PROVINCES)[0]} is a Canadian province`,
      });
  }
  return out;
}

/** The country code for an area the owner typed ("Ontario, Canada", "Texas", "Lagos"), else the fallback. */
function areaCountry(area, fallback) {
  const c = countryIn(area);
  if (c) return c;
  if (CA_PROVINCES.test(area)) return 'CA';
  if (US_STATES.test(area)) return 'US';
  if (NG_STATES.test(area)) return 'NG';
  const byName = Object.entries(COUNTRY_NAMES).find(([, n]) =>
    new RegExp(`\\b${n}\\b`, 'i').test(area),
  );
  return byName?.[0] ?? fallback;
}

/** Built-in suggestions: large cities in the area's country, those in the named region first. */
export function builtinPlaces({ area = '', country = 'NG', count = 15, existing = [] }) {
  const c = areaCountry(area, country);
  const list = CITIES[c] ?? [];
  const words = String(area)
    .toLowerCase()
    .split(/[,\s]+/)
    .filter((w) => w.length > 3 && !/^(canada|nigeria|states|united|kingdom|australia)$/.test(w));
  const region = (p) => words.some((w) => p.toLowerCase().includes(w));
  const ordered = [...list.filter(region), ...list.filter((p) => !region(p))];
  const have = new Set(existing.map((e) => String(e).toLowerCase().split(',')[0].trim()));
  const name = COUNTRY_NAMES[c] ?? c;
  return ordered
    .filter((p) => !have.has(p.toLowerCase().split(',')[0].trim()))
    .slice(0, count)
    .map((p) => `${p}, ${name}`);
}

const SYSTEM = `You help a business choose where its sales agent should look for customers.
Answer only with JSON: {"places": ["City, State/Province/Region, Country", ...], "fixes": [{"from": "...", "to": "...", "why": "..."}]}.
Places: real cities or towns (not whole countries or states), inside the requested area, best first for this business.
Fixes: only for listed entries that are wrong (a city in the wrong country, a misspelling); leave correct ones out.`;

/** Suggested places (nothing saved). */
export async function suggestPlaces(
  ws,
  { area = '', count = 15, existing = [], service = '', categories = [] },
) {
  const country = (ws.country ?? 'NG').toUpperCase();
  const location = brandKit(ws).location?.trim();
  const where =
    String(area).trim() ||
    [location, location && countryIn(location) ? null : (COUNTRY_NAMES[country] ?? country)]
      .filter(Boolean)
      .join(', ');
  const fixes = checkPlaces(existing);
  const builtin = () => ({
    places: builtinPlaces({ area: where, country, count, existing }),
    fixes,
    area: where,
    builtWith: 'list',
  });
  if (env.DEMO_MODE === 'on') return builtin();
  const out = await aiText(ws, {
    system: SYSTEM,
    prompt: [
      `Area: ${where}`,
      `How many: ${count}`,
      `Business: ${ws.name}${service ? `, promoting ${service}` : ''}`,
      categories.length ? `Looking for: ${categories.join(', ')}` : '',
      existing.length
        ? `Already listed (don't repeat; check for mistakes):\n${existing.slice(0, 100).join('\n')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n'),
    maxTokens: 700,
  }).catch(() => null);
  let ai;
  try {
    const m = String(out ?? '').match(/\{[\s\S]*\}/);
    ai = m ? JSON.parse(m[0]) : null;
  } catch {
    ai = null;
  }
  if (!ai || !Array.isArray(ai.places)) return builtin();
  const have = new Set(existing.map((e) => String(e).toLowerCase().trim()));
  const places = [
    ...new Set(
      ai.places
        .map((p) =>
          String(p ?? '')
            .trim()
            .slice(0, 120),
        )
        .filter((p) => p.includes(',') && !have.has(p.toLowerCase())),
    ),
  ].slice(0, count);
  const aiFixes = (Array.isArray(ai.fixes) ? ai.fixes : [])
    .filter((f) => f?.from && f?.to && existing.includes(f.from) && f.from !== f.to)
    .map((f) => ({
      from: String(f.from),
      to: String(f.to).slice(0, 120),
      why: String(f.why ?? '').slice(0, 160),
    }));
  const seen = new Set(fixes.map((f) => f.from));
  return {
    places: places.length ? places : builtinPlaces({ area: where, country, count, existing }),
    fixes: [...fixes, ...aiFixes.filter((f) => !seen.has(f.from))],
    area: where,
    builtWith: places.length ? 'ai' : 'list',
  };
}

const NEARBY = `You help a business's sales agent find more customers close to where it already looks.
Answer only with JSON: {"places": ["Area or town, State/Region, Country", ...]}.
Give real neighbourhoods or towns that are next to, or within an hour of, the listed places (inside the
same country), nearest first. Never a whole country or state, never one already listed.`;

/**
 * Places close to the ones the agent already searches (D-220), for when those have nothing new left
 * (or an entry is a whole country/state). AI picks neighbours; without it, the built-in city list of the
 * same country, same state/region first. Nothing is saved here.
 */
export async function nearbyPlaces(ws, existing, { count = 3, near = existing } = {}) {
  const country = (ws.country ?? 'NG').toUpperCase();
  const have = new Set(existing.map((e) => String(e).toLowerCase().split(',')[0].trim()));
  const fresh = (list) =>
    [
      ...new Set(
        list.map((p) =>
          String(p ?? '')
            .trim()
            .slice(0, 120),
        ),
      ),
    ].filter((p) => p.includes(',') && !have.has(p.toLowerCase().split(',')[0].trim()));
  const builtin = () =>
    fresh(
      near.flatMap((p) =>
        builtinPlaces({ area: p, country: areaCountry(p, country), count: count + 5, existing }),
      ),
    ).slice(0, count);
  if (env.DEMO_MODE === 'on' || !near.length) return builtin();
  const out = await aiText(ws, {
    system: NEARBY,
    prompt: `Near: ${near.slice(0, 20).join('; ')}\nAlready listed: ${existing.slice(0, 100).join('; ')}\nHow many: ${count}`,
    maxTokens: 300,
  }).catch(() => null);
  try {
    const m = String(out ?? '').match(/\{[\s\S]*\}/);
    const got = fresh(m ? (JSON.parse(m[0]).places ?? []) : []).slice(0, count);
    return got.length ? got : builtin();
  } catch {
    return builtin();
  }
}
