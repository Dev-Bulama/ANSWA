/**
 * Buyer posts (D-171): public posts where someone is asking for what this business sells ("Please who can
 * recommend a caterer for 200 guests in Lekki?"), on Facebook, Instagram, X, LinkedIn, Reddit, Nairaland,
 * TikTok, Quora, Threads and the open web (forums, classifieds, blogs).
 *
 * How:
 * - Search: the search engine's index of public pages (`searchPosts`, Brave). We never log in to a network or
 *   scrape it, so we only see posts anyone could see; private groups and stories are out of reach.
 * - Check: every result goes through one AI check against the business's own products, services and
 *   knowledge base. Only real buyers stay: the author must be asking to buy or hire (not advertising, not
 *   news, not a staff vacancy), for something this business actually sells, recently. Without AI a strict
 *   rule check does the same with less nuance.
 * - Act: the owner opens the post and replies there with a drafted reply. When the author published an
 *   email address in the post, a prospect is also created (confirmed intent) so the agent can email them.
 */
import crypto from 'node:crypto';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { scoped } from '../../lib/tenantRepo.js';
import { newPublicId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import { AppError } from '../../lib/errors.js';
import { searchPosts } from '../../adapters/prospects/index.js';
import { getSetting } from '../platform/settings.service.js';
import { notifyWorkspace } from '../notifications/service.js';
import { aiText } from '../toolkit/ai.js';
import { businessContext } from './business.js';
import { icpOf } from './icp.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

/** Where buyers post. `site` is the search filter; `web` searches everywhere else. */
export const PLATFORMS = {
  facebook: { label: 'Facebook', site: 'facebook.com' },
  instagram: { label: 'Instagram', site: 'instagram.com' },
  x: { label: 'X (Twitter)', site: 'x.com' },
  linkedin: { label: 'LinkedIn', site: 'linkedin.com' },
  reddit: { label: 'Reddit', site: 'reddit.com' },
  nairaland: { label: 'Nairaland', site: 'nairaland.com' },
  tiktok: { label: 'TikTok', site: 'tiktok.com' },
  quora: { label: 'Quora', site: 'quora.com' },
  threads: { label: 'Threads', site: 'threads.net' },
  web: { label: 'Websites, forums & classifieds', site: null },
};
export const PLATFORM_KEYS = Object.keys(PLATFORMS);

export function platformOf(url) {
  let host;
  try {
    host = new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'web';
  }
  if (host === 'twitter.com' || host.endsWith('.twitter.com')) return 'x';
  for (const [k, p] of Object.entries(PLATFORMS))
    if (p.site && (host === p.site || host.endsWith(`.${p.site}`))) return k;
  return 'web';
}

const FILLER =
  /^(we|our|i|my|the|a|an|best|quality|affordable|professional|top|all|any|your|you|services?|available|offer(s|ing)?|provide(s|r)?|sell(s|ing)?)$/i;

/**
 * Short phrases buyers would use, taken from the offer itself ("Event catering in Lagos: caterer for weddings,
 * parties" → "event catering", "caterer", "weddings", "parties"), for offers no built-in theme covers.
 */
export function offerTerms(offer, places = []) {
  const placeWords = new Set(
    places
      .flatMap((p) =>
        String(p)
          .toLowerCase()
          .split(/[^a-z]+/),
      )
      .filter((w) => w.length > 2),
  );
  return [
    ...new Set(
      String(offer ?? '')
        .toLowerCase()
        .split(/[:;,.()/&+!?]|\s(?:for|in|with|and|or|to|at|from|across|near|by)\s/)
        .map((c) =>
          c
            .split(/\s+/)
            .filter((w) => w && !FILLER.test(w) && !placeWords.has(w))
            .join(' ')
            .trim(),
        )
        .filter((c) => c.length > 3 && c.split(' ').length <= 3),
    ),
  ].slice(0, 6);
}

/**
 * What buyers would ask for: the ICP's words, the service to promote, then the offer's own phrases. `strict`
 * keeps only the offer's first two phrases (its core: "event catering", "caterer", not "weddings"), for the
 * rule check that runs without AI.
 */
export function termsFor(icp, s = {}, { strict = false } = {}) {
  return [
    ...new Set(
      [
        ...(icp.keywords ?? []),
        ...(icp.services ?? []),
        s.service,
        ...offerTerms(s.offer, s.places ?? []).slice(0, strict ? 2 : 6),
      ]
        .map((x) => String(x ?? '').trim())
        .filter((x) => x.length > 2),
    ),
  ];
}

// How buyers ask. Each query pairs one of these with one thing the business sells.
// "I need" / "anyone know" are how individuals ask for themselves (D-176).
const ASKS = ['"looking for"', '"need a"', '"I need"', '"recommend"', '"who can"', '"anyone know"'];

/**
 * Sites search engines index well come first. Facebook, Instagram, TikTok and Threads posts are mostly
 * behind a login, so a search there finds little; they still get their turn, just not every run.
 */
export const SEARCH_ORDER = [
  'reddit',
  'web',
  'quora',
  'nairaland',
  'x',
  'linkedin',
  'facebook',
  'threads',
  'instagram',
  'tiktok',
];

/**
 * The searches for one run: what we sell × how buyers ask × where they post, in the chosen places. Runs
 * rotate through the combinations (`offset`) so each run tries new ones without spending the search quota.
 * Consecutive searches go to different sites (then different phrases, places and ways of asking), so one
 * run never spends all its searches on a single site that may have nothing indexed.
 */
export function postQueries({ icp, places, platforms, offset = 0, max = 6, terms = null }) {
  const things = (terms ?? termsFor(icp)).slice(0, 6);
  if (!things.length || !platforms.length) return [];
  const where = places.length ? places : [''];
  const plats = [...platforms].sort((a, b) => SEARCH_ORDER.indexOf(a) - SEARCH_ORDER.indexOf(b));
  const [P, T, L, A] = [plats.length, things.length, where.length, ASKS.length];
  const total = P * T * L * A;
  const out = [];
  for (let i = 0; i < Math.min(max, total); i++) {
    const k = (offset + i) % total;
    const plat = plats[k % P];
    const rest = Math.floor(k / P);
    const thing = things[rest % T];
    const place = where[Math.floor(rest / T) % L].split(',')[0].trim();
    const ask = ASKS[Math.floor(rest / (T * L)) % A];
    const site = PLATFORMS[plat]?.site;
    out.push({
      platform: plat,
      place,
      query: `${ask} ${thing}${place ? ` ${place}` : ''}${site ? ` site:${site}` : ''}`,
    });
  }
  return out;
}

const ASK_RE =
  /\b(looking for|in need of|i need|we need|need (a|an|some|someone)|who can|any(one|body) (know|recommend|that)|recommend (a|an|me|any)|can someone|please (help|who)|where can i (get|find|buy)|in search of|wanted:?|urgently|who sells|who does|how much (is|does|for)|i want to (buy|hire|get|book))\b/i;
const OFFER_RE =
  /\b(we (offer|provide|deliver|sell|are (a|an|the|your))|our (services|products|team|company)|book (us|now)|order now|dm (us|for)|call us|contact us (for|today)|available for (booking|hire|all)|promo|discount|% off|we('| a)re hiring|apply now|vacancy|job opening|salary)\b/i;
const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}/i;
const PHONE_RE = /(\+?\d[\d\s-]{8,16}\d)/;

/**
 * Ways a buyer writes one of our phrases (D-191): the phrase, singular, and its first two words for longer
 * phrases ("home tutor lessons" → "home tutor"), so "who can recommend a home tutor" still counts.
 */
export function termForms(term) {
  const words = String(term).toLowerCase().trim().split(/\s+/).filter(Boolean);
  const single = (w) => (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
  const forms = [words.join(' '), words.map(single).join(' ')];
  if (words.length >= 3) forms.push(words.slice(0, 2).join(' '));
  return [...new Set(forms.filter((f) => f.length > 3))];
}

/** Rule check (no AI): a question/request, not an advert, about something we sell. */
export function ruleCheck(result, terms) {
  const text = `${result.title ?? ''}. ${result.description ?? ''}`;
  const t = text.toLowerCase();
  const hit = terms.find((w) => w && termForms(w).some((f) => t.includes(f)));
  if (!hit || !ASK_RE.test(text) || OFFER_RE.test(text)) return null;
  const specific =
    /\b(\d{2,}|budget|tomorrow|next (week|month)|this (week|month|weekend)|urgent)/i.test(text);
  return {
    buyer: true,
    need: text.slice(0, 160),
    match: hit,
    urgency: specific ? 'high' : 'medium',
    score: specific ? 75 : 62,
    why: `Asks for ${hit}`,
  };
}

const CHECK_SYSTEM = `You qualify sales leads for a small business. For each public post, decide whether its author is a
real potential BUYER of what this business sells. Be strict: a wrong "yes" wastes the owner's time.
buyer = true only when ALL are true:
- The author is asking to buy, hire, book or get a recommendation for a product or service (a question or request).
- What they want is something this business actually sells, according to the facts given (not just related).
- It is not an advert, a seller or provider promoting themselves, news, a tutorial, a staff vacancy, or a complaint about a past purchase.
score 0-100 = how likely this author would pay this business: higher for a specific need, date, budget, quantity, or a place the business serves; lower when vague or far away.
Answer only with JSON: [{"i": number, "buyer": true|false, "need": "what they want, max 12 words", "match": "which of our products/services fits, using our own name for it", "place": "city or area if stated, else empty", "urgency": "high|medium|low", "score": number, "why": "one short reason"}]`;

function parseChecks(text) {
  try {
    const m = String(text ?? '').match(/\[[\s\S]*\]/);
    const arr = m ? JSON.parse(m[0]) : null;
    return Array.isArray(arr) ? arr : null;
  } catch {
    return null;
  }
}

/** Check a batch of results. Returns one verdict (or null) per result, in order. */
export async function checkPosts(ws, results, { biz, icp, places, terms: given = null }) {
  const terms = given ?? termsFor(icp);
  if (env.DEMO_MODE === 'on' || !results.length) return results.map((r) => ruleCheck(r, terms));
  const text = await aiText(ws, {
    system: CHECK_SYSTEM,
    prompt: [
      biz.text,
      places.length ? `Places we serve: ${places.join('; ')}` : '',
      'Posts:',
      ...results.map(
        (r, i) =>
          `[${i}] ${r.title}\n${r.description}${r.age ? `\n(posted ${r.age})` : ''}\n${r.url}`,
      ),
    ]
      .filter(Boolean)
      .join('\n'),
    maxTokens: 900,
  }).catch((err) => {
    logger.warn({ err: err.message, workspaceId: ws.id }, 'growth posts: AI check failed');
    return null;
  });
  const checks = text ? parseChecks(text) : null;
  if (!checks) return results.map((r) => ruleCheck(r, terms));
  return results.map((r, i) => {
    const c = checks.find((x) => Number(x?.i) === i);
    if (!c?.buyer) return null;
    return {
      buyer: true,
      need: String(c.need ?? '').slice(0, 300),
      match: String(c.match ?? '').slice(0, 200),
      place: String(c.place ?? '').slice(0, 120),
      urgency: ['high', 'medium', 'low'].includes(c.urgency) ? c.urgency : 'medium',
      score: Math.max(0, Math.min(100, Math.round(Number(c.score) || 0))),
      why: String(c.why ?? '').slice(0, 300),
    };
  });
}

// Older than this and the moment has usually passed ("3 months ago", "2 years ago").
const STALE_RE = /\b(\d+\s+(months?|years?)|a year) ago\b/i;

/**
 * One discovery run (called by the agent after its map and intent searches). `onEmail(post)` lets the
 * caller turn a post with a published email into a prospect. Returns how many buyer posts were kept.
 */
export async function discoverPosts(agent, ws, s, places, { onEmail, onPhone } = {}) {
  const cfg = await getSetting('growth');
  const pc = cfg.buyerPosts ?? {};
  if (pc.enabled === false || s.buyerPosts === false) return 0;
  const icp = icpOf(s);
  const platforms = (s.platforms?.length ? s.platforms : PLATFORM_KEYS).filter((k) => PLATFORMS[k]);
  const terms = termsFor(icp, s);
  const ruleTerms = termsFor(icp, s, { strict: true });
  const queries = postQueries({
    icp,
    terms,
    places: places.slice(0, 3),
    platforms,
    offset: Number(s.postOffset ?? 0),
    max: pc.queriesPerRun ?? 6,
  });
  if (!queries.length) return 0;
  const biz = await businessContext(ws, s, icp.services?.join(' ') ?? '').catch(() => ({
    text: `What we offer: ${s.offer}`,
  }));
  const minScore = s.postMinScore ?? pc.minScore ?? 60;
  const seen = new Set();
  let kept = 0;
  // What this run did, shown on the Buyer posts tab so an empty list isn't a mystery.
  const stats = {
    at: new Date().toISOString(),
    searches: 0,
    failed: 0,
    found: 0,
    fresh: 0,
    kept: 0,
  };
  for (const q of queries) {
    stats.searches += 1;
    const results = (
      await searchPosts({
        query: q.query,
        count: pc.perQuery ?? 10,
        freshness: pc.freshness ?? 'pm',
      }).catch((err) => {
        logger.warn({ err: err.message, agentId: agent.id }, 'growth posts: search failed');
        stats.failed += 1;
        return [];
      })
    ).filter((r) => {
      if (seen.has(r.url) || STALE_RE.test(r.age ?? '')) return false;
      seen.add(r.url);
      return true;
    });
    const fresh = [];
    for (const r of results) {
      const hash = sha1(r.url);
      const dupe = await db('growth_posts')
        .where({ agent_id: agent.id, url_hash: hash })
        .first('id');
      if (!dupe) fresh.push({ ...r, hash });
    }
    stats.found += results.length;
    stats.fresh += fresh.length;
    if (!fresh.length) continue;
    const verdicts = await checkPosts(ws, fresh, { biz, icp, places, terms: ruleTerms });
    for (const [i, r] of fresh.entries()) {
      const v = verdicts[i];
      if (!v || v.score < minScore) continue;
      const text = `${r.title} ${r.description}`;
      const row = {
        public_id: newPublicId(),
        workspace_id: ws.id,
        agent_id: agent.id,
        url_hash: r.hash,
        url: r.url,
        platform: platformOf(r.url),
        title: r.title?.slice(0, 300) ?? null,
        excerpt: r.description ?? null,
        posted: r.age ?? null,
        place: v.place || q.place || null,
        need: v.need || null,
        match: v.match || null,
        urgency: v.urgency,
        score: v.score,
        why: v.why || null,
        email: EMAIL_RE.exec(text)?.[0]?.toLowerCase().slice(0, 254) ?? null,
        phone: PHONE_RE.exec(text)?.[1]?.replace(/\s+/g, ' ').slice(0, 40) ?? null,
      };
      try {
        const [id] = await db('growth_posts').insert(row);
        kept += 1;
        if (row.email && onEmail) await onEmail({ ...row, id }).catch(() => null);
        else if (row.phone && onPhone) await onPhone({ ...row, id }).catch(() => null);
        if (row.score >= (pc.alertScore ?? 80))
          await notifyWorkspace(ws.id, ['owner', 'admin'], {
            type: 'new_lead',
            title: `Someone is asking for ${row.match || 'what you sell'}`,
            body: `${PLATFORMS[row.platform].label}: ${row.need ?? row.title ?? ''}`.slice(0, 200),
            link: `/app/w/${ws.public_id}/growth?tab=posts`,
          }).catch(() => null);
      } catch (err) {
        if (err.code !== 'ER_DUP_ENTRY') throw err;
      }
    }
  }
  // Saved with the agent's settings by the caller (discover writes them once at the end).
  s.postOffset = (Number(s.postOffset ?? 0) + queries.length) % 10_000;
  stats.kept = kept;
  s.postStats = {
    ...stats,
    terms: terms.slice(0, 6),
    sites: [...new Set(queries.map((q) => q.platform))],
  };
  return kept;
}

const sha1 = (x) => crypto.createHash('sha1').update(String(x)).digest('hex');

export function serializePost(p) {
  return {
    id: p.public_id,
    url: p.url,
    platform: p.platform,
    platformLabel: PLATFORMS[p.platform]?.label ?? 'Web',
    title: p.title,
    excerpt: p.excerpt,
    posted: p.posted,
    place: p.place,
    need: p.need,
    match: p.match,
    urgency: p.urgency,
    score: p.score,
    why: p.why,
    email: p.email,
    phone: p.phone,
    replyDraft: p.reply_draft,
    status: p.status,
    foundAt: p.created_at,
  };
}

export async function listPosts(ws, { status = null, page = 1 } = {}) {
  const q = scoped(db, ws.id).table('growth_posts');
  if (status) q.where({ status });
  else q.whereNot({ status: 'dismissed' });
  const rows = await q
    .orderBy([
      { column: 'score', order: 'desc' },
      { column: 'id', order: 'desc' },
    ])
    .limit(50)
    .offset((Math.max(1, page) - 1) * 50);
  const counts = await scoped(db, ws.id)
    .table('growth_posts')
    .select('status')
    .count({ n: '*' })
    .groupBy('status');
  const agent = await scoped(db, ws.id)
    .table('growth_agents')
    .first('status', 'settings', 'last_discovery_at');
  const st = json(agent?.settings) ?? {};
  const cfg = await getSetting('growth');
  return {
    posts: rows.map(serializePost),
    counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])),
    // Why the list may be empty: off, agent not running, or what the last search did.
    search: {
      on: cfg.buyerPosts?.enabled !== false && st.buyerPosts !== false,
      agentRunning: agent?.status === 'running',
      last: st.postStats ?? null,
    },
  };
}

async function postFor(ws, id) {
  const p = await scoped(db, ws.id).table('growth_posts').where({ public_id: id }).first();
  if (!p) throw new AppError('NOT_FOUND', 'Post not found', 404);
  return p;
}

export async function updatePost(ws, id, { status }) {
  const p = await postFor(ws, id);
  await db('growth_posts').where({ id: p.id }).update({ status, acted_at: new Date() });
  return serializePost(await db('growth_posts').where({ id: p.id }).first());
}

const REPLY_SYSTEM = `You write a short reply a business owner will post under someone's public request (or send them as a
direct message). Be helpful and human, not salesy: answer their need, say in one line how we can help using only the
facts given, and invite them to message. Plain text, 25-60 words, no hashtags, no emojis, no invented prices or claims.
Answer with the reply text only.`;

/** A reply the owner can paste under the post (AI when available, else a template). Saved on the post. */
export async function draftReply(ws, id) {
  const p = await postFor(ws, id);
  const agent = await db('growth_agents').where({ id: p.agent_id }).first();
  const s = json(agent?.settings) ?? {};
  let text = null;
  if (env.DEMO_MODE !== 'on') {
    const biz = await businessContext(ws, s, p.need ?? p.title ?? '').catch(() => ({ text: '' }));
    text = await aiText(ws, {
      system: REPLY_SYSTEM,
      prompt: [
        biz.text,
        `Their post: ${p.title ?? ''}\n${p.excerpt ?? ''}`,
        p.match ? `What fits their need: ${p.match}` : '',
        `Sign as ${s.senderName || ws.name}.`,
      ]
        .filter(Boolean)
        .join('\n'),
      maxTokens: 220,
    }).catch(() => null);
  }
  if (!text)
    text =
      `Hi, ${ws.name} can help with ${p.match || p.need || 'this'}${p.place ? ` in ${p.place}` : ''}. Send us a message and we’ll share details and availability. ${s.link ? s.link : ''}`.trim();
  text = String(text).trim().slice(0, 1200);
  await db('growth_posts').where({ id: p.id }).update({ reply_draft: text });
  return { replyDraft: text };
}
