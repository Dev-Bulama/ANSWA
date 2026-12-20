/**
 * What the Growth Agent knows about the business it writes for (D-152): its own products, services, profile
 * and knowledge-base passages, so outreach is about what this business actually sells.
 *
 * The pitch decides the emails' angle:
 * - `engagement`: the business sells customer messaging (the platform's own house workspace, or an offer
 *   about chat/AI assistants/answering customers). Emails may talk about missed enquiries and live chat.
 * - `offer` (everyone else): emails talk only about the business's own products and services.
 */
import { db } from '../../db/knex.js';
import { getSetting } from '../platform/settings.service.js';
import { formatMoney } from '../../lib/money.js';
import { retrieve } from '../kb/retrieval.js';
import { logger } from '../../lib/logger.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

const ENGAGEMENT_RE =
  /\b(chat ?bots?|live chat|chat widget|ai (assistant|agent|receptionist)s?|virtual assistant|answer(s|ing)? (all |every |your )*(customers?|enquir|inquir|messages|calls)|customer (enquir|inquir|messag|engagement|support (automation|software)))/i;

/** 'engagement' when the business sells customer messaging, else 'offer'. */
export function pitchOf(settings, house = false) {
  return house || ENGAGEMENT_RE.test(String(settings?.offer ?? '')) ? 'engagement' : 'offer';
}

/** The platform's own workspace (it sells the platform itself). */
export async function isHouse(ws) {
  const cfg = await getSetting('growth');
  return Boolean(ws && cfg.houseWorkspaceId && cfg.houseWorkspaceId === ws.public_id);
}

const TTL = 10 * 60 * 1000;
const cache = new Map();
function cached(key, fn) {
  const hit = cache.get(key);
  if (hit && hit.at > Date.now() - TTL) return hit.value;
  const value = fn().catch((err) => {
    cache.delete(key);
    throw err;
  });
  if (cache.size > 300) cache.delete(cache.keys().next().value);
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** Tests: forget cached facts. */
export function clearBusinessCache() {
  cache.clear();
}

const price = (minor, currency) => (Number(minor) > 0 ? ` (${formatMoney(minor, currency)})` : '');

async function profileFacts(ws) {
  const onboarding = json(ws.onboarding) ?? {};
  const profile = onboarding.profile ?? onboarding.site ?? {};
  const products = await db('products')
    .where({ workspace_id: ws.id, status: 'active' })
    .whereNull('deleted_at')
    .orderBy('id', 'desc')
    .limit(12)
    .select('name', 'price', 'currency');
  const services = await db('services')
    .where({ workspace_id: ws.id, status: 'active' })
    .orderBy('id')
    .limit(8)
    .select('name', 'price', 'currency');
  return {
    about: profile.description ?? profile.summary ?? null,
    products: products.map((p) => `${p.name}${price(p.price, p.currency)}`),
    services: services.map((s) => `${s.name}${price(s.price, s.currency)}`),
    productNames: products.map((p) => p.name),
  };
}

/** Up to `k` knowledge-base passages relevant to `query`, from the workspace's first assistant. */
async function knowledge(ws, query, k = 3) {
  const bot = await db('bots')
    .where({ workspace_id: ws.id })
    .whereNull('deleted_at')
    .orderBy('id')
    .first();
  if (!bot || !String(query).trim()) return [];
  try {
    const { items } = await retrieve(ws, bot, String(query).slice(0, 300), { topK: k });
    return items
      .map((i) => String(i.text).replace(/\s+/g, ' ').trim().slice(0, 450))
      .filter(Boolean);
  } catch (err) {
    logger.warn({ err, workspaceId: ws.id }, 'growth: knowledge lookup failed');
    return [];
  }
}

/**
 * { pitch, house, facts, text } for writing to a prospect. `text` is ready for a prompt; `facts` feeds the
 * templates (no AI). `query` picks the knowledge passages (the offer plus the recipient's kind of business,
 * or the prospect's latest question).
 */
export async function businessContext(ws, settings, query = '') {
  const house = await isHouse(ws);
  const pitch = pitchOf(settings, house);
  const none = { about: null, products: [], services: [], productNames: [] };
  // The house workspace sells the platform: whatever it lists in its own shop (e.g. a test airtime
  // product) is never pitched as something the platform sells (D-173).
  const facts = house ? none : await cached(`f:${ws.id}`, () => profileFacts(ws)).catch(() => none);
  const kb = await cached(`k:${ws.id}:${query}`, () =>
    knowledge(ws, `${settings?.offer ?? ''} ${query}`),
  ).catch(() => []);
  const text = [
    `Business writing: ${ws.name}${ws.industry ? ` (${ws.industry})` : ''}.`,
    facts.about ? `About the business: ${String(facts.about).slice(0, 500)}` : '',
    facts.products.length ? `Products we sell: ${facts.products.join('; ')}` : '',
    facts.services.length ? `Services we offer: ${facts.services.join('; ')}` : '',
    kb.length
      ? `From our knowledge base (true facts you may use):\n${kb.map((t) => `- ${t}`).join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
  return { pitch, house, facts, text };
}
