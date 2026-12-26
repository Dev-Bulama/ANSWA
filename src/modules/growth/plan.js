/**
 * "Describe who you want" (D-165): turns a sentence like
 *   "Find private secondary schools in Accra, Ghana, that may need school management software.
 *    Prioritise schools without modern student portals and identify their proprietors or ICT managers."
 * into agent settings the owner reviews before saving: categories, places, the service to promote,
 * decision-makers, lead filter and how many prospects. The rules always work; with AI the model fills
 * the same fields from allowed lists only.
 */
import { env } from '../../config/env.js';
import { aiText } from '../toolkit/ai.js';
import { CATEGORIES, CATEGORY_KEYS } from './catalog.js';
import { THEMES, themesIn } from './icp.js';

// Words people use for each kind of business (beyond the catalogue labels).
const CATEGORY_WORDS = {
  hospital: /\bhospitals?\b/i,
  care_home:
    /\b(nursing homes?|retirement (homes?|residences?|communit(y|ies))|long[- ]term care|care homes?|assisted living|senior living|old people'?s homes?|elder(ly)? ?care homes?)\b/i,
  group_home: /\bgroup homes?\b/i,
  rehab: /\b(rehab(ilitation)?( cent(er|re)s?| facilit(y|ies)| clinics?)?)\b/i,
  day_program:
    /\b(adult day( programs?| programmes?| cent(er|re)s?| care)?|day programs? for seniors|senior day( programs?| cent(er|re)s?)?)\b/i,
  school:
    /\b(schools?|colleges?|academ(y|ies)|secondary|primary|nurser(y|ies)|universit(y|ies)|polytechnics?)\b/i,
  clinic: /\b(clinics?|hospitals?|medical cent(er|re)s?|diagnostic|labs?|dental|dentists?)\b/i,
  hotel: /\b(hotels?|guest ?houses?|resorts?|lodges?|short.?lets?|apartments? (hotel|suites))\b/i,
  restaurant:
    /\b(restaurants?|eater(y|ies)|caf(e|é)s?|bakery|bakeries|lounges?|bars?|food (vendors?|business))\b/i,
  salon: /\b(salons?|barbers?|barbing|spas?|beauty|nail)\b/i,
  realestate:
    /\b(real estate|estate agents?|property (developers?|managers?)|realtors?|developers? of estates?)\b/i,
  gym: /\b(gyms?|fitness)\b/i,
  shop: /\b(shops?|stores?|retail(ers)?|supermarkets?|boutiques?|e-?commerce)\b/i,
  auto: /\b(auto|mechanics?|car (dealers?|wash|repair)|garages?)\b/i,
  pharmacy: /\b(pharmac(y|ies)|chemists?)\b/i,
  professional:
    /\b(law firms?|lawyers?|accountants?|consult(ants|ing|ancies)|agenc(y|ies)|firms?|companies|smes?|businesses|corporates?|organi[sz]ations?)\b/i,
  events: /\b(event (planners?|centres?|centers?|halls?)|wedding|caterers?)\b/i,
  it: /\b(tech (companies|startups?)|software (companies|firms)|startups?)\b/i,
};
const ROLE_WORDS =
  /\b(proprietors?|proprietress|principals?|head ?teachers?|administrators?|ict managers?|it managers?|it directors?|ctos?|ceos?|founders?|owners?|managing directors?|mds?|operations managers?|marketing managers?|procurement (officers?|managers?)|hr managers?|bursars?|registrars?|directors?)\b/gi;

const singular = (r) =>
  r
    .toLowerCase()
    .replace(/ies$/, 'y')
    .replace(/(s)$/, '')
    .replace(/^mds?$/, 'managing director')
    .replace(/^ctos?$/, 'CTO')
    .replace(/^ceos?$/, 'CEO')
    .replace(/\bit\b/, 'IT')
    .replace(/\bict\b/, 'ICT');

/** Places named after "in"/"around"/"across" (up to the next clause). */
export function placesIn(text) {
  const out = [];
  const re =
    /\b(?:in|around|across|within|near)\s+((?:[A-Z][\p{L}'.-]+(?:\s+[A-Z][\p{L}'.-]+)*)(?:\s*,\s*[A-Z][\p{L}'.-]+(?:\s+[A-Z][\p{L}'.-]+)*)?)/gu;
  for (const m of String(text).matchAll(re)) {
    for (const part of m[1].split(/\s+and\s+/)) {
      const p = part.trim().replace(/[.,]$/, '');
      if (p.length >= 2 && !out.includes(p)) out.push(p);
    }
  }
  // "Lagos, Abuja and Port Harcourt": a list after the first place.
  return out.slice(0, 20);
}

/** The kind of business a piece of text is about (first match), else null. */
export function categoryOf(text) {
  return Object.entries(CATEGORY_WORDS).find(([, re]) => re.test(String(text ?? '')))?.[0] ?? null;
}

/** The rules-only reading of the sentence. */
export function heuristicPlan(text) {
  const t = String(text ?? '');
  const categories = Object.entries(CATEGORY_WORDS)
    .filter(([, re]) => re.test(t))
    .map(([k]) => k)
    .filter((k) => CATEGORY_KEYS.includes(k));
  // Catalogue labels too ("salons", "gyms").
  for (const c of CATEGORIES)
    if (
      !categories.includes(c.key) &&
      new RegExp(`\\b${c.label.replace(/[^a-z ]/gi, '').split(' ')[0]}`, 'i').test(t)
    )
      categories.push(c.key);
  const roles = [...new Set([...t.matchAll(ROLE_WORDS)].map((m) => singular(m[0])))].slice(0, 6);
  const themes = themesIn(t);
  const service =
    t
      .match(
        /\b(?:need|needs|want|wants|use|using|buy|for)\s+(?:a\s+|an\s+|our\s+)?([a-z][a-z /&-]{3,60}?)(?:[.,;]|\s+(?:and|prioriti|identify|find|focus)|$)/i,
      )?.[1]
      ?.trim() ??
    THEMES.find((x) => x.key === themes[0])?.label ??
    '';
  const count =
    Number(
      t.match(
        /\b(\d{2,4})\s+(?:prospects|leads|businesses|companies|schools|clinics|hotels)/i,
      )?.[1],
    ) || null;
  const quality = /\bhot\b|ready to buy|actively looking|urgent/i.test(t)
    ? 'hot'
    : /\bwarm\b|qualified|priorit/i.test(t)
      ? 'warm'
      : 'all';
  const prioritise = t.match(/\bprioriti[sz]e\s+([^.]{5,160})/i)?.[1]?.trim() ?? '';
  return {
    categories: categories.slice(0, 8),
    places: placesIn(t),
    service,
    roles,
    quality,
    prospectTarget: count,
    idealCustomer: (prioritise
      ? `${t.split(/\bprioriti[sz]e\b/i)[0].trim()} Prioritise ${prioritise}.`
      : t
    ).slice(0, 400),
    themes,
    builtWith: 'rules',
  };
}

const SYSTEM = `Turn a business owner's description of who they want to reach into search settings.
Use only what they said. Answer only with JSON:
{"categories": [allowed category keys, max 8], "places": ["City, Country", ... max 20],
 "service": "the service they want to promote (short)", "roles": [decision-maker job titles, max 6],
 "quality": "all" | "warm" | "hot", "prospectTarget": number or null,
 "idealCustomer": "one or two sentences describing the ideal prospect and what to prioritise"}`;

/** Settings suggested from the owner's sentence (nothing is saved here). */
export async function planSearch(ws, text) {
  const rules = heuristicPlan(text);
  if (env.DEMO_MODE === 'on') return rules;
  const out = await aiText(ws, {
    system: SYSTEM,
    prompt: `Allowed category keys: ${CATEGORY_KEYS.join(', ')}\n\nDescription: ${String(text).slice(0, 1500)}`,
    maxTokens: 400,
  }).catch(() => null);
  let ai;
  try {
    const m = String(out ?? '').match(/\{[\s\S]*\}/);
    ai = m ? JSON.parse(m[0]) : null;
  } catch {
    ai = null;
  }
  if (!ai) return rules;
  const list = (v, max, allowed) =>
    (Array.isArray(v) ? v : [])
      .map((x) =>
        String(x ?? '')
          .trim()
          .slice(0, 120),
      )
      .filter((x) => x && (!allowed || allowed.includes(x)))
      .slice(0, max);
  const categories = list(ai.categories, 8, CATEGORY_KEYS);
  const places = list(ai.places, 20);
  return {
    categories: categories.length ? categories : rules.categories,
    places: places.length ? places : rules.places,
    service:
      String(ai.service ?? '')
        .trim()
        .slice(0, 200) || rules.service,
    roles: list(ai.roles, 6).length ? list(ai.roles, 6) : rules.roles,
    quality: ['all', 'warm', 'hot'].includes(ai.quality) ? ai.quality : rules.quality,
    prospectTarget:
      Number.isInteger(ai.prospectTarget) && ai.prospectTarget >= 10
        ? Math.min(5000, ai.prospectTarget)
        : rules.prospectTarget,
    idealCustomer:
      String(ai.idealCustomer ?? '')
        .trim()
        .slice(0, 400) || rules.idealCustomer,
    themes: rules.themes,
    builtWith: 'ai',
  };
}
