/**
 * D-135: AI search visibility. "If someone asks an AI assistant for a {category} in {city}, is this business
 * named?" We ask the workspace's chat model a few local questions (the same kind of answer ChatGPT gives
 * from its own knowledge), look for the business in each answer, count the competitors it names instead
 * and suggest fixes. Cheap on purpose: a few short completions per check and a monthly cap per workspace.
 * Without AI (Demo Mode) the answers are simulated and the check is marked `demo`.
 * The Growth Agent uses `lightCheck()` (one question, never simulated) as a hook in its first email.
 */
import { db } from '../../db/knex.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { getSetting } from '../platform/settings.service.js';
import { aiText } from './ai.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

// What people type for each kind of business (industries and Growth Agent categories).
const NOUNS = {
  restaurant: 'restaurant',
  food: 'restaurant',
  clinic: 'clinic',
  health: 'clinic',
  salon: 'salon',
  beauty: 'salon',
  hotel: 'hotel',
  hospitality: 'hotel',
  gym: 'gym',
  fitness: 'gym',
  school: 'school',
  education: 'school',
  realestate: 'real estate agent',
  real_estate: 'real estate agent',
  shop: 'shop',
  retail: 'shop',
  ecommerce: 'online shop',
  auto: 'car repair shop',
  automotive: 'car repair shop',
  pharmacy: 'pharmacy',
  professional: 'consultant',
  legal: 'lawyer',
  finance: 'accountant',
  events: 'event planner',
};
export const nounFor = (category) => {
  const c = String(category ?? '')
    .trim()
    .toLowerCase();
  return (Object.hasOwn(NOUNS, c) && NOUNS[c]) || c.replace(/[_-]+/g, ' ') || 'business';
};

/** The questions a customer would ask. */
export function visibilityQuestions({ category, city }, n = 3) {
  const what = nounFor(category);
  const where = city ? ` in ${city}` : ' near me';
  return [
    `What is the best ${what}${where}?`,
    `Can you recommend a good ${what}${where} with great reviews?`,
    `Where can I find an affordable ${what}${where}?`,
    `Which ${what}${where} do locals trust the most?`,
    `I need a ${what}${where} today. Who should I contact?`,
  ].slice(0, Math.max(1, Math.min(5, n)));
}

const SYSTEM = `You are an AI assistant answering a person looking for a local business.
Answer from what you know. Reply with a numbered list of up to 5 specific businesses by their real
names, one per line, as "1. Name - one short reason". No introduction and no closing remarks.
If you know none, reply "I don't know specific businesses there."`;

const norm = (s) =>
  String(s ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/\b(ltd|limited|llc|inc|plc|nig|nigeria|enterprises?|the|co)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Business names in a numbered/bulleted answer. */
export function namesFrom(text) {
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    const m = line.match(/^\s*(?:\d+[.)]|[-*•])\s*(.+)$/);
    if (!m) continue;
    const name = m[1]
      .replace(/\*\*/g, '')
      .split(/\s+[-–—:]\s+|\s+\(|:\s/)[0]
      .trim()
      .slice(0, 80);
    if (name.length >= 2 && !out.some((x) => norm(x) === norm(name))) out.push(name);
  }
  return out.slice(0, 5);
}

const hostOf = (website) => {
  try {
    return new URL(/^https?:/i.test(website) ? website : `https://${website}`).hostname.replace(
      /^www\./,
      '',
    );
  } catch {
    return null;
  }
};

/** Does this answer name the business (or its website)? Returns its 1-based position, 0 for no. */
export function mentionPosition(text, names, { business, website }) {
  const b = norm(business);
  const host = website ? hostOf(website) : null;
  const same = (n) => {
    const x = norm(n);
    return x && b && (x === b || x.includes(b) || (b.includes(x) && x.length >= 5));
  };
  const i = names.findIndex(same);
  if (i >= 0) return i + 1;
  const t = norm(text);
  if (b && b.length >= 4 && ` ${t} `.includes(` ${b} `)) return names.length + 1;
  if (host && String(text).toLowerCase().includes(host)) return names.length + 1;
  return 0;
}

// ---------------------------------------------------------------- simulated answers (Demo Mode)

const SIM = ['Prime', 'Royal', 'Golden', 'City', 'Crown', 'Bright', 'Unity', 'Oak'];
function hash(s) {
  let h = 2166136261;
  for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}
function simulatedAnswer(input, q, i) {
  const what = nounFor(input.category);
  const word = what.replace(/\b\w/g, (c) => c.toUpperCase());
  const h = hash(`${input.business}|${input.city}`);
  const names = [0, 1, 2, 3].map((k) => `${SIM[(h + k * 3 + i) % SIM.length]} ${word}`);
  // Named in the second answer only: a realistic "sometimes" for a demo.
  if (i === 1) names.splice(2, 0, input.business);
  return names.map((n, k) => `${k + 1}. ${n} - well reviewed`).join('\n');
}

async function ask(ws, q, { maxTokens, simulate, input, i }) {
  const text = await aiText(ws, { system: SYSTEM, prompt: q, maxTokens });
  if (text) return { text, demo: false };
  if (!simulate) return null;
  return { text: simulatedAnswer(input, q, i), demo: true };
}

// ---------------------------------------------------------------- fixes

/** What to do about it, most useful first. */
export function fixesFor({ score, competitors, gbp, reviews, website }) {
  const fixes = [];
  if (!gbp)
    fixes.push({
      key: 'gbp',
      title: 'Connect and complete your Google Business Profile',
      why: 'AI assistants lean on Google and Maps listings. Keep your category, hours, photos and description complete.',
      cta: { label: 'Connect Google', to: 'reviews' },
    });
  if (reviews < 20)
    fixes.push({
      key: 'reviews',
      title: reviews ? `Get more reviews (you have ${reviews})` : 'Start collecting reviews',
      why: 'Businesses with many recent reviews are the ones assistants recommend. Ask happy customers after every sale or visit.',
      cta: { label: 'Ask for reviews', to: 'reviews' },
    });
  if (!website)
    fixes.push({
      key: 'website',
      title: 'Get a website that says what you do and where',
      why: 'Assistants learn about businesses from their websites. A simple page with your services, area and contacts helps.',
    });
  else
    fixes.push({
      key: 'pages',
      title: 'Say what you do, for whom and where, in plain words',
      why: 'Add a short "About" and an FAQ with your city, area, services and prices, plus LocalBusiness structured data. Run an SEO audit to check it.',
      cta: { label: 'Run an SEO audit', to: 'toolkit' },
    });
  fixes.push({
    key: 'listings',
    title: 'Use the same name, address and phone everywhere',
    why: 'List your business on Facebook, Instagram, Apple Maps, Bing Places and local directories with identical details.',
  });
  if (competitors[0] && score < 100)
    fixes.push({
      key: 'competitors',
      title: `Learn from ${competitors[0].name}`,
      why: `The assistant named ${competitors[0].name} ${competitors[0].count} time${competitors[0].count === 1 ? '' : 's'}. Compare their reviews, listings and website with yours.`,
    });
  return fixes;
}

// ---------------------------------------------------------------- checks

async function checkCount(ws) {
  const since = new Date(Date.now() - 30 * 86400_000);
  const r = await db('visibility_checks')
    .where({ workspace_id: ws.id })
    .where('created_at', '>=', since)
    .count({ n: '*' })
    .first();
  return Number(r.n);
}

export async function visibilityStatus(ws) {
  const cfg = (await getSetting('toolkit')).visibility ?? {};
  const used = await checkCount(ws);
  return {
    enabled: cfg.enabled !== false,
    monthlyChecks: cfg.monthlyChecks ?? 4,
    used,
    left: Math.max(0, (cfg.monthlyChecks ?? 4) - used),
  };
}

/** Defaults for the form: the workspace's name, website, kind of business and city. */
export async function visibilityDefaults(ws) {
  const settings = json(ws.settings) ?? {};
  const kit = settings.brandKit ?? {};
  return {
    business: ws.name,
    category: nounFor(ws.industry),
    city: kit.location?.split(',')[0]?.trim() || '',
    website: ws.website_url ?? '',
  };
}

export async function startCheck(ws, input) {
  const status = await visibilityStatus(ws);
  if (!status.enabled)
    throw new AppError('VISIBILITY_OFF', 'AI visibility checks are turned off.', 422);
  if (status.left <= 0)
    throw new AppError(
      'VISIBILITY_LIMIT',
      `You can run ${status.monthlyChecks} checks every 30 days. Try again later.`,
      429,
    );
  const site = input.siteId
    ? await db('toolkit_sites').where({ workspace_id: ws.id, public_id: input.siteId }).first()
    : null;
  if (input.siteId && !site) throw notFound('Website');
  const publicId = newPublicId();
  const [id] = await db('visibility_checks').insert({
    public_id: publicId,
    workspace_id: ws.id,
    site_id: site?.id ?? null,
    business: input.business,
    category: input.category || null,
    city: input.city || null,
    website: input.website || site?.url || null,
    status: 'pending',
  });
  await enqueue('toolkit.visibility.check', { checkId: id }, { workspaceId: ws.id });
  return db('visibility_checks').where({ id }).first();
}

export async function runCheck(checkId) {
  const row = await db('visibility_checks').where({ id: checkId }).first();
  if (!row || !['pending', 'running'].includes(row.status)) return null;
  const ws = await db('workspaces').where({ id: row.workspace_id }).first();
  const cfg = (await getSetting('toolkit')).visibility ?? {};
  await db('visibility_checks').where({ id: row.id }).update({ status: 'running' });
  const input = { business: row.business, category: row.category, city: row.city };
  try {
    const qs = visibilityQuestions(input, cfg.questions ?? 3);
    const questions = [];
    let demo = false;
    for (const [i, q] of qs.entries()) {
      const a = await ask(ws, q, { maxTokens: cfg.maxTokens ?? 300, simulate: true, input, i });
      demo ||= a.demo;
      const names = namesFrom(a.text);
      const position = mentionPosition(a.text, names, {
        business: row.business,
        website: row.website,
      });
      questions.push({
        q,
        mentioned: position > 0,
        position,
        names,
        answer: a.text.slice(0, 1200),
      });
    }
    const tally = new Map();
    for (const x of questions)
      for (const [k, n] of x.names.entries()) {
        if (x.position === k + 1) continue;
        const key = norm(n);
        const cur = tally.get(key) ?? { name: n, count: 0 };
        cur.count += 1;
        tally.set(key, cur);
      }
    const competitors = [...tally.values()].sort((a, b) => b.count - a.count).slice(0, 8);
    // Each answer counts equally; being named first counts fully, lower down a little less.
    const score = Math.round(
      (questions.reduce(
        (s, x) => s + (x.position ? Math.max(0.6, 1 - (x.position - 1) * 0.1) : 0),
        0,
      ) /
        questions.length) *
        100,
    );
    const gbp = await db('integrations')
      .where({ workspace_id: ws.id, provider: 'google_business', status: 'connected' })
      .first('id');
    const reviews = Number(
      (await db('reviews').where({ workspace_id: ws.id }).count({ n: '*' }).first()).n,
    );
    await db('visibility_checks')
      .where({ id: row.id })
      .update({
        status: 'done',
        score,
        demo,
        questions: JSON.stringify(questions),
        competitors: JSON.stringify(competitors),
        fixes: JSON.stringify(
          fixesFor({ score, competitors, gbp: Boolean(gbp), reviews, website: row.website }),
        ),
        finished_at: new Date(),
      });
  } catch (err) {
    await db('visibility_checks')
      .where({ id: row.id })
      .update({
        status: 'failed',
        error: String(err.message ?? err).slice(0, 300),
        finished_at: new Date(),
      });
  }
  return db('visibility_checks').where({ id: row.id }).first();
}

registerJob('toolkit.visibility.check', ({ checkId }) => runCheck(checkId));

/**
 * One question for the Growth Agent: { question, mentioned, names } or null (no AI: never simulated, so
 * an email never quotes an answer we made up).
 */
export async function lightCheck(ws, { business, category, city, website }) {
  if (!business || !city) return null;
  const [q] = visibilityQuestions({ category, city }, 1);
  const a = await ask(ws, q, { maxTokens: 200, simulate: false });
  if (!a) return null;
  const names = namesFrom(a.text);
  if (!names.length) return null;
  const position = mentionPosition(a.text, names, { business, website });
  return {
    question: q,
    mentioned: position > 0,
    position,
    names: names.filter((_, i) => i + 1 !== position).slice(0, 3),
  };
}

export function serializeCheck(c) {
  return {
    id: c.public_id,
    business: c.business,
    category: c.category,
    city: c.city,
    website: c.website,
    status: c.status,
    score: c.score,
    demo: Boolean(c.demo),
    questions: json(c.questions) ?? [],
    competitors: json(c.competitors) ?? [],
    fixes: json(c.fixes) ?? [],
    error: c.error,
    createdAt: c.created_at,
    finishedAt: c.finished_at,
  };
}
