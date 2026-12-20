/**
 * What the Growth Agent understands about the subscriber's business before it searches (D-165): an
 * Ideal Customer Profile built from the offer, the ideal-customer text, products, services and the
 * knowledge base.
 *
 *   { services, themes, problems, roles, industries, signals, keywords, phrases, builtWith, at }
 *
 * `themes` are the kinds of service we recognise (website, school system, AI support…). Each one says
 * which public signs show a business needs it (`signals`, see signals.js), who decides (`roles`), which
 * kinds of business usually buy it (`industries`, catalog keys) and what to search for to find buyers
 * with real intent (`phrases`: tenders, job posts, "looking for…").
 *
 * The rules below always work (Demo Mode, no AI key). With AI, the model reads the business facts and
 * picks from the same lists, so its answer can't invent categories or signals the agent can't check.
 */
import { env } from '../../config/env.js';
import { aiText } from '../toolkit/ai.js';
import { CATEGORY_KEYS } from './catalog.js';
import { businessContext } from './business.js';
import { SIGNALS } from './signals.js';

export const THEMES = [
  {
    // D-172: artists and music producers looking for shows and bookings.
    key: 'music',
    label: 'Live music & ministrations',
    match:
      /\b(gospel (artist|singer|minister)|music (minister|ministration|producer)|(?<!(make-?up|nail|tattoo|graphic|visual|lash|henna) )artist|singer|musician|songwriter|\bband\b|instrumentalist|saxophonist|keyboardist|drummer|\bdj\b|disc jockey|rapper|hip ?hop|afrobeats?|choir|praise (and|&) worship|worship leader|live (music|performance|band)|music producer|beat ?maker)/i,
    problems: [
      'finding a reliable act for a programme, crusade or convention',
      'live music for weddings, birthdays and corporate events',
      'guest ministers and performers for concerts and conferences',
    ],
    roles: ['pastor', 'events coordinator', 'programme director', 'event planner', 'owner'],
    industries: ['church', 'events', 'nightlife', 'hotel', 'school'],
    signals: [],
    keywords: [
      'gospel artist',
      'live band',
      'music ministration',
      'guest minister',
      'singer for event',
      'performer',
      'DJ',
    ],
    phrases: [
      'looking for gospel artist to minister',
      'need live band for wedding',
      'guest minister music ministration conference',
      'concert lineup call for artists',
      'need a singer for event',
    ],
  },
  {
    key: 'website',
    label: 'Websites',
    match:
      /\bweb ?(site|design|development|developer)s?|landing pages?|wordpress|e-?commerce (site|store)/i,
    problems: [
      'an outdated or slow website',
      'a site that doesn’t work well on phones',
      'no way to enquire or order online',
    ],
    roles: ['owner', 'managing director', 'marketing manager'],
    industries: [
      'restaurant',
      'hotel',
      'school',
      'clinic',
      'realestate',
      'professional',
      'shop',
      'events',
    ],
    signals: [
      'no_website',
      'outdated_site',
      'no_https',
      'not_mobile',
      'no_contact_form',
      'site_coming_soon',
    ],
    keywords: ['website', 'web developer', 'web designer', 'website redesign'],
    phrases: [
      'request for proposal website development',
      'hiring web developer',
      'website redesign tender',
    ],
  },
  {
    key: 'school_system',
    label: 'School management systems',
    match:
      /school (management|portal|software|system)|student (portal|management|information)|result (checker|portal)|e-?learning|\blms\b|admissions? (portal|software)/i,
    problems: [
      'manual student records and results',
      'no online admission',
      'no parent or student portal',
    ],
    roles: ['proprietor', 'principal', 'school administrator', 'ICT manager', 'bursar'],
    industries: ['school', 'tutor'],
    signals: ['no_portal', 'no_online_admission', 'hiring', 'tender', 'outdated_site'],
    keywords: [
      'school management software',
      'student portal',
      'ICT teacher',
      'school administrator',
    ],
    phrases: [
      'school management software tender',
      'school hiring ICT officer',
      'school online admission portal launch',
    ],
  },
  {
    key: 'software',
    label: 'Custom software and business systems',
    match:
      /custom software|software development|business (management )?(software|system)s?|\berp\b|\bcrm\b|inventory (system|software)|automation software|web app(lication)?s?|saas/i,
    problems: [
      'manual processes on paper or spreadsheets',
      'disconnected tools',
      'growing faster than their systems',
    ],
    roles: ['managing director', 'operations manager', 'IT manager', 'CTO'],
    industries: ['professional', 'shop', 'realestate', 'clinic', 'school', 'hotel', 'it'],
    signals: ['hiring', 'tender', 'expansion', 'outdated_site'],
    keywords: ['software developer', 'ERP', 'inventory system', 'digital transformation'],
    phrases: [
      'request for proposal software development',
      'hiring software developer',
      'digital transformation project',
    ],
  },
  {
    key: 'mobile_app',
    label: 'Mobile apps',
    match: /mobile apps?|android|ios app|app development|flutter|react native/i,
    problems: ['no app for repeat customers', 'customers can’t order or book from their phone'],
    roles: ['owner', 'managing director', 'CTO', 'marketing manager'],
    industries: ['restaurant', 'shop', 'gym', 'hotel', 'school', 'clinic'],
    signals: ['no_app', 'hiring', 'expansion', 'tender'],
    keywords: ['mobile app', 'app developer'],
    phrases: ['hiring mobile app developer', 'mobile app development tender'],
  },
  {
    key: 'ai_support',
    label: 'AI customer support and receptionists',
    match:
      /\bai\b|chat ?bots?|live chat|virtual (assistant|receptionist)|receptionist|customer (support|service) (automation|software)|answer(ing)? (calls|enquiries|customers)|whatsapp (automation|bot|business api)|automat(e|ion|ed) (replies|messages|customer)/i,
    problems: [
      'missed calls and late replies to enquiries',
      'no answers outside opening hours',
      'staff tied up answering the same questions',
    ],
    roles: ['owner', 'operations manager', 'customer service manager', 'front desk manager'],
    industries: [
      'clinic',
      'hotel',
      'restaurant',
      'salon',
      'realestate',
      'school',
      'gym',
      'shop',
      'auto',
      'professional',
    ],
    signals: ['no_chat', 'no_whatsapp', 'no_booking', 'hiring_support', 'expansion'],
    keywords: ['customer service', 'receptionist', 'front desk', 'call centre'],
    phrases: [
      'hiring receptionist',
      'hiring customer service representative',
      'call centre outsourcing',
    ],
  },
  {
    key: 'booking',
    label: 'Online booking and appointments',
    match: /\bbook(ing)?s?\b|appointments?|reservations?|scheduling/i,
    problems: ['bookings only by phone', 'no-shows without reminders'],
    roles: ['owner', 'practice manager', 'front desk manager'],
    industries: ['clinic', 'salon', 'hotel', 'gym', 'health_pro', 'restaurant', 'auto'],
    signals: ['no_booking', 'no_chat', 'hiring_support'],
    keywords: ['appointment booking', 'reservations'],
    phrases: ['hiring front desk officer', 'clinic appointment system'],
  },
  {
    key: 'marketing',
    label: 'Marketing, social media and SEO',
    match:
      /marketing|social media|\bseo\b|branding|advertis|content creation|digital agency|google ads|facebook ads/i,
    problems: [
      'few customers finding them online',
      'quiet or missing social media',
      'not showing up on Google',
    ],
    roles: ['owner', 'marketing manager', 'brand manager'],
    industries: ['restaurant', 'hotel', 'salon', 'shop', 'realestate', 'events', 'gym', 'clinic'],
    signals: ['weak_social', 'no_description', 'outdated_site', 'hiring_marketing', 'expansion'],
    keywords: ['digital marketing', 'social media manager'],
    phrases: [
      'hiring social media manager',
      'hiring digital marketing executive',
      'marketing agency tender',
    ],
  },
  {
    key: 'it_support',
    label: 'IT support, networks and security',
    match:
      /it support|network(ing)?|cyber ?security|cctv|managed it|computers? repair|server|cloud (migration|hosting)/i,
    problems: ['no in-house IT', 'unreliable systems or internet', 'security gaps'],
    roles: ['IT manager', 'operations manager', 'administrator', 'managing director'],
    industries: ['school', 'clinic', 'hotel', 'professional', 'shop', 'pharmacy'],
    signals: ['hiring', 'tender', 'expansion', 'no_https'],
    keywords: ['IT support', 'network engineer', 'CCTV'],
    phrases: ['hiring IT support officer', 'IT support tender', 'CCTV installation tender'],
  },
  {
    key: 'finance',
    label: 'Accounting, tax and payroll',
    match: /accounting|bookkeeping|\btax\b|payroll|audit(ing)?|financial (services|advis)/i,
    problems: ['bookkeeping done by hand', 'tax and payroll deadlines'],
    roles: ['owner', 'managing director', 'finance manager'],
    industries: ['shop', 'restaurant', 'professional', 'school', 'clinic', 'hotel'],
    signals: ['hiring_finance', 'expansion', 'tender'],
    keywords: ['accountant', 'bookkeeper', 'payroll'],
    phrases: ['hiring accountant', 'audit services tender'],
  },
  {
    key: 'supplies',
    label: 'Supplies and products for businesses',
    match:
      /suppl(y|ies|ier)|wholesale|distribut|equipment|furniture|uniforms?|stationery|printing|packaging|catering|cleaning|solar|generators?|inverters?|logistics|delivery|courier/i,
    problems: ['reliable supply at a fair price', 'a supplier who delivers on time'],
    roles: ['owner', 'procurement officer', 'operations manager', 'administrator'],
    industries: ['school', 'clinic', 'hotel', 'restaurant', 'shop', 'professional', 'events'],
    signals: ['tender', 'expansion', 'hiring'],
    keywords: ['procurement', 'supplier', 'vendor registration'],
    phrases: ['invitation to tender supply', 'vendor registration', 'request for quotation supply'],
  },
];

export const THEME_KEYS = THEMES.map((t) => t.key);
const byKey = (k) => THEMES.find((t) => t.key === k);
const uniq = (a) => [...new Set(a.filter(Boolean))];

/** The themes a piece of text is about (first match first). Nothing matched: none. */
export function themesIn(text) {
  const t = String(text ?? '');
  return THEMES.filter((x) => x.match.test(t)).map((x) => x.key);
}

/** An ICP from the rules alone (no AI): always available. */
export function heuristicIcp({
  offer = '',
  idealCustomer = '',
  services = [],
  categories = [],
} = {}) {
  const text = [offer, idealCustomer, ...services].join(' \n ');
  let themes = themesIn(text);
  // Booking is part of most AI-support offers; don't let it crowd out more specific themes.
  if (themes.includes('ai_support') && themes.includes('booking') && themes.length > 2)
    themes = themes.filter((k) => k !== 'booking');
  const picked = themes.map(byKey);
  const industries = uniq([...categories, ...picked.flatMap((t) => t.industries)]).filter((k) =>
    CATEGORY_KEYS.includes(k),
  );
  return {
    services: uniq([...services.slice(0, 6), ...picked.map((t) => t.label)]).slice(0, 8),
    themes,
    problems: uniq(picked.flatMap((t) => t.problems)).slice(0, 8),
    roles: uniq([...picked.flatMap((t) => t.roles), 'owner', 'managing director']).slice(0, 8),
    industries: industries.slice(0, 10),
    signals: uniq(picked.flatMap((t) => t.signals)).filter((k) => SIGNALS[k]),
    keywords: uniq(picked.flatMap((t) => t.keywords)).slice(0, 12),
    phrases: uniq(picked.flatMap((t) => t.phrases)).slice(0, 8),
    builtWith: 'rules',
    at: new Date().toISOString(),
  };
}

const ICP_SYSTEM = `You help a business find customers who need what it sells. From the facts given, describe its
ideal customers. Use only the facts; don't invent services. Pick values only from the allowed lists.
Answer only with JSON:
{"services": [short names of what it sells, max 6],
 "themes": [allowed theme keys that describe what it sells],
 "problems": [problems its buyers have that it solves, short phrases, max 6],
 "roles": [job titles of the people who decide to buy, max 6],
 "industries": [allowed category keys of businesses most likely to buy, max 8],
 "signals": [allowed signal keys that would show a business needs it],
 "keywords": [words a buyer would use when asking for it, max 8],
 "phrases": [web searches that would find organisations actively asking for it: tenders, job posts, requests; max 6]}`;

function cleanList(v, max, allowed = null) {
  const out = (Array.isArray(v) ? v : [])
    .map((x) =>
      String(x ?? '')
        .trim()
        .slice(0, 120),
    )
    .filter(Boolean)
    .filter((x) => !allowed || allowed.includes(x));
  return uniq(out).slice(0, max);
}

/** Read the model's answer into an ICP, keeping only allowed keys; null when unusable. */
export function parseIcp(text) {
  try {
    const m = String(text ?? '').match(/\{[\s\S]*\}/);
    const o = m ? JSON.parse(m[0]) : null;
    if (!o || typeof o !== 'object') return null;
    return {
      services: cleanList(o.services, 6),
      themes: cleanList(o.themes, 5, THEME_KEYS),
      problems: cleanList(o.problems, 6),
      roles: cleanList(o.roles, 6),
      industries: cleanList(o.industries, 8, CATEGORY_KEYS),
      signals: cleanList(o.signals, 12, Object.keys(SIGNALS)),
      keywords: cleanList(o.keywords, 8),
      phrases: cleanList(o.phrases, 6),
    };
  } catch {
    return null;
  }
}

/**
 * Build the ICP for an agent's settings. AI when available (one metered call, only when the owner saves
 * or asks), merged over the rules so nothing the rules know is lost.
 */
export async function buildIcp(ws, settings) {
  const biz = await businessContext(ws, settings, settings.idealCustomer ?? '').catch(() => ({
    text: '',
    facts: { products: [], services: [] },
  }));
  const services = [...(biz.facts?.services ?? []), ...(biz.facts?.productNames ?? [])].map((x) =>
    String(x).replace(/\s*\([^)]*\)$/, ''),
  );
  const rules = heuristicIcp({
    offer: settings.offer,
    idealCustomer: settings.idealCustomer,
    services,
    categories: settings.categories ?? [],
  });
  if (env.DEMO_MODE === 'on') return rules;
  const text = await aiText(ws, {
    system: ICP_SYSTEM,
    prompt: [
      `What we offer: ${settings.offer || '(not written yet)'}`,
      settings.idealCustomer ? `Who we want to reach: ${settings.idealCustomer}` : '',
      biz.text ?? '',
      `Allowed theme keys: ${THEME_KEYS.join(', ')}`,
      `Allowed category keys: ${CATEGORY_KEYS.join(', ')}`,
      `Allowed signal keys: ${Object.entries(SIGNALS)
        .map(([k, v]) => `${k} (${v.label})`)
        .join('; ')}`,
    ]
      .filter(Boolean)
      .join('\n'),
    maxTokens: 700,
  }).catch(() => null);
  const ai = text ? parseIcp(text) : null;
  if (!ai) return rules;
  const merge = (k, max) => uniq([...(ai[k] ?? []), ...(rules[k] ?? [])]).slice(0, max);
  return {
    services: merge('services', 8),
    themes: merge('themes', 5),
    problems: merge('problems', 8),
    roles: merge('roles', 8),
    industries: merge('industries', 10),
    signals: merge('signals', 14),
    keywords: merge('keywords', 12),
    phrases: merge('phrases', 8),
    builtWith: 'ai',
    at: new Date().toISOString(),
  };
}

/** The agent's ICP: the saved one, else the rules from its settings (never null). */
export function icpOf(settings) {
  if (settings.icp?.themes) return settings.icp;
  return heuristicIcp({
    offer: settings.offer,
    idealCustomer: settings.idealCustomer,
    categories: settings.categories ?? [],
  });
}
