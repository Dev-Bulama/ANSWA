/**
 * "Write with AI" for Growth Agent setup: drafts what the business offers, who it sells to and which kinds
 * of businesses to look for, from what the workspace already knows (name, industry, website, products,
 * services) and whatever the owner has typed so far. The owner edits the result before saving.
 * Without AI (Demo Mode, no key) a template built from the same facts fills in.
 */
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { aiText } from '../toolkit/ai.js';
import { CATEGORIES, CATEGORY_KEYS } from './catalog.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

/** Which business types usually buy from a given industry (template fallback). */
const BUYERS = {
  restaurant: ['events', 'hotel', 'school', 'professional'],
  food: ['events', 'hotel', 'school', 'professional'],
  catering: ['events', 'hotel', 'school', 'professional'],
  retail: ['shop', 'salon', 'hotel'],
  ecommerce: ['shop', 'salon', 'gym'],
  fashion: ['events', 'salon', 'shop'],
  health: ['school', 'gym', 'professional'],
  clinic: ['school', 'gym', 'professional'],
  beauty: ['hotel', 'events', 'gym'],
  realestate: ['professional', 'hotel', 'school'],
  education: ['school', 'professional'],
  hvac: ['restaurant', 'hotel', 'clinic', 'gym'],
  services: ['restaurant', 'clinic', 'salon', 'shop'],
  agency: ['restaurant', 'clinic', 'salon', 'shop', 'realestate'],
  software: ['restaurant', 'clinic', 'salon', 'shop', 'hotel'],
  home_care: ['hospital', 'care_home', 'group_home', 'rehab', 'day_program'],
};

async function facts(ws) {
  const onboarding = json(ws.onboarding) ?? {};
  const profile = onboarding.profile ?? onboarding.site ?? {};
  const products = await db('products')
    .where({ workspace_id: ws.id, status: 'active' })
    .whereNull('deleted_at')
    .orderBy('id', 'desc')
    .limit(8)
    .pluck('name');
  const services = await db('services')
    .where({ workspace_id: ws.id, status: 'active' })
    .orderBy('id')
    .limit(8)
    .pluck('name');
  return {
    name: ws.name,
    industry: ws.industry ?? null,
    website: ws.website_url ?? null,
    about: profile.description ?? profile.summary ?? null,
    products,
    services,
  };
}

function industryKey(industry = '') {
  const s = String(industry).toLowerCase();
  return Object.keys(BUYERS).find((k) => s.includes(k)) ?? null;
}

function list(items) {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/** No-AI draft from the workspace's own facts. */
export function templateSuggestion(f, draft = {}) {
  const things = [...new Set([...f.services, ...f.products])]
    .map((x) =>
      x
        .replace(/\s*\([^)]*\)/g, '')
        .trim()
        .toLowerCase(),
    )
    .filter(Boolean)
    .slice(0, 4);
  const intro = `${f.name}${f.industry ? `, a ${f.industry} business,` : ''}`;
  const what = draft.offer?.trim()
    ? draft.offer.trim()
    : things.length
      ? `${intro} offers ${list(things)}. Easy to order or book, with quick replies and reliable service.`
      : `${intro} helps other businesses save time and win more customers. Add one or two sentences about what you do best and what makes you different.`;
  const cats = BUYERS[industryKey(f.industry)] ?? ['restaurant', 'clinic', 'salon', 'shop'];
  const labels = cats
    .slice(0, 3)
    .map((k) => CATEGORIES.find((c) => c.key === k).label.toLowerCase());
  return {
    offer: what.slice(0, 600),
    idealCustomer: (
      draft.idealCustomer?.trim() ||
      `${list(labels).replace(/^./, (c) => c.toUpperCase())} nearby that could become regular customers`
    ).slice(0, 400),
    categories: cats,
    aiWritten: false,
  };
}

const SYSTEM = `You help a small business owner set up an AI agent that finds other businesses and emails them.
Write in plain, warm, specific English. No hype, no exclamation marks, no emojis.
Answer only with JSON: {"offer": "...", "idealCustomer": "...", "categories": ["..."]}.
- offer: 1-2 sentences (max 300 characters) saying what the business sells and the main benefit for a business customer.
- idealCustomer: one short phrase (max 160 characters) describing the businesses most likely to buy.
- categories: 2-5 keys, only from this list: ${CATEGORY_KEYS.join(', ')}.
If the owner already wrote a draft, keep their meaning and facts, improve the wording, and do not invent prices or claims.`;

export async function suggestSetup(ws, draft = {}) {
  const f = await facts(ws);
  if (env.DEMO_MODE !== 'on') {
    const prompt = [
      `Business name: ${f.name}`,
      f.industry && `Industry: ${f.industry}`,
      f.website && `Website: ${f.website}`,
      f.about && `About (from their website): ${String(f.about).slice(0, 500)}`,
      f.services.length && `Services: ${f.services.join(', ')}`,
      f.products.length && `Products: ${f.products.join(', ')}`,
      draft.offer?.trim() && `Owner's draft of what they offer: ${draft.offer.trim()}`,
      draft.idealCustomer?.trim() &&
        `Owner's draft of their ideal customer: ${draft.idealCustomer.trim()}`,
    ]
      .filter(Boolean)
      .join('\n');
    const text = await aiText(ws, { system: SYSTEM, prompt, maxTokens: 400 }).catch(() => null);
    try {
      const o = JSON.parse(String(text).match(/\{[\s\S]*\}/)?.[0] ?? 'null');
      if (o?.offer) {
        const categories = (Array.isArray(o.categories) ? o.categories : []).filter((k) =>
          CATEGORY_KEYS.includes(k),
        );
        return {
          offer: String(o.offer).trim().slice(0, 600),
          idealCustomer: String(o.idealCustomer ?? '')
            .trim()
            .slice(0, 400),
          categories: categories.length ? categories.slice(0, 6) : templateSuggestion(f).categories,
          aiWritten: true,
        };
      }
    } catch {
      /* fall through to the template */
    }
  }
  return templateSuggestion(f, draft);
}
