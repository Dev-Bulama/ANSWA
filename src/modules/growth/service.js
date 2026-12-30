/**
 * Growth Agent (D-100): finds businesses that fit, writes to them, follows up a few times and stops the
 * cold sequence the moment someone replies, clicks, unsubscribes or bounces. Replies and clicks become
 * CRM leads. From then on (D-108) a follow-up series aimed at the purchase runs until they buy,
 * unsubscribe or bounce, and the agent answers their replies with AI.
 *
 * Jobs: growth.tick (scheduled: due sends, bounce checks, due discovery), growth.discover (per agent),
 * growth.qualify (per prospect: read their site, check the email, score the fit).
 */
import crypto from 'node:crypto';
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { scoped } from '../../lib/tenantRepo.js';
import { newPublicId } from '../../lib/ids.js';
import { AppError, notFound } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { env } from '../../config/env.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { on } from '../../lib/events.js';
import { getSetting } from '../platform/settings.service.js';
import { lightCheck } from '../toolkit/visibility.js';
import { notifyWorkspace } from '../notifications/service.js';
import { effectiveLimits } from '../billing/limits.js';
import { limitError } from '../../lib/planLimits.js';
import {
  findBusinesses,
  osmProblem,
  searchIntent,
  searchReady,
} from '../../adapters/prospects/index.js';
import { createOutgoing, queueSend, reSubject } from '../email/send.js';
import { contactForEmail } from '../email/threads.js';
import { suppress, suppressed } from '../email/deliverability.js';
import { zonedParts } from '../bookings/time.js';
import { enrichSite, hostOf, notBusinessEmail } from './enrich.js';
import { CATEGORY_KEYS, categoryBy } from './catalog.js';
import {
  writeEmail,
  writeNurtureEmail,
  writeReply,
  render,
  renderHtml,
  buttonLabel,
  nurtureTheme,
} from './compose.js';
import { brandKit } from '../content/brandkit.js';
import { isHouse, pitchOf } from './business.js';
import { formatMoney } from '../../lib/money.js';
import { normalizePhone } from '../../lib/phone.js';
import { stripQuoted } from '../email/sanitize.js';
import { buildIcp, icpOf } from './icp.js';
import { detectSignals, intentFromResult } from './signals.js';
import { PLATFORM_KEYS, discoverPosts } from './posts.js';
import { featuredTrack, featuredTrackUrl, isArtist } from './music.js';
import { AUDIENCES, SOLO_CATEGORIES, partyOf, wanted } from './party.js';
import { categoryOf } from './plan.js';
import { bestContact } from './people.js';
import { checkEmail, checkPhone } from './verify.js';
import { nearbyPlaces } from './places.js';
import { classifyReply, theirWords } from './replies.js';
import { leadScore, needOf, reasonOf } from './scoring.js';
import { agentTemplates } from './templates.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const DAY = 86_400_000;
const ACTIVE = ['qualified', 'contacting'];
const RESPONDED = ['replied', 'clicked', 'signed_up', 'converted'];
// Showed interest but haven't bought: the follow-up series runs for these.
const INTERESTED = ['replied', 'clicked', 'signed_up'];
const STOPPED = ['converted', 'unsubscribed', 'bounced'];

export const settingsSchema = z.object({
  offer: z.string().trim().max(600).optional(),
  link: z.string().trim().url().max(500).or(z.literal('')).optional(),
  idealCustomer: z.string().trim().max(400).optional(),
  categories: z.array(z.enum(CATEGORY_KEYS)).max(20).optional(),
  places: z.array(z.string().trim().min(2).max(120)).max(100).optional(),
  // Add nearby places by itself when the listed ones have nothing new (D-220).
  autoPlaces: z.boolean().optional(),
  senderName: z.string().trim().max(80).optional(),
  signature: z.string().trim().max(300).optional(),
  reason: z.string().trim().max(200).optional(),
  buttonText: z.string().trim().max(40).optional(), // words on the email's button (D-167)
  approval: z.boolean().optional(),
  dailyCap: z.coerce.number().int().min(1).max(500).optional(),
  steps: z.coerce.number().int().min(1).max(4).optional(),
  addressId: z.string().max(26).nullable().optional(),
  // After a click or reply (D-108)
  nurture: z.boolean().optional(),
  nurtureSteps: z.coerce.number().int().min(1).max(12).optional(),
  monthly: z.boolean().optional(),
  aiReplies: z.boolean().optional(),
  pricing: z.string().trim().max(600).optional(),
  incentive: z.string().trim().max(300).optional(),
  // When first emails go out: weekdays 08–18 | every day 08–20 | any time
  sendHours: z.enum(['business', 'daily', 'any']).optional(),
  // D-151: every prospect worth keeping goes straight into Contacts (tagged), with its phone.
  addToContacts: z.boolean().optional(),
  // D-165: who to look for and how hard to filter.
  service: z.string().trim().max(200).optional(), // the service to promote (defaults to the offer)
  roles: z.array(z.string().trim().min(2).max(60)).max(8).optional(), // decision-makers to look for
  businessSize: z.enum(['any', 'small', 'medium', 'large']).optional(),
  quality: z.enum(['all', 'warm', 'hot']).optional(), // lowest temperature that gets an email
  prospectTarget: z.coerce.number().int().min(10).max(5000).nullable().optional(), // stop discovering after this many
  followUpDays: z.array(z.coerce.number().int().min(1).max(30)).max(3).optional(), // days between emails
  intentSearch: z.boolean().optional(), // also search for tenders, job posts and requests
  // D-171: public posts where people ask for what we sell (social networks, forums, the web).
  buyerPosts: z.boolean().optional(),
  platforms: z.array(z.enum(PLATFORM_KEYS)).max(PLATFORM_KEYS.length).optional(),
  postMinScore: z.coerce.number().int().min(40).max(95).optional(),
  // D-176: who to find: people, businesses or both.
  audience: z.enum(AUDIENCES).optional(),
});

const DEFAULTS = {
  offer: '',
  link: '',
  idealCustomer: '',
  categories: [],
  places: [],
  autoPlaces: true,
  senderName: '',
  signature: '',
  reason: '',
  buttonText: '',
  approval: true, // new agents start in approve-before-send mode
  dailyCap: 50,
  steps: 4,
  nurture: true,
  nurtureSteps: 8,
  monthly: true,
  aiReplies: true,
  pricing: '',
  incentive: '',
  sendHours: 'business',
  addToContacts: true,
  service: '',
  roles: [],
  businessSize: 'any',
  // D-171: only businesses with a real sign of need get emails unless the owner widens it.
  quality: 'warm',
  prospectTarget: null,
  followUpDays: [],
  intentSearch: true,
  buyerPosts: true,
  platforms: [],
  postMinScore: 60,
  audience: 'both',
};

export const settingsOf = (agent) => ({ ...DEFAULTS, ...(json(agent.settings) ?? {}) });

// ---------------------------------------------------------------- agent

export async function getAgent(ws) {
  const repo = scoped(db, ws.id);
  let agent = await repo.table('growth_agents').first();
  if (!agent) {
    await repo
      .insert('growth_agents', {
        public_id: newPublicId(),
        status: 'setup',
        settings: JSON.stringify(DEFAULTS),
      })
      .catch((err) => {
        if (err.code !== 'ER_DUP_ENTRY') throw err;
      });
    agent = await repo.table('growth_agents').first();
  }
  return agent;
}

async function senderFor(agent) {
  if (!agent.address_id) return null;
  const address = await db('email_addresses')
    .where({ id: agent.address_id, workspace_id: agent.workspace_id })
    .whereNull('deleted_at')
    .first();
  if (!address) return null;
  const domain = await db('email_domains').where({ id: address.domain_id }).first();
  const connected = Boolean(
    await db('email_mailbox_connections').where({ address_id: address.id }).first('id'),
  );
  return domain ? { address, domain, connected } : null;
}

/** What's missing before the agent can run (empty when ready). */
export async function readiness(agent) {
  const s = settingsOf(agent);
  const missing = [];
  if (!s.offer) missing.push('Describe what you offer');
  if (!s.link) missing.push('Add the link people should visit');
  if (!s.categories.length && s.audience !== 'individuals')
    missing.push('Pick the kinds of businesses to find');
  if (!s.places.length) missing.push('Add at least one city or area');
  const sender = await senderFor(agent);
  if (!sender) missing.push('Choose the Business Email address to send from');
  else if (!sender.domain.sending_verified_at && !sender.connected)
    missing.push(`Finish setting up sending for ${sender.domain.domain} in Business Email`);
  return missing;
}

export async function serializeAgent(agent) {
  const s = settingsOf(agent);
  const sender = await senderFor(agent);
  const cfg = await getSetting('growth');
  return {
    id: agent.public_id,
    status: agent.status,
    pauseReason: agent.pause_reason,
    adminPaused: Boolean(agent.admin_paused),
    platformPaused: Boolean(cfg.globalPaused || !cfg.enabled),
    settings: {
      ...s,
      addressId: sender?.address.public_id ?? null,
    },
    // D-165: what the agent understood about the business and its buyers.
    icp: icpOf(s),
    sender: sender ? `${sender.address.local_part}@${sender.domain.domain}` : null,
    missing: await readiness(agent),
    // Every place searched to the end for these kinds (info, not an error).
    searchNotice: s.searchNotice ?? null,
    lastDiscoveryAt: agent.last_discovery_at,
    nextDiscoveryAt: agent.next_discovery_at,
    lastError: agent.last_error,
  };
}

/** The ICP for these settings (AI when available); never fails a save. */
async function rebuildIcp(ws, s) {
  const offer = [s.service, s.offer].filter(Boolean).join('. ');
  try {
    return await buildIcp(ws, { ...s, offer });
  } catch (err) {
    logger.warn({ err: err.message, workspaceId: ws.id }, 'growth: ICP build failed');
    return icpOf({ ...s, offer, icp: null });
  }
}

/** "Understand my business again": rebuild and save the ICP now. */
export async function refreshIcp(ws) {
  const agent = await getAgent(ws);
  const s = settingsOf(agent);
  const icp = await rebuildIcp(ws, s);
  await db('growth_agents')
    .where({ id: agent.id })
    .update({ settings: JSON.stringify({ ...s, icp }) });
  return icp;
}

export async function updateSettings(ws, input) {
  const agent = await getAgent(ws);
  const { addressId, ...rest } = input;
  const before = settingsOf(agent);
  const next = { ...before, ...rest };
  // New places or kinds: there may be new businesses to find again.
  if (['places', 'categories'].some((k) => k in rest)) next.searchNotice = null;
  // D-165: re-read the business when what it sells or who it wants changes.
  const ICP_INPUTS = ['offer', 'idealCustomer', 'service', 'categories', 'roles'];
  if (
    !before.icp ||
    ICP_INPUTS.some((k) => k in rest && JSON.stringify(rest[k]) !== JSON.stringify(before[k]))
  )
    next.icp = await rebuildIcp(ws, next);
  const patch = { settings: JSON.stringify(next) };
  if (addressId !== undefined) {
    if (addressId === null) patch.address_id = null;
    else {
      const a = await db('email_addresses')
        .where({ workspace_id: ws.id, public_id: addressId })
        .whereNull('deleted_at')
        .first();
      if (!a) throw notFound('Email address');
      if (a.kind === 'personal')
        throw new AppError(
          'VALIDATION_FAILED',
          'Pick a shared address (like hello@ or sales@) so replies reach your team inbox',
          422,
          { details: { fields: { addressId: 'Pick a shared address' } } },
        );
      patch.address_id = a.id;
    }
  }
  await db('growth_agents').where({ id: agent.id }).update(patch);
  // A wider lead filter: businesses that were only held back by the old one can be written to now.
  const RANK = { all: 0, warm: 1, hot: 2 };
  if ('quality' in rest && RANK[next.quality] < RANK[before.quality ?? 'all']) {
    const temps = ['hot', 'warm', 'cold'].slice(0, 3 - RANK[next.quality]);
    const { room } = await prospectRoom(ws);
    if (room > 0) {
      const ids = await db('growth_prospects')
        .where({ agent_id: agent.id, status: 'skipped' })
        .where('skip_reason', 'like', 'Below your lead filter%')
        .whereIn('temperature', temps)
        .orderBy('fit_score', 'desc')
        .limit(Math.min(room, 1000))
        .pluck('id');
      if (ids.length)
        await db('growth_prospects')
          .whereIn('id', ids)
          .update({ status: 'qualified', skip_reason: null, next_send_at: new Date() });
    }
  }
  return getAgent(ws);
}

export async function resume(ws) {
  const agent = await getAgent(ws);
  if (agent.admin_paused)
    throw new AppError(
      'GROWTH_ADMIN_PAUSED',
      'The platform team paused your Growth Agent. Contact support to turn it back on.',
      423,
    );
  const allowance = await planAllowance(ws);
  if (!allowance.included)
    throw limitError(
      allowance.plan,
      allowance.prospects > 0 ? 'growth_daily_emails' : 'growth_prospects',
      0,
      0,
    );
  const missing = await readiness(agent);
  if (missing.length)
    throw new AppError('GROWTH_NOT_READY', `Before starting: ${missing.join('; ')}.`, 422, {
      details: { missing },
    });
  await db('growth_agents')
    .where({ id: agent.id })
    .update({
      status: 'running',
      pause_reason: null,
      last_error: null,
      next_discovery_at: agent.next_discovery_at ?? new Date(),
    });
  await enqueue(
    'growth.discover',
    { agentId: agent.id },
    { workspaceId: ws.id, uniqueKey: `growth.discover:${agent.id}:${hourKey()}` },
  );
  return getAgent(ws);
}

export async function pause(agentOrWs, reason = null) {
  const agent = 'admin_paused' in agentOrWs ? agentOrWs : await getAgent(agentOrWs);
  await db('growth_agents')
    .where({ id: agent.id })
    .update({ status: 'paused', pause_reason: reason });
  return db('growth_agents').where({ id: agent.id }).first();
}

const hourKey = () => new Date().toISOString().slice(0, 13);

const categorySignature = (categories) =>
  categories
    .map((c) => c.key)
    .sort()
    .join(',');
const listPlaces = (places) =>
  places.length > 3
    ? `${places.slice(0, 3).join(', ')} and ${places.length - 3} more`
    : places.length > 1
      ? `${places.slice(0, -1).join(', ')} and ${places.at(-1)}`
      : places[0];

/** Source refs, website hosts and emails of everything this agent has found (any status). */
async function knownSet(agentId) {
  const rows = await db('growth_prospects')
    .where({ agent_id: agentId })
    .select('source_ref', 'domain', 'email');
  const out = new Set();
  for (const r of rows) for (const v of [r.source_ref, r.domain, r.email]) if (v) out.add(v);
  return out;
}

// ---------------------------------------------------------------- discovery

const monthStart = () => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
};

async function prospectRoom(ws) {
  const { name, limits } = await effectiveLimits(ws);
  // Missing = not included (0); null (an admin left it empty) = unlimited, like every other limit.
  const max =
    limits.growth_prospects === undefined
      ? 0
      : limits.growth_prospects === null
        ? Infinity
        : Number(limits.growth_prospects);
  // Only prospects worth contacting count (D-183): a business skipped before any email (no address,
  // low fit, below the lead filter) doesn't use the allowance. A separate ceiling on everything looked
  // at keeps the searching itself bounded.
  const month = db('growth_prospects')
    .where({ workspace_id: ws.id })
    .where('created_at', '>=', monthStart());
  const [{ n }] = await month
    .clone()
    .where((q) => q.whereNot('status', 'skipped').orWhereNotNull('last_sent_at'))
    .count({ n: '*' });
  const [{ all }] = await month.clone().count({ all: '*' });
  const ceiling = Number.isFinite(max) ? max * SEARCH_FACTOR : Infinity;
  const room = Math.max(0, Math.min(max - Number(n), ceiling - Number(all)));
  return { room, max, current: Number(n), looked: Number(all), name };
}

// How many businesses the agent may look at per counted prospect (the rest are skipped for free).
const SEARCH_FACTOR = 5;

/**
 * What the workspace's plan allows the agent (D-123): new prospects a month and agent emails a day.
 * Both can differ for yearly subscribers (`effectiveLimits` folds in the `_yearly` values).
 * `dailyEmails` null = no plan cap (the agent's own and the platform's caps still apply).
 */
export async function planAllowance(ws) {
  const r = await prospectRoom(ws);
  const { limits } = await effectiveLimits(ws);
  const daily = limits.growth_daily_emails;
  return {
    plan: r.name,
    prospects: Number.isFinite(r.max) ? r.max : null,
    prospectsUsed: r.current,
    prospectsLeft: Number.isFinite(r.room) ? r.room : null,
    dailyEmails: daily == null ? null : Number(daily),
    included: r.max > 0 && daily !== 0,
  };
}

/** Today's email cap: the smallest of the agent's setting, the platform cap and the plan's cap. */
async function dailyCapFor(agent, ws) {
  const cfg = await getSetting('growth');
  const caps = [settingsOf(agent).dailyCap, cfg.dailyCap];
  const { limits } = await effectiveLimits(ws);
  if (limits.growth_daily_emails != null) caps.push(Number(limits.growth_daily_emails));
  return Math.max(0, Math.min(...caps));
}

/** Throws PLAN_LIMIT when the month's prospects are used up (manual "Find now"). */
export async function assertProspectRoom(ws) {
  const r = await prospectRoom(ws);
  if (r.room <= 0) throw limitError(r.name, 'growth_prospects', r.max, r.current);
}

export async function discover(agentId) {
  const agent = await db('growth_agents').where({ id: agentId }).first();
  if (!agent || agent.status !== 'running' || agent.admin_paused) return { found: 0 };
  const cfg = await getSetting('growth');
  if (!cfg.enabled || cfg.globalPaused) return { found: 0 };
  const ws = await db('workspaces').where({ id: agent.workspace_id }).first();
  const s = settingsOf(agent);
  const next = new Date(Date.now() + cfg.discoveryEveryHours * 3600_000);
  const { room, current, max, looked } = await prospectRoom(ws);
  if (room <= 0) {
    await db('growth_agents')
      .where({ id: agent.id })
      .update({
        last_discovery_at: new Date(),
        next_discovery_at: next,
        last_error:
          current >= max
            ? 'This month’s prospect limit is used up. Upgrade or wait for next month.'
            : `We looked at ${looked} businesses this month and only ${current} were worth writing to, so searching stops until next month. Lowering the lead filter or adding kinds of business finds more.`,
      });
    await postsOnly(agent, ws, s);
    return { found: 0 };
  }
  // People only (D-176): listings are searched just in trades where people work under their own name;
  // public posts (and solo listings) supply the individuals.
  let categories = s.categories
    .map(categoryBy)
    .filter(Boolean)
    .filter((c) => s.audience !== 'individuals' || SOLO_CATEGORIES.has(c.key));
  // People only, but none of the chosen kinds is a one-person trade (D-191): search every self-employed
  // kind instead of searching nothing.
  if (s.audience === 'individuals' && !categories.length)
    categories = [...SOLO_CATEGORIES].map(categoryBy).filter(Boolean);
  // The owner's own target (D-165): stop adding once the list is that long.
  let target = Infinity;
  if (s.prospectTarget) {
    const [{ n }] = await db('growth_prospects').where({ agent_id: agent.id }).count({ n: '*' });
    target = Math.max(0, s.prospectTarget - Number(n));
  }
  const limit = Math.min(room, cfg.discoveryBatch, target);
  if (limit <= 0) {
    await db('growth_agents')
      .where({ id: agent.id })
      .update({ last_discovery_at: new Date(), next_discovery_at: next, last_error: null });
    await postsOnly(agent, ws, s);
    return { found: 0 };
  }
  // Every place each run (fairly: the starting place rotates), within a time budget.
  const start = (s.placeIndex ?? 0) % s.places.length;
  const run = (s.discoveryRuns ?? 0) + 1;
  // Places where every business of these kinds is already on the list are left alone for a while.
  const sig = categorySignature(categories);
  const exhausted = Object.fromEntries(
    Object.entries(s.exhausted ?? {}).filter(
      ([place, e]) =>
        s.places.includes(place) && e?.sig === sig && Date.parse(e.at) > Date.now() - 30 * DAY,
    ),
  );
  const order = s.places
    .map((_, i) => s.places[(start + i) % s.places.length])
    .filter((place) => !exhausted[place]);
  // What the agent already has: sources look past these instead of returning them again.
  const exclude = await knownSet(agent.id);
  const budget = Date.now() + 4 * 60_000;
  let found = 0;
  const problems = [];
  const searched = [];
  // Entries that are a whole country or state ("Nigeria, Ghana"): towns inside them are added (D-220).
  const broad = [];
  for (const place of order) {
    if (found >= limit || Date.now() > budget) break;
    // Share the batch between the places still to search.
    const left = order.length - searched.length - problems.length;
    const share = Math.max(5, Math.ceil((limit - found) / Math.max(1, left)));
    if (!categories.length) {
      searched.push(place);
      continue;
    }
    try {
      const {
        listings,
        country,
        notFound,
        broad: tooBig,
      } = await findBusinesses({
        categories,
        place,
        limit: share * 2,
        exclude,
        rotate: run,
      });
      if (notFound) {
        problems.push(
          `We couldn’t find “${place}” on the map. Check the spelling, or add the country.`,
        );
        continue;
      }
      searched.push(place);
      if (tooBig) broad.push(place);
      if (!listings.length) exhausted[place] = { at: new Date().toISOString(), sig };
      let here = 0;
      for (const l of listings) {
        if (found >= limit || here >= share) break;
        const id = await insertProspect(agent, { ...l, country: l.country ?? country });
        for (const k of [l.sourceRef, l.website && hostOf(l.website), l.email?.toLowerCase()])
          if (k) exclude.add(k);
        if (id) {
          found += 1;
          here += 1;
          await enqueue(
            'growth.qualify',
            { prospectId: id },
            {
              queue: 'crawl',
              workspaceId: ws.id,
              maxAttempts: 2,
              uniqueKey: `growth.qualify:${id}`,
            },
          );
        }
      }
    } catch (err) {
      logger.warn({ err, agentId }, 'growth discovery failed');
      problems.push({ place, why: osmProblem(err) });
    }
  }
  // Places whose listings are all known still get intent and buyer-post searches.
  // Buyer posts and intent use web search, not the map (D-192): a map outage doesn't stop them.
  const askPlaces = searched.length ? searched : s.places;
  // D-165: organisations publicly asking for what we sell (tenders, job posts, requests).
  if (found < limit && askPlaces.length)
    found += await discoverIntent(agent, ws, s, askPlaces, limit - found).catch((err) => {
      logger.warn({ err: err.message, agentId }, 'growth intent search failed');
      return 0;
    });
  // D-171: people publicly asking for what we sell. A post with a published email becomes a prospect.
  if (askPlaces.length)
    await searchBuyerPosts(agent, ws, s, askPlaces, {
      canAdd: () => found < limit,
      added: () => {
        found += 1;
      },
    });
  // Nothing new where it looked (or a whole country/state was listed): add the nearest towns by itself
  // and look there soon (D-220). Capped, and only places the owner hasn't listed.
  const autoAdded = Array.isArray(s.autoAdded) ? s.autoAdded : [];
  let added = [];
  const placeRoom = Math.min(100 - s.places.length, (cfg.maxAutoPlaces ?? 12) - autoAdded.length);
  if (
    s.autoPlaces !== false &&
    categories.length &&
    placeRoom > 0 &&
    (broad.length || (found === 0 && searched.length > 0))
  ) {
    const own = s.places.filter((p) => !autoAdded.includes(p));
    added = await nearbyPlaces(ws, s.places, {
      count: Math.min(placeRoom, broad.length ? 5 : 3),
      near: broad.length ? broad : own.length ? own : s.places,
    }).catch((err) => {
      logger.warn({ err: err.message, agentId }, 'growth: nearby places failed');
      return [];
    });
  }
  const failedAll = problems.length && !searched.length;
  const soon = new Date(Date.now() + (cfg.retryAfterErrorMinutes ?? 60) * 60_000);
  // Long lists: the next run starts after the last place tried, and comes back soon when the time
  // ran out before every place was searched (not when the batch was simply full).
  const tried = searched.length + problems.length;
  const unfinished = tried < order.length && found < limit;
  // Every place searched to the end: say so, so the owner can widen the search.
  const allDone = categories.length > 0 && s.places.every((place) => exhausted[place]);
  const searchNotice = added.length
    ? `${broad.length ? `${listPlaces(broad)} is a big area, so we` : 'Nothing new was left where we looked, so we'} added nearby places to search: ${added.join('; ')}. You can remove them in Settings.`
    : allDone && !found
      ? `Every ${categories.length === 1 ? categories[0].label.toLowerCase() : 'business of the kinds you chose'} we could find in ${listPlaces(s.places)} is already on your list. Add more places or kinds of business to keep finding new ones.`
      : null;
  const fresh = settingsOf((await db('growth_agents').where({ id: agent.id }).first()) ?? agent);
  await db('growth_agents')
    .where({ id: agent.id })
    .update({
      settings: JSON.stringify({
        ...fresh,
        ...(added.length
          ? { places: [...fresh.places, ...added], autoAdded: [...autoAdded, ...added] }
          : {}),
        placeIndex: (start + Math.max(1, tried)) % s.places.length,
        discoveryRuns: run,
        exhausted,
        searchNotice,
        // Where the buyer-post searches got to (D-192): the next run tries new combinations.
        ...(s.postOffset != null ? { postOffset: s.postOffset } : {}),
        ...(s.postStats ? { postStats: s.postStats } : {}),
      }),
      last_discovery_at: new Date(),
      // Something failed: try again within the hour instead of tomorrow.
      next_discovery_at: added.length
        ? new Date(Date.now() + 15 * 60_000)
        : problems.length || unfinished
          ? new Date(Math.min(soon.getTime(), Date.now() + 30 * 60_000 * (unfinished ? 1 : 2)))
          : next,
      last_error: problems.length
        ? `${problemText(problems)}${failedAll ? ' We’ll try again within the hour.' : ' The other places were searched; we’ll retry these within the hour.'}`
        : null,
    });
  return { found, searched, problems, added };
}

/** One sentence per reason ("Couldn’t search A; B and C right now (busy)."), not one per place. */
export function problemText(problems) {
  const texts = problems.filter((p) => typeof p === 'string');
  const byWhy = new Map();
  for (const p of problems.filter((x) => typeof x !== 'string'))
    byWhy.set(p.why, [...(byWhy.get(p.why) ?? []), p.place]);
  for (const [why, places] of byWhy) {
    const names =
      places.length > 4
        ? `${places.slice(0, 4).join('; ')} and ${places.length - 4} more`
        : places.join('; ');
    texts.unshift(`Couldn’t search ${names} right now (${why}).`);
  }
  return texts.slice(0, 4).join(' ');
}

/**
 * D-171: search public posts for people asking for what we sell. A post with a published email becomes a
 * prospect while `canAdd()` allows; the rest wait on Buyer posts. Runs even when no prospects can be added
 * (monthly limit or the owner's target reached, D-192): posts don't count toward either.
 */
async function searchBuyerPosts(
  agent,
  ws,
  s,
  places,
  { canAdd = () => false, added = () => {} } = {},
) {
  const agentId = agent.id;
  await discoverPosts(agent, ws, s, places, {
    onEmail: async (post) => {
      if (!canAdd()) return;
      const id = await insertProspect(agent, {
        name: post.title?.split(/[?.!]/)[0]?.slice(0, 120) || post.email,
        email: post.email,
        phone: post.phone,
        city: post.place,
        source: 'social',
        sourceRef: `post:${post.url_hash.slice(0, 32)}`,
        sourceUrl: post.url,
        signals: {
          intent: [
            {
              key: 'request',
              evidence: String(post.need || post.title || '').slice(0, 220),
              url: post.url,
              topic: post.match || 'this',
            },
          ],
        },
      });
      if (!id) return;
      added();
      await db('growth_posts').where({ id: post.id }).update({ prospect_id: id });
      await enqueue(
        'growth.qualify',
        { prospectId: id },
        { queue: 'crawl', workspaceId: ws.id, maxAttempts: 2, uniqueKey: `growth.qualify:${id}` },
      );
    },
    // D-191: no email but a phone in the post: the person goes to Contacts (never cold-texted) so the
    // owner can follow up after replying on the post.
    onPhone: async (post) => {
      if (!s.addToContacts) return;
      await upsertGrowthContact(ws.id, {
        name: null,
        phone: post.phone,
        city: post.place,
        country: ws.country ?? null,
      });
    },
  }).catch((err) => logger.warn({ err: err.message, agentId }, 'growth buyer posts failed'));
}

/** Buyer posts when no prospects can be added this run; saves the moved search position. */
async function postsOnly(agent, ws, s) {
  if (!s.places?.length) return;
  await searchBuyerPosts(agent, ws, s, s.places);
  const fresh = settingsOf((await db('growth_agents').where({ id: agent.id }).first()) ?? agent);
  await db('growth_agents')
    .where({ id: agent.id })
    .update({
      settings: JSON.stringify({
        ...fresh,
        postOffset: s.postOffset,
        ...(s.postStats ? { postStats: s.postStats } : {}),
      }),
    });
}

/**
 * Intent search (D-165): the ICP's search phrases in each searched place (three places, two phrases a
 * run). A result only becomes a prospect when it shows intent about what we sell; the result is kept
 * as the evidence and the business's own site is then read like any other prospect.
 */
async function discoverIntent(agent, ws, s, places, limit) {
  const icp = icpOf(s);
  // Intent results are organisations' pages (tenders, job posts): none for a people-only agent.
  if (
    s.intentSearch === false ||
    s.audience === 'individuals' ||
    !icp.phrases?.length ||
    limit <= 0
  )
    return 0;
  const cfg = await getSetting('growth');
  if (cfg.intentSearch?.enabled === false) return 0;
  let found = 0;
  for (const place of places.slice(0, 3))
    for (const phrase of icp.phrases.slice(0, 2)) {
      if (found >= limit) return found;
      const results = await searchIntent({
        query: `${phrase} ${place}`,
        count: cfg.intentSearch?.perPlace ?? 8,
      }).catch(() => []);
      for (const r of results) {
        if (found >= limit) break;
        const signal = intentFromResult(r, icp);
        if (!signal) continue;
        let origin;
        try {
          origin = new URL(r.url).origin;
        } catch {
          continue;
        }
        const name =
          String(r.title)
            .split(/\s[|–—:-]\s/)[0]
            .trim()
            .slice(0, 200) || hostOf(origin);
        const id = await insertProspect(agent, {
          name,
          category: categoryOf(`${r.title} ${r.description}`),
          website: origin,
          email: null,
          city: place.split(',')[0].trim(),
          country: null,
          source: 'web',
          sourceRef: r.url.slice(0, 120),
          sourceUrl: r.url,
          signals: { intent: [signal] },
        });
        if (!id) continue;
        found += 1;
        await enqueue(
          'growth.qualify',
          { prospectId: id },
          { queue: 'crawl', workspaceId: ws.id, maxAttempts: 2, uniqueKey: `growth.qualify:${id}` },
        );
      }
    }
  return found;
}

const EMAIL_RE = /^[^\s@<>(),;:"]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
const URL_RE = /^(https?:\/\/)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i;
const PHONE_RE = /^\+?[\d\s().-]{7,24}$/;
const isPhone = (x) => PHONE_RE.test(x) && x.replace(/\D/g, '').length >= 8;

/** Column headers of an imported file (CSV/TSV from Excel or Google Sheets) → our fields. */
const HEADER_FIELDS = [
  [/^(full[\s_-]*)?name$|^contact([\s_-]*name)?$|^person$/i, 'name'],
  [/^first[\s_-]*name$/i, 'first'],
  [/^(last|sur)[\s_-]*name$/i, 'last'],
  [/e-?mail/i, 'email'],
  [/phone|mobile|whats\s*app|tel|cell|gsm/i, 'phone'],
  [/web\s*site|^url$|^site$|domain|link/i, 'website'],
  [/company|business|organi[sz]ation|brand|shop|store/i, 'company'],
];

function headerMap(cells) {
  const map = {};
  cells.forEach((c, i) => {
    const hit = HEADER_FIELDS.find(([re]) => re.test(String(c).trim()));
    if (hit && map[hit[1]] == null) map[hit[1]] = i;
  });
  return map.email != null || map.phone != null ? map : null;
}

const splitRow = (line, sep) => {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else quoted = !quoted;
    } else if (ch === sep && !quoted) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim());
};

const webOf = (w) => (w ? (/^https?:/i.test(w) ? w : `https://${w}`) : null);

/**
 * Parse pasted or imported contacts. Free text: one per line, "email", "email, name", "name <email>",
 * with a phone number and/or a website in any order. A file with a header row (name, email, phone,
 * website, company… as exported from Excel or Google Sheets) is read by its columns. Each entry needs an
 * email or a phone number.
 * @returns {{ entries: {email:string|null,name:string|null,phone:string|null,website:string|null,company:string|null}[], invalid: string[] }}
 */
export function parseContacts(text) {
  const entries = [];
  const invalid = [];
  const lines = String(text ?? '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim());
  const first = lines[0] ?? '';
  const sep = first.includes('\t') ? '\t' : first.includes(';') && !first.includes(',') ? ';' : ',';
  const head = headerMap(splitRow(first, sep));
  if (head) {
    for (const line of lines.slice(1)) {
      const cells = splitRow(line, sep);
      const get = (k) => (head[k] != null ? (cells[head[k]] ?? '').trim() : '');
      const email = get('email').toLowerCase();
      const phone = get('phone');
      const okEmail = EMAIL_RE.test(email) ? email : null;
      const okPhone = isPhone(phone) ? phone : null;
      if (!okEmail && !okPhone) {
        invalid.push(line.slice(0, 120));
        continue;
      }
      const name = get('name') || [get('first'), get('last')].filter(Boolean).join(' ') || null;
      const website = get('website');
      entries.push({
        email: okEmail,
        phone: okPhone,
        name: name ? name.slice(0, 200) : null,
        company: get('company') ? get('company').slice(0, 160) : null,
        website: website && URL_RE.test(website) ? webOf(website) : null,
      });
    }
    return { entries, invalid };
  }
  for (const raw of lines) {
    const line = raw.trim();
    const angle = line.match(/^(.*)<([^>]+)>(.*)$/);
    const parts = (angle ? [angle[2], angle[1], angle[3]] : line.split(/[,;\t|]/))
      .map((x) => x.trim().replace(/^["']|["']$/g, ''))
      .filter(Boolean);
    const email = parts.find((x) => EMAIL_RE.test(x)) ?? null;
    const phone = parts.find((x) => x !== email && isPhone(x)) ?? null;
    if (!email && !phone) {
      invalid.push(line.slice(0, 120));
      continue;
    }
    const rest = parts.filter((x) => x !== email && x !== phone);
    const website = rest.find((x) => URL_RE.test(x) && !x.includes(' ')) ?? null;
    const name = rest.find((x) => x !== website) ?? null;
    entries.push({
      email: email ? email.toLowerCase() : null,
      phone,
      name: name ? name.slice(0, 200) : null,
      company: null,
      website: webOf(website),
    });
  }
  return { entries, invalid };
}

export const MAX_ADD = 1000;

/**
 * The user's own contacts (people they know or met), typed, pasted or imported from a file. Entries with
 * an email go on the agent's list; every entry (also phone-only ones) is saved to Contacts with its phone.
 */
export async function addManualProspects(ws, { text, category = null }) {
  const agent = await getAgent(ws);
  const { entries, invalid } = parseContacts(text);
  if (!entries.length)
    throw new AppError('VALIDATION_FAILED', 'Add at least one email address or phone number', 422, {
      details: { fields: { text: 'Add at least one email address or phone number, one per line' } },
    });
  if (entries.length > MAX_ADD)
    throw new AppError('VALIDATION_FAILED', `Up to ${MAX_ADD} contacts at a time`, 422, {
      details: { fields: { text: `Up to ${MAX_ADD} contacts at a time` } },
    });
  const withEmail = entries.filter((e) => e.email);
  const { room } = withEmail.length ? await prospectRoom(ws) : { room: 0 };
  if (withEmail.length && room <= 0) await assertProspectRoom(ws);
  let added = 0;
  let duplicates = 0;
  let overLimit = 0;
  let phoneOnly = 0;
  for (const e of entries) {
    if (!e.email) {
      // A phone number only: nothing for the agent to email, but it belongs in Contacts.
      const c = await upsertGrowthContact(ws.id, { ...e, country: null });
      if (c) phoneOnly += 1;
      continue;
    }
    if (added >= room) {
      overLimit += 1;
      continue;
    }
    const [local, host] = e.email.split('@');
    const id = await insertProspect(agent, {
      name: e.name || e.company || (FREE_MAIL.test(e.email) ? local : host.split('.')[0]),
      category,
      website: e.website,
      email: e.email,
      phone: e.phone,
      signals: { manual: true, named: Boolean(e.name) },
      source: 'manual',
    });
    if (!id) {
      duplicates += 1;
      continue;
    }
    added += 1;
    await enqueue(
      'growth.qualify',
      { prospectId: id },
      { queue: 'crawl', workspaceId: ws.id, maxAttempts: 2, uniqueKey: `growth.qualify:${id}` },
    );
  }
  return { added, duplicates, invalid, overLimit, phoneOnly };
}

export async function insertProspect(agent, l) {
  const domain = l.website ? hostOf(l.website) : null;
  const email = l.email ? String(l.email).toLowerCase().slice(0, 254) : null;
  const dupe = await db('growth_prospects')
    .where({ agent_id: agent.id })
    .where((q) => {
      if (domain) q.orWhere({ domain });
      if (email) q.orWhere({ email });
      if (l.sourceRef) q.orWhere({ source_ref: l.sourceRef });
    })
    .first('id');
  if (dupe || (!domain && !email)) return null;
  // D-176: only the kind of prospect the owner wants (people they add themselves always count).
  const party = partyOf(l);
  if (l.source !== 'manual' && !wanted(settingsOf(agent).audience, party)) return null;
  try {
    const [id] = await db('growth_prospects').insert({
      public_id: newPublicId(),
      workspace_id: agent.workspace_id,
      agent_id: agent.id,
      name: String(l.name).slice(0, 200),
      category: l.category ?? null,
      website: l.website ? String(l.website).slice(0, 500) : null,
      domain,
      email,
      phone: l.phone ? String(l.phone).slice(0, 40) : null,
      city: l.city ? String(l.city).slice(0, 120) : null,
      country: l.country ? String(l.country).slice(0, 2).toUpperCase() : null,
      socials: JSON.stringify(l.socials ?? {}),
      signals: JSON.stringify(l.signals ?? {}),
      source: l.source ?? 'osm',
      party,
      source_ref: l.sourceRef ? String(l.sourceRef).slice(0, 120) : null,
      source_url: l.sourceUrl ? String(l.sourceUrl).slice(0, 500) : null,
      token: crypto.randomBytes(18).toString('base64url'),
    });
    return id;
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') return null;
    throw err;
  }
}

// ---------------------------------------------------------------- qualification

const FREE_MAIL = /@(gmail|yahoo|hotmail|outlook|live|icloud|aol|ymail|proton(mail)?)\./i;

/**
 * Fit score. Missing live chat / online booking only count when the business sells customer messaging
 * (`pitch` 'engagement', D-152); for everyone else they say nothing about the fit.
 */
export function scoreProspect(p, agent, pitch = 'engagement') {
  const s = json(p.signals) ?? {};
  const settings = settingsOf(agent);
  let score = 40;
  const why = [];
  const engagement = pitch === 'engagement';
  if (engagement && s.hasChat === false) {
    score += 25;
    why.push('no live chat on their website');
  }
  if (
    engagement &&
    s.hasBooking === false &&
    ['clinic', 'salon', 'gym', 'hotel', 'restaurant'].includes(p.category)
  ) {
    score += 10;
    why.push('no online booking');
  }
  if (s.reachable !== false && p.website) score += 10;
  if (settings.categories.includes(p.category)) score += 10;
  if (p.email && p.domain && p.email.endsWith(`@${p.domain}`)) score += 5;
  else if (p.email && FREE_MAIL.test(p.email)) {
    score += 5;
    why.push('small team (personal email)');
  }
  return { score: Math.min(100, score), reason: why.join(', ') || 'matches your ideal customer' };
}

/**
 * D-194: may this address get a first business email without prior consent? Null when yes, else the reason.
 * `publishedCountries` (CASL, Spam Act, PECR) allow an address the business published itself, for an email
 * about their work; every other country in `blockedCountries` needs consent first.
 */
export function consentProblem(p, cfg) {
  const country = p.country ? String(p.country).toUpperCase() : null;
  if (!country || !p.email) return null;
  const rule = cfg.publishedCountries?.[country];
  const email = String(p.email).toLowerCase();
  const domain = email.split('@')[1] ?? '';
  const ownDomain = Boolean(
    p.domain &&
    (domain === p.domain || domain.endsWith(`.${p.domain}`) || p.domain.endsWith(`.${domain}`)),
  );
  const onSite = (json(p.signals)?.emails ?? []).some((e) => String(e).toLowerCase() === email);
  if (rule === 'published') {
    if (ownDomain || (onSite && p.website)) return null;
    return `In ${country} we only write to an address the business publishes on its own website`;
  }
  if (rule === 'corporate') {
    if ((p.party ?? 'business') === 'business' && ownDomain && !FREE_MAIL.test(email)) return null;
    return `In ${country} we only write to companies on their own email domain (not sole traders)`;
  }
  if ((cfg.blockedCountries ?? []).includes(country))
    return `Cold email needs prior consent in ${country}`;
  return null;
}

async function skip(p, reason) {
  await db('growth_prospects')
    .where({ id: p.id })
    .update({ status: 'skipped', skip_reason: reason.slice(0, 200), next_send_at: null });
  return { status: 'skipped', reason };
}

/**
 * D-135: one real AI question ("best salon in Ikeja?") for the first email: "it suggested X and Y, not
 * you". Only with a working AI key (never simulated) and only for prospects worth writing to.
 */
async function visibilityHook(p, cfg) {
  if (cfg.visibilityBait === false || !p.city || p.source === 'manual') return null;
  try {
    const ws = await db('workspaces').where({ id: p.workspace_id }).first();
    return await lightCheck(ws, {
      business: p.name,
      category: p.category,
      city: p.city,
      website: p.website,
    });
  } catch {
    return null;
  }
}

export async function qualify(prospectId) {
  let p = await db('growth_prospects').where({ id: prospectId }).first();
  if (!p || p.status !== 'found') return null;
  const agent = await db('growth_agents').where({ id: p.agent_id }).first();
  const cfg = await getSetting('growth');
  const signals = json(p.signals) ?? {};
  let site = null;
  if (!signals.enriched && p.website) {
    site = await enrichSite(p.website, { userAgent: cfg.userAgent });
    const email = p.email ?? site.emails?.[0] ?? null;
    const patch = {
      signals: JSON.stringify({
        ...signals,
        ...(site.signals ?? {}),
        reachable: site.reachable,
        enriched: true,
        // Other addresses on the site: tried next if the first one bounces (D-132).
        emails: (site.emails ?? []).slice(0, 5),
        // D-165: page facts and the people the business publishes (names and titles only).
        facts: site.facts ?? null,
        people: (site.people ?? []).slice(0, 8),
      }),
      socials: JSON.stringify({ ...(json(p.socials) ?? {}), ...(site.socials ?? {}) }),
      email: email ? email.toLowerCase().slice(0, 254) : null,
      // D-151: the phone the site publishes (tel: link, WhatsApp link or text) when the listing had none.
      ...(!p.phone && site.phones?.length
        ? { phone: String(site.phones[0].number).slice(0, 40) }
        : {}),
    };
    if (site.phones?.length)
      patch.signals = JSON.stringify({
        ...JSON.parse(patch.signals),
        phones: site.phones.slice(0, 5),
      });
    try {
      await db('growth_prospects').where({ id: p.id }).update(patch);
    } catch (err) {
      if (err.code !== 'ER_DUP_ENTRY') throw err;
      return skip(p, 'Already on your list');
    }
    p = await db('growth_prospects').where({ id: p.id }).first();
  }
  if (!p.email) {
    // Nothing to email, but a phone number is still worth having for a call (D-151).
    const saved = p.phone ? await saveProspectContact(p, agent).catch(warnContact(p)) : null;
    return skip(p, saved ? 'No public email (phone saved to Contacts)' : 'No public email address');
  }
  const local = p.email.split('@')[0];
  if (cfg.skipLocalParts.includes(local)) return skip(p, 'Only a no-reply or legal address');
  const refused = consentProblem(p, cfg);
  if (refused) return skip(p, refused);
  if ((await suppressed(p.workspace_id, [p.email])).size)
    return skip(p, 'Unsubscribed or bounced before');
  // D-165: check the address (and the site's other addresses when it fails) before writing to it.
  const check = await verifiedEmail(p);
  if (!check) return skip(p, 'Email address can’t receive mail');
  p = check.prospect;
  // The working address may be a different one from the site: same consent rule (D-194).
  const stillRefused = consentProblem(p, cfg);
  if (stillRefused) return skip(p, stillRefused);
  if (p.source === 'manual' || p.source === 'referral') {
    // Added by the user (someone they know), or suggested by someone at the business: no fit score or
    // CRM check, the safety rules above still apply.
    await db('growth_prospects')
      .where({ id: p.id })
      .update({
        status: 'qualified',
        fit_score: 100,
        fit_reason:
          p.source === 'referral'
            ? `Suggested by ${json(p.signals)?.referredBy ?? 'someone at the business'}`
            : 'Added by you',
        temperature: 'warm',
        email_status: check.status,
        checked_at: new Date(),
        next_send_at: new Date(),
      });
    await saveProspectContact(p, agent).catch(warnContact(p));
    return { status: 'qualified', score: 100 };
  }
  const known = await db('contacts')
    .where({ workspace_id: p.workspace_id, email: p.email })
    .whereNull('deleted_at')
    .first('id');
  if (known) return skip(p, 'Already in your CRM');
  const ws = await db('workspaces').where({ id: p.workspace_id }).first();
  const settings = settingsOf(agent);
  const pitch = pitchOf(settings, await isHouse(ws));
  // D-165: why they might buy (evidence), who decides there, and a weighted score with a temperature.
  const icp = icpOf(settings);
  if (settings.roles?.length) icp.roles = [...settings.roles, ...(icp.roles ?? [])];
  const sig = json(p.signals) ?? {};
  const evidence = detectSignals({ site, prospect: p, icp });
  const contact = bestContact(site?.people ?? sig.people ?? [], {
    roles: icp.roles,
    emails: sig.emails ?? [],
  });
  const lead = leadScore({
    prospect: p,
    icp,
    categories: settings.categories,
    evidence,
    contact,
    emailStatus: check.status,
    reachable: sig.reachable,
    weights: cfg.scoreWeights,
    minScore: cfg.minLeadScore ?? 40,
  });
  const reason = reasonOf(evidence, icp, p);
  const intel = {
    fit_score: lead.score,
    fit_reason: reason.slice(0, 500),
    temperature: lead.temperature,
    score_breakdown: JSON.stringify(lead.breakdown),
    need: needOf(evidence, icp),
    evidence: JSON.stringify(evidence.list.slice(0, 8)),
    evidence_level: evidence.level,
    contact_name: contact?.name ?? null,
    contact_title: contact?.title ?? null,
    contact_email: contact?.email ?? null,
    contact_source: contact ? (p.website ?? null) : null,
    email_status: check.status,
    checked_at: new Date(),
    source_url: p.source_url ?? p.website ?? null,
  };
  if (lead.temperature === 'unqualified')
    return db('growth_prospects')
      .where({ id: p.id })
      .update({ ...intel, status: 'skipped', skip_reason: 'Low fit' });
  // The owner asked for warm or hot leads only: keep the rest on the list without writing to them.
  const rank = { cold: 0, warm: 1, hot: 2 };
  const floor = { all: 0, warm: 1, hot: 2 }[settings.quality ?? 'all'] ?? 0;
  if (rank[lead.temperature] < floor)
    return db('growth_prospects')
      .where({ id: p.id })
      .update({
        ...intel,
        status: 'skipped',
        skip_reason: `Below your lead filter (${lead.temperature})`,
      });
  // A decision-maker whose own address the business published gets the email.
  // Same safety rules as the first address: not unsubscribed or bounced before, not already a customer.
  if (
    contact?.email &&
    contact.email !== p.email &&
    !consentProblem({ ...p, email: contact.email }, cfg) &&
    (await usableAddress(p, contact.email))
  ) {
    const theirs = await checkEmail(contact.email, { siteHost: p.domain });
    if (theirs.status !== 'invalid')
      try {
        await db('growth_prospects').where({ id: p.id }).update({ email: contact.email });
        p = { ...p, email: contact.email };
        intel.email_status = theirs.status;
      } catch (err) {
        if (err.code !== 'ER_DUP_ENTRY') throw err;
      }
  }
  const score = lead.score;
  // "An AI assistant didn't name you" only fits a pitch about being found and answering customers.
  const aiVisibility = pitch === 'engagement' ? await visibilityHook(p, cfg) : null;
  await db('growth_prospects')
    .where({ id: p.id })
    .update({
      ...(aiVisibility
        ? { signals: JSON.stringify({ ...(json(p.signals) ?? {}), aiVisibility }) }
        : {}),
      ...intel,
      status: 'qualified',
      next_send_at: new Date(),
    });
  await saveProspectContact(p, agent).catch(warnContact(p));
  return { status: 'qualified', score, temperature: lead.temperature };
}

/** May the agent write to this other address of the prospect's business? */
async function usableAddress(p, email) {
  const e = String(email).toLowerCase();
  const cfg = await getSetting('growth');
  if (cfg.skipLocalParts.includes(e.split('@')[0]) || notBusinessEmail(e, p.domain)) return false;
  if ((await suppressed(p.workspace_id, [e])).size) return false;
  const known = await db('contacts')
    .where({ workspace_id: p.workspace_id, email: e })
    .whereNull('deleted_at')
    .first('id');
  return !known;
}

/**
 * The prospect's address checked (D-165); an invalid one is swapped for another address the site
 * published. Returns { prospect, status } or null when none can receive mail.
 */
async function verifiedEmail(p) {
  const sig = json(p.signals) ?? {};
  const candidates = [p.email, ...(sig.emails ?? [])].filter((e, i, a) => e && a.indexOf(e) === i);
  for (const email of candidates) {
    if (email !== p.email && !(await usableAddress(p, email))) continue;
    const r = await checkEmail(email, { siteHost: p.domain });
    if (r.status === 'invalid') continue;
    if (email !== p.email) {
      try {
        await db('growth_prospects').where({ id: p.id }).update({ email });
      } catch (err) {
        if (err.code === 'ER_DUP_ENTRY') continue;
        throw err;
      }
      p = { ...p, email };
    }
    return { prospect: p, status: r.status };
  }
  return null;
}

// ---------------------------------------------------------------- contacts (D-151)

export const PROSPECT_TAG = 'Growth prospect';
const warnContact = (p) => (err) =>
  logger.warn({ err: err.message, prospect: p.public_id }, 'growth: could not save to Contacts');

/**
 * Find or create the CRM contact for someone the agent found or the user added: name, email, phone
 * (E.164), business name, city; tagged "Growth prospect". Never marks consent and never emits
 * lead.captured (no speed-to-lead calls or texts to cold prospects). Returns the contact row or null.
 */
export async function upsertGrowthContact(workspaceId, e) {
  const ws = await db('workspaces').where({ id: workspaceId }).first('id', 'country');
  const repo = scoped(db, Number(ws.id));
  const email = e.email ? String(e.email).toLowerCase().slice(0, 254) : null;
  const phone = e.phone ? normalizePhone(e.phone, e.country || ws.country || 'NG') : null;
  if (!email && !phone) return null;
  let c = email
    ? await repo.table('contacts').where({ email }).whereNull('deleted_at').first()
    : null;
  if (!c && phone)
    c = await repo.table('contacts').where({ phone_e164: phone }).whereNull('deleted_at').first();
  let created = false;
  if (c) {
    const patch = {};
    if (!c.phone_e164 && phone) patch.phone_e164 = phone;
    if (!c.email && email) patch.email = email;
    if (!c.name && e.name) patch.name = String(e.name).slice(0, 200);
    if (!c.company && e.company) patch.company = String(e.company).slice(0, 160);
    if (Object.keys(patch).length) await repo.table('contacts').where({ id: c.id }).update(patch);
  } else {
    const [id] = await repo.insert('contacts', {
      public_id: newPublicId(),
      name: e.name ? String(e.name).slice(0, 200) : null,
      email,
      phone_e164: phone,
      company: e.company ? String(e.company).slice(0, 160) : null,
      city: e.city ? String(e.city).slice(0, 120) : null,
      country: e.country ? String(e.country).slice(0, 2).toUpperCase() : null,
      lifecycle: 'lead',
      source: 'growth_agent',
      last_seen_at: new Date(),
    });
    c = await repo.table('contacts').where({ id }).first();
    created = true;
  }
  for (const [type, address] of [
    ['email', email],
    ['sms', phone],
  ])
    if (address)
      await db.raw(
        'INSERT IGNORE INTO contact_channels (workspace_id, contact_id, type, address) VALUES (?,?,?,?)',
        [ws.id, c.id, type, address],
      );
  if (created) {
    await db.raw(
      'INSERT IGNORE INTO tags (public_id, workspace_id, name, color) VALUES (?,?,?,?)',
      [newPublicId(), ws.id, PROSPECT_TAG, 'blue'],
    );
    const tag = await repo.table('tags').where({ name: PROSPECT_TAG }).first('id');
    await db.raw(
      'INSERT IGNORE INTO contact_tags (workspace_id, contact_id, tag_id) VALUES (?,?,?)',
      [ws.id, c.id, tag.id],
    );
  }
  return c;
}

/** Put a prospect in Contacts when the agent's "Add to Contacts" switch is on. */
export async function saveProspectContact(p, agent) {
  if (!settingsOf(agent).addToContacts || p.contact_id) return null;
  const fresh = await db('growth_prospects').where({ id: p.id }).first();
  if (!fresh || fresh.contact_id) return null;
  const c = await upsertGrowthContact(fresh.workspace_id, {
    name: fresh.name,
    email: fresh.email,
    phone: fresh.phone,
    company: fresh.source === 'manual' ? null : fresh.name,
    city: fresh.city,
    country: fresh.country,
  });
  if (c) await db('growth_prospects').where({ id: fresh.id }).update({ contact_id: c.id });
  return c;
}

// ---------------------------------------------------------------- sending

const RETRY_MS = 60 * 60_000;
/** An approved email that couldn't go out yet (see sendMessage): sent again before writing a new one. */
const unsent = (p, kinds) =>
  db('growth_messages')
    .where({ prospect_id: p.id, status: 'approved' })
    .whereIn('kind', kinds)
    .orderBy('id')
    .first();

const linkStep = (step, kind) => (kind === 'nurture' ? `n${step}` : kind === 'reply' ? 'r' : step);
const links = (p, step, kind = 'outreach') => ({
  clickUrl: `${env.APP_URL}/g/${p.token}/${linkStep(step, kind)}`,
  unsubscribeUrl: `${env.APP_URL}/g/${p.token}/unsubscribe`,
});

/** Artists (D-172): the button says what it does ("▶ Listen to “Song”"), unless the owner set their own words. */
async function songButton(ws, settings) {
  if (String(settings.buttonText ?? '').trim()) return null;
  const t = await featuredTrack(ws.id).catch(() => null);
  if (!t || !(await isArtist(ws, settings))) return null;
  return `▶ Listen to “${t.title.slice(0, 40)}”`;
}

/** Send one approved message. Throws the Business Email error (caps, pause, spam) on refusal. */
export async function sendMessage(ws, agent, p, msg) {
  const sender = await senderFor(agent);
  if (!sender) throw new AppError('GROWTH_NO_SENDER', 'Choose an address to send from', 422);
  const { address, domain } = sender;
  const repo = scoped(db, ws.id);
  let thread = p.thread_id
    ? await repo.table('email_threads').where({ id: p.thread_id }).first()
    : null;
  if (!thread) {
    // No CRM contact yet: cold prospects only become contacts when they respond.
    const [id] = await repo.insert('email_threads', {
      public_id: newPublicId(),
      domain_id: domain.id,
      address_id: address.id,
      contact_id: null,
      folder: 'inbox',
      subject: msg.subject.slice(0, 255),
      counterpart: p.email,
      counterpart_name: p.name,
      last_message_at: new Date(),
    });
    thread = await repo.table('email_threads').where({ id }).first();
  }
  const parts = {
    ...links(p, msg.step, msg.kind),
    settings: settingsOf(agent),
    business: ws.name,
  };
  const text = render(msg, parts);
  // The link is a button with words on it in the HTML part (D-167).
  const html = renderHtml(msg, {
    ...parts,
    label: (await songButton(ws, parts.settings)) || buttonLabel(parts.settings, await isHouse(ws)),
    color: brandKit(ws).colors?.[0],
  });
  const em = await createOutgoing(ws, domain, address, {
    to: [{ address: p.email, name: p.name }],
    subject: msg.kind === 'reply' ? reSubject(thread.subject) : msg.subject,
    text,
    html,
    thread,
    status: 'draft',
    aiGenerated: Boolean(msg.ai_written),
    listUnsubscribe: parts.unsubscribeUrl,
  });
  try {
    await queueSend(ws, domain, em);
  } catch (err) {
    await db('email_messages').where({ id: em.id }).update({ status: 'failed' });
    // A refusal for now (daily cap, paused domain) keeps the approved email and tries it again later,
    // edits included. Spam-looking content, or an email that has waited three days, is given up.
    const stale = Date.now() - new Date(msg.created_at ?? Date.now()).getTime() > 3 * DAY;
    const giveUp = err.code === 'EMAIL_LOOKS_LIKE_SPAM' || stale;
    await db('growth_messages')
      .where({ id: msg.id })
      .update({
        status: giveUp ? 'failed' : 'approved',
        error: String(err.message).slice(0, 300),
      });
    const later = new Date(Date.now() + RETRY_MS);
    const due = (msg.kind ?? 'outreach') === 'outreach' ? 'next_send_at' : 'nurture_next_at';
    await db('growth_prospects')
      .where({ id: p.id })
      .whereIn('status', due === 'next_send_at' ? ACTIVE : INTERESTED)
      .update({ [due]: later });
    throw err;
  }
  await db('growth_messages')
    .where({ id: msg.id })
    .update({ status: 'sent', email_message_id: em.id, sent_at: new Date(), error: null });
  if (msg.kind === 'nurture' || msg.kind === 'reply') {
    await afterFollowUp(agent, p, msg, thread);
    return em;
  }
  const s = settingsOf(agent);
  const gcfg = await getSetting('growth');
  const steps = Math.min(s.steps, gcfg.maxSteps);
  // The owner's own spacing (D-165), else the platform's.
  const own = s.followUpDays?.[msg.step - 1];
  const gap =
    msg.step < steps
      ? (own ?? (gcfg.stepDays[msg.step] ?? 7) - (gcfg.stepDays[msg.step - 1] ?? 0))
      : 7;
  await db('growth_prospects')
    .where({ id: p.id })
    .whereIn('status', ACTIVE)
    .update({
      status: 'contacting',
      step: msg.step,
      thread_id: thread.id,
      last_sent_at: new Date(),
      // After the last email we wait a week for a late reply, then mark the prospect finished.
      next_send_at: new Date(Date.now() + Math.max(1, gap) * DAY),
    });
  return em;
}

async function lastSent(p) {
  return db('growth_messages')
    .where({ prospect_id: p.id, status: 'sent' })
    .orderBy('step', 'desc')
    .first();
}

/** Write the next email for a due prospect: queue it for approval or send it. */
async function advance(ws, agent, p) {
  const s = settingsOf(agent);
  const cfg = await getSetting('growth');
  const steps = Math.min(s.steps, cfg.maxSteps);
  if (p.step >= steps) {
    await db('growth_prospects')
      .where({ id: p.id })
      .update({ status: 'finished', next_send_at: null });
    return 'finished';
  }
  const pending = await db('growth_messages')
    .where({ prospect_id: p.id, status: 'pending_approval' })
    .first('id');
  if (pending) return 'waiting';
  const retry = await unsent(p, ['outreach']);
  if (retry) {
    await sendMessage(ws, agent, p, retry);
    return 'sent';
  }
  const step = p.step + 1;
  // Never start writing to another company's reporting/legal/hiring address picked up from a site.
  if (step === 1 && p.email && notBusinessEmail(p.email, p.domain)) {
    await skip(p, 'Email belongs to another company (not this business)');
    return 'finished';
  }
  const previous = await lastSent(p);
  const own = await agentTemplates(ws, s);
  if (own.hold) return 'waiting'; // D-206: edited templates wait for a new review
  const mail = await writeEmail(ws, p, { ...s, steps, ownTemplates: own.use }, step, previous);
  const subject = step > 1 && previous ? reSubject(previous.subject) : mail.subject;
  const [id] = await db('growth_messages').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    prospect_id: p.id,
    step,
    subject: subject.slice(0, 255),
    body: mail.body,
    ai_written: mail.aiWritten,
    kind: 'outreach',
    status: s.approval ? 'pending_approval' : 'approved',
  });
  const msg = await db('growth_messages').where({ id }).first();
  if (s.approval) {
    await db('growth_prospects').where({ id: p.id }).update({ next_send_at: null });
    return 'pending';
  }
  await sendMessage(ws, agent, p, msg);
  return 'sent';
}

/** Who is due an email now, and how much of today's limit is left (shown next to "Send now"). */
export async function sendQueue(agent) {
  const now = new Date();
  const [{ n: ready }] = await db('growth_prospects')
    .where({ agent_id: agent.id })
    .whereIn('status', ACTIVE)
    .whereNotNull('next_send_at')
    .where('next_send_at', '<=', now)
    .count({ n: '*' });
  const [{ n: followUps }] = await db('growth_prospects')
    .where({ agent_id: agent.id })
    .whereIn('status', INTERESTED)
    .whereNotNull('nurture_next_at')
    .where('nurture_next_at', '<=', now)
    .count({ n: '*' });
  const ws = await db('workspaces').where({ id: agent.workspace_id }).first();
  const dailyCap = await dailyCapFor(agent, ws);
  const today = await sentToday(agent);
  return {
    ready: Number(ready),
    followUps: Number(followUps),
    sentToday: today,
    dailyCap,
    left: Math.max(0, dailyCap - today),
  };
}

async function sentToday(agent) {
  const [{ n }] = await db('growth_messages as m')
    .join('growth_prospects as p', 'p.id', 'm.prospect_id')
    .where('p.agent_id', agent.id)
    .where('m.status', 'sent')
    .where('m.sent_at', '>=', new Date(Date.now() - DAY))
    .count({ n: '*' });
  return Number(n);
}

/**
 * Prospects whose check never finished (a crashed or lost job): checked again after a few hours, and
 * given up after three days so they don't sit on the list (or the allowance) forever.
 */
async function sweepUnchecked(agent) {
  const now = Date.now();
  await db('growth_prospects')
    .where({ agent_id: agent.id, status: 'found' })
    .where('created_at', '<', new Date(now - 3 * DAY))
    .update({ status: 'skipped', skip_reason: 'Couldn’t check this business', next_send_at: null });
  const stuck = await db('growth_prospects')
    .where({ agent_id: agent.id, status: 'found' })
    .where('created_at', '<', new Date(now - 6 * 3600_000))
    .limit(25)
    .pluck('id');
  const day = new Date().toISOString().slice(0, 10);
  for (const id of stuck)
    await enqueue(
      'growth.qualify',
      { prospectId: id },
      {
        queue: 'crawl',
        workspaceId: agent.workspace_id,
        maxAttempts: 1,
        uniqueKey: `growth.qualify:${id}:${day}`,
      },
    );
}

/** Bounced/complained emails stop their prospect (and suppress the address). */
async function checkBounces(agent) {
  const rows = await db('growth_prospects as p')
    .join('growth_messages as m', 'm.prospect_id', 'p.id')
    .join('email_messages as e', 'e.id', 'm.email_message_id')
    .where('p.agent_id', agent.id)
    .whereIn('p.status', ['contacting', ...INTERESTED])
    .whereIn('e.status', ['bounced', 'complained'])
    .distinct('p.id', 'p.workspace_id', 'p.email');
  for (const r of rows) await prospectBounced(r.id, r.email);
  return rows.length;
}

const sameCompany = (a, b) => {
  const da = String(a ?? '').split('@')[1];
  const db2 = String(b ?? '').replace(/^.*@/, '');
  return Boolean(da && db2 && (da === db2 || da.endsWith(`.${db2}`) || db2.endsWith(`.${da}`)));
};

/**
 * Write to another address of the same business instead (D-132): the one an automatic reply
 * suggested ("please email reservations@…") or the next address found on their website after a
 * bounce. Only the same company's domain (or, for website addresses, what the site itself lists),
 * never a suppressed or already tried address, and at most `maxRedirects` times per prospect.
 * The first email is written again for the new address. Returns the new address or null.
 */
export async function tryAlternate(p, candidates, why) {
  if (!['qualified', 'contacting'].includes(p.status)) return null;
  const signals = json(p.signals) ?? {};
  const tried = new Set([...(signals.triedEmails ?? []), p.email].filter(Boolean));
  if (tried.size > 3) return null;
  const cfg = await getSetting('growth');
  const blocked = await suppressed(p.workspace_id, candidates);
  const alt = candidates
    .map((e) => String(e).toLowerCase())
    .find(
      (e) =>
        !tried.has(e) &&
        !blocked.has(e) &&
        !cfg.skipLocalParts.includes(e.split('@')[0]) &&
        !notBusinessEmail(e, p.domain) &&
        (why === 'bounce' || sameCompany(e, p.email) || sameCompany(e, p.domain)),
    );
  if (!alt) return null;
  try {
    await db('growth_prospects')
      .where({ id: p.id })
      .update({
        email: alt,
        status: 'qualified',
        step: 0,
        thread_id: null,
        next_send_at: new Date(),
        signals: JSON.stringify({
          ...signals,
          triedEmails: [...tried, alt],
          redirect: { from: p.email, why, at: new Date().toISOString() },
        }),
      });
  } catch (err) {
    if (err.code !== 'ER_DUP_ENTRY') throw err;
    return null; // already a prospect of this agent
  }
  await discardPending(p);
  logger.info({ prospect: p.public_id, why }, 'growth agent: writing to another address');
  return alt;
}

/** An address bounced: try another one of theirs, else stop the prospect. */
async function prospectBounced(prospectId, address) {
  const p = await db('growth_prospects').where({ id: prospectId }).first();
  if (!p) return;
  await suppress(p.workspace_id, address, 'bounce', 'growth agent');
  if (p.email !== address) return;
  const site = (json(p.signals) ?? {}).emails ?? [];
  if (await tryAlternate(p, site, 'bounce')) return;
  await db('growth_prospects')
    .where({ id: p.id })
    .update({ status: 'bounced', next_send_at: null, nurture_next_at: null });
}

// A bounce that came back as an email (D-132).
on('email.bounced', async ({ workspaceId, addresses }) => {
  const rows = await db('growth_prospects')
    .where({ workspace_id: workspaceId })
    .whereIn('email', addresses)
    .whereIn('status', ['qualified', 'contacting', ...INTERESTED])
    .select('id', 'email');
  for (const r of rows) await prospectBounced(r.id, r.email);
});

/**
 * Sending windows in the workspace's time zone. First emails: `business` weekdays 08–18 (default),
 * `daily` every day 08–20, `any` any time. Follow-ups to interested people: every day 07–21 (any time
 * with `any`), so an email can follow a click within minutes.
 */
const inHours = (tz, at = new Date(), mode = 'business') => {
  if (mode === 'any') return true;
  const p = zonedParts(at, tz || 'Africa/Lagos');
  if (mode === 'daily') return p.hh >= 8 && p.hh < 20;
  if (mode === 'nurture') return p.hh >= 7 && p.hh < 21;
  return !['sat', 'sun'].includes(p.weekday) && p.hh >= 8 && p.hh < 18;
};

/** When the agent sends first emails (see inHours), and when the window opens next. */
export function sendingWindow(tz, now = new Date(), mode = 'business') {
  const timezone = tz || 'Africa/Lagos';
  if (inHours(tz, now, mode)) return { open: true, nextAt: null, timezone, mode };
  // The next full hour that is inside the window (at most a weekend away).
  const t = new Date(now);
  t.setUTCMinutes(0, 0, 0);
  for (let i = 0; i < 24 * 4; i += 1) {
    t.setUTCHours(t.getUTCHours() + 1);
    if (inHours(tz, t, mode)) return { open: false, nextAt: t, timezone, mode };
  }
  return { open: false, nextAt: null, timezone, mode };
}

export async function runAgent(agent, { ignoreHours = false, batch = 10 } = {}) {
  const ws = await db('workspaces').where({ id: agent.workspace_id }).first();
  if (!ws) return { sent: 0 };
  await checkBounces(agent);
  await sweepUnchecked(agent);
  if (agent.next_discovery_at && new Date(agent.next_discovery_at) <= new Date())
    await enqueue(
      'growth.discover',
      { agentId: agent.id },
      { workspaceId: ws.id, uniqueKey: `growth.discover:${agent.id}:${hourKey()}` },
    );
  const s = settingsOf(agent);
  const outreachOpen = ignoreHours || inHours(ws.timezone, new Date(), s.sendHours);
  const nurtureOpen =
    ignoreHours || inHours(ws.timezone, new Date(), s.sendHours === 'any' ? 'any' : 'nurture');
  if (!outreachOpen && !nurtureOpen) return { sent: 0, outsideHours: true };
  let room = (await dailyCapFor(agent, ws)) - (await sentToday(agent));
  if (room <= 0) return { sent: 0, capped: true };
  const now = new Date();
  // Interested people first: they're the closest to buying.
  const nurtureDue = nurtureOpen
    ? await db('growth_prospects')
        .where({ agent_id: agent.id })
        .whereIn('status', INTERESTED)
        .whereNotNull('nurture_next_at')
        .where('nurture_next_at', '<=', now)
        .orderBy('nurture_next_at')
        .limit(Math.min(room, batch))
    : [];
  // D-206: templates that changed since they were approved hold first emails until reviewed.
  const holdOutreach = (await agentTemplates(ws, s)).hold;
  const outreachDue =
    outreachOpen && !holdOutreach
      ? await db('growth_prospects')
          .where({ agent_id: agent.id })
          .whereIn('status', ACTIVE)
          .whereNotNull('next_send_at')
          .where('next_send_at', '<=', now)
          .orderBy('next_send_at')
          .limit(Math.max(0, Math.min(room - nurtureDue.length, batch)))
      : [];
  const due = [
    ...nurtureDue.map((p) => ({ p, step: advanceNurture })),
    ...outreachDue.map((p) => ({ p, step: advance })),
  ];
  const out = { sent: 0, pending: 0, finished: 0, followUps: 0 };
  if (holdOutreach) out.templateReview = true;
  for (const { p, step } of due) {
    if (room <= 0) break;
    // Claim the prospect first, so an overlapping run (the schedule and "Send now") can't write to the
    // same business twice. The claim is a short lease: if this run fails, it's due again later.
    if (!(await claim(p, step === advanceNurture ? 'nurture_next_at' : 'next_send_at'))) continue;
    try {
      const r = await step(ws, agent, p);
      if (r === 'sent') room -= 1;
      if (r === 'sent' && step === advanceNurture) out.followUps += 1;
      if (r === 'sent') out.sent += 1;
      else if (r === 'pending') out.pending += 1;
      else if (r === 'finished') out.finished += 1;
    } catch (err) {
      // Business Email refused (daily cap, paused domain, spam check): stop for now and say why.
      await db('growth_agents')
        .where({ id: agent.id })
        .update({ last_error: String(err.message).slice(0, 500) });
      out.error = String(err.message).slice(0, 500);
      if (['EMAIL_PAUSED', 'EMAIL_NOT_READY', 'EMAIL_LOOKS_LIKE_SPAM'].includes(err.code))
        await pause(agent, String(err.message).slice(0, 300));
      break;
    }
  }
  return out;
}

/** Move the due time a little into the future if it is still what we read; false when someone else did. */
async function claim(p, column) {
  if (!p[column]) return false;
  const n = await db('growth_prospects')
    .where({ id: p.id })
    .where(column, p[column])
    .update({ [column]: new Date(Date.now() + 15 * 60_000) });
  return n === 1;
}

export async function tick() {
  const cfg = await getSetting('growth');
  if (!cfg.enabled || cfg.globalPaused) return { agents: 0 };
  const agents = await db('growth_agents').where({ status: 'running', admin_paused: false });
  for (const a of agents)
    await runAgent(a).catch((err) => logger.warn({ err, agentId: a.id }, 'growth tick failed'));
  return { agents: agents.length };
}

// ---------------------------------------------------------------- follow-ups after interest (D-108)

export const houseWorkspace = async () => {
  const cfg = await getSetting('growth');
  return cfg.houseWorkspaceId
    ? db('workspaces').where({ public_id: cfg.houseWorkspaceId }).first()
    : null;
};

/** Plans and prices to quote: the owner's text, or (house workspace) the platform's public plans. */
export async function pricingFor(agent, ws) {
  const s = settingsOf(agent);
  if (s.pricing) return s.pricing;
  const house = await houseWorkspace();
  if (!house || house.id !== ws.id) return '';
  const plans = await db('plans').where({ is_public: true, is_agency: false }).orderBy('sort');
  const cur = ws.currency || 'NGN';
  return plans
    .map((pl) => {
      const price = json(pl.prices)?.[cur]?.monthly ?? json(pl.prices)?.USD?.monthly;
      if (price == null) return null;
      const label =
        Number(price) === 0
          ? 'free'
          : `${formatMoney(price, json(pl.prices)?.[cur] ? cur : 'USD')}/month`;
      return `${pl.name} ${label}${pl.trial_days ? ` (${pl.trial_days}-day free trial)` : ''}`;
    })
    .filter(Boolean)
    .join('; ');
}

const nurtureCfg = async () => (await getSetting('growth')).nurture ?? {};

/** Someone showed interest: schedule the first follow-up (minutes after a click). */
async function startNurture(p, kind) {
  const agent = await db('growth_agents').where({ id: p.agent_id }).first();
  if (!agent || !settingsOf(agent).nurture) return;
  const fresh = await db('growth_prospects').where({ id: p.id }).first();
  if (!INTERESTED.includes(fresh.status) || fresh.nurture_next_at || fresh.nurture_step > 0) return;
  const cfg = await nurtureCfg();
  // After a reply the AI answers first; the series waits a little longer.
  const delayMin =
    kind === 'replied' ? (cfg.replyPauseHours ?? 48) * 60 : (cfg.firstDelayMinutes ?? 10);
  await db('growth_prospects')
    .where({ id: p.id })
    .update({ nurture_next_at: new Date(Date.now() + delayMin * 60_000) });
}

async function latestReply(p) {
  if (!p.thread_id) return null;
  const m = await db('email_messages')
    .where({ thread_id: p.thread_id, direction: 'in' })
    .orderBy('id', 'desc')
    .first('text');
  return m?.text ? theirWords(m.text).slice(0, 800) : null;
}

/** Write the next follow-up for an interested prospect: queue it for approval or send it. */
async function advanceNurture(ws, agent, p) {
  const s = settingsOf(agent);
  const cfg = await nurtureCfg();
  const total = Math.min(s.nurtureSteps, cfg.maxSteps ?? 12);
  const n = p.nurture_step + 1;
  if (!s.nurture || (n > total && (!s.monthly || n - total > (cfg.monthlyMax ?? 6)))) {
    await db('growth_prospects').where({ id: p.id }).update({ nurture_next_at: null });
    return 'finished';
  }
  const pending = await db('growth_messages')
    .where({ prospect_id: p.id, status: 'pending_approval' })
    .first('id');
  if (pending) return 'waiting';
  const retry = await unsent(p, ['nurture', 'reply']);
  if (retry) {
    await sendMessage(ws, agent, p, retry);
    return 'sent';
  }
  const signals = json(p.signals) ?? {};
  const sentThemes = signals.sentThemes ?? [];
  const theme = nurtureTheme(p, n, total, sentThemes);
  const previousSubjects = (
    await db('growth_messages')
      .where({ prospect_id: p.id, status: 'sent' })
      .orderBy('id', 'desc')
      .limit(8)
      .select('subject')
  ).map((m) => m.subject);
  const mail = await writeNurtureEmail(ws, p, s, n, total, {
    pricing: await pricingFor(agent, ws),
    lastReply: p.last_reply_at ? await latestReply(p) : null,
    previousSubjects,
    sentThemes,
  });
  const [id] = await db('growth_messages').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    prospect_id: p.id,
    step: n,
    kind: 'nurture',
    subject: mail.subject.slice(0, 255),
    body: mail.body,
    ai_written: mail.aiWritten,
    status: s.approval ? 'pending_approval' : 'approved',
  });
  await db('growth_prospects')
    .where({ id: p.id })
    .update({
      signals: JSON.stringify({ ...signals, sentThemes: [...sentThemes, theme.key].slice(-20) }),
    });
  const msg = await db('growth_messages').where({ id }).first();
  if (s.approval) {
    await db('growth_prospects').where({ id: p.id }).update({ nurture_next_at: null });
    return 'pending';
  }
  await sendMessage(ws, agent, p, msg);
  return 'sent';
}

/** After a follow-up or an AI answer went out: move the series on and schedule the next one. */
async function afterFollowUp(agent, p, msg, thread) {
  const patch = { last_sent_at: new Date(), thread_id: thread.id };
  if (msg.kind === 'nurture') {
    const s = settingsOf(agent);
    const cfg = await nurtureCfg();
    const total = Math.min(s.nurtureSteps, cfg.maxSteps ?? 12);
    const days = cfg.days ?? [];
    const start = new Date(p.responded_at ?? Date.now()).getTime();
    let next;
    if (msg.step < total) {
      // On the schedule counted from the click, but never two follow-ups within 20 hours.
      next = Math.max(start + (days[msg.step] ?? msg.step * 4) * DAY, Date.now() + 20 * 3_600_000);
    } else next = Date.now() + 30 * DAY; // monthly check-ins after the series
    if (p.last_reply_at)
      next = Math.max(
        next,
        new Date(p.last_reply_at).getTime() + (cfg.replyPauseHours ?? 48) * 3_600_000,
      );
    Object.assign(patch, { nurture_step: msg.step, nurture_next_at: new Date(next) });
  }
  await db('growth_prospects').where({ id: p.id }).whereIn('status', INTERESTED).update(patch);
}

/** They bought: stop everything and tell the team. */
export async function markConverted(p, via) {
  const fresh = await db('growth_prospects').where({ id: p.id }).first();
  if (!fresh || fresh.status === 'converted') return;
  let contactId = fresh.contact_id;
  if (!contactId && fresh.email) {
    const contact = await contactForEmail(fresh.workspace_id, {
      address: fresh.email,
      name: fresh.name,
    });
    contactId = contact.id;
  }
  await db('growth_prospects')
    .where({ id: fresh.id })
    .update({
      status: 'converted',
      converted_at: new Date(),
      responded_at: fresh.responded_at ?? new Date(),
      next_send_at: null,
      nurture_next_at: null,
      contact_id: contactId,
    });
  await discardPending(fresh);
  const ws = await db('workspaces').where({ id: fresh.workspace_id }).first('public_id');
  await notifyWorkspace(fresh.workspace_id, ['owner', 'admin'], {
    type: 'growth_lead',
    title: `${fresh.name} became a customer`,
    body: `Your Growth Agent won this one (${via}). Follow-ups to them have stopped.`,
    link: `/app/w/${ws.public_id}/growth`,
  }).catch(() => {});
}

/**
 * Platform sign-ups (house workspace): a prospect who clicked (cookie) or whose email matches signs up.
 * The series switches to "finish setup / choose a plan" until a paid invoice makes them a customer.
 */
export async function recordGrowthSignup({ user, workspace, token }) {
  const house = await houseWorkspace();
  if (!house || !workspace) return null;
  let p = token ? await prospectByToken(token) : null;
  if (p && p.workspace_id !== house.id) p = null;
  p ??= await db('growth_prospects')
    .where({ workspace_id: house.id, email: String(user.email).toLowerCase() })
    .first();
  if (!p || STOPPED.includes(p.status) || p.status === 'signed_up') return null;
  if (!RESPONDED.includes(p.status)) await markResponded(p, 'clicked', { quiet: true });
  await db('growth_prospects')
    .where({ id: p.id })
    .update({
      status: 'signed_up',
      signed_up_at: new Date(),
      customer_workspace_id: workspace.id,
      next_send_at: null,
      nurture_next_at: settingsOf(await db('growth_agents').where({ id: p.agent_id }).first())
        .nurture
        ? new Date(Date.now() + DAY)
        : null,
    });
  await notifyWorkspace(house.id, ['owner', 'admin'], {
    type: 'growth_lead',
    title: `${p.name} signed up`,
    body: 'They created an account from your Growth Agent. It keeps following up until they choose a plan.',
    link: `/app/w/${house.public_id}/growth`,
  }).catch(() => {});
  return p.id;
}

on('billing.invoice_paid', async ({ workspaceId, invoiceId }) => {
  const inv = await db('invoices').where({ id: invoiceId }).first();
  if (!inv || Number(inv.total) <= 0) return;
  const rows = await db('growth_prospects')
    .where({ customer_workspace_id: workspaceId })
    .whereNot('status', 'converted');
  for (const p of rows) await markConverted(p, 'paid for a plan');
});

on('order.paid', async ({ workspaceId, contactId }) => {
  if (!contactId) return;
  const rows = await db('growth_prospects')
    .where({ workspace_id: workspaceId, contact_id: contactId })
    .whereNot('status', 'converted');
  for (const p of rows) await markConverted(p, 'paid an order');
});

/** Someone at the business pointed us to a colleague: write to them (once), saying who suggested it. */
async function addReferral(p, email) {
  const agent = await db('growth_agents').where({ id: p.agent_id }).first();
  if (!agent || !(await usableAddress(p, email))) return null;
  const id = await insertProspect(agent, {
    name: p.name,
    category: p.category,
    website: null, // the business is already on the list under its website
    email,
    city: p.city,
    country: p.country,
    source: 'referral',
    sourceUrl: p.website,
    signals: { referredBy: p.contact_name || p.name, referredFrom: p.public_id, named: false },
  });
  if (id)
    await enqueue(
      'growth.qualify',
      { prospectId: id },
      {
        queue: 'crawl',
        workspaceId: p.workspace_id,
        maxAttempts: 2,
        uniqueKey: `growth.qualify:${id}`,
      },
    );
  return id;
}

/** Answer a prospect's reply with AI (or leave it to the team when a person should answer). */
export async function replyToProspect(prospectId, emailId) {
  const p = await db('growth_prospects').where({ id: prospectId }).first();
  if (!p || !INTERESTED.includes(p.status) || !p.thread_id) return null;
  const agent = await db('growth_agents').where({ id: p.agent_id }).first();
  const s = settingsOf(agent);
  if (!s.aiReplies || agent.status !== 'running') return null;
  // Someone on the team already answered after this email: leave it to them.
  const later = await db('email_messages')
    .where({ thread_id: p.thread_id, direction: 'out' })
    .where('id', '>', emailId)
    .first('id');
  if (later) return null;
  const ws = await db('workspaces').where({ id: p.workspace_id }).first();
  const msgs = await db('email_messages')
    .where({ thread_id: p.thread_id })
    .whereIn('status', ['received', 'sent', 'delivered', 'queued'])
    .orderBy('id', 'desc')
    .limit(8);
  const transcript = msgs
    .reverse()
    .map(
      (m) =>
        `${m.direction === 'in' ? 'Them' : 'Us'}: ${(m.direction === 'in' ? theirWords(m.text ?? '') : stripQuoted(m.text ?? '').split('\n—\n')[0]).slice(0, 1200)}`,
    )
    .join('\n---\n');
  const r = await writeReply(ws, p, s, { transcript, pricing: await pricingFor(agent, ws) });
  if (!r || r.handoff) {
    await notifyWorkspace(ws.id, ['owner', 'admin'], {
      type: 'growth_lead',
      title: `${p.name} replied: answer them`,
      body: r?.handoff
        ? 'They asked for something a person should answer. Reply from Business Email.'
        : 'Reply from Business Email while they’re interested.',
      link: `/app/w/${ws.public_id}/growth`,
    }).catch(() => {});
    if (!r) return null;
  }
  const [id] = await db('growth_messages').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    prospect_id: p.id,
    step: 0,
    kind: 'reply',
    subject: reSubject(msgs[msgs.length - 1]?.subject ?? 'Your question'),
    body: r.body,
    ai_written: true,
    status: s.approval || r.handoff ? 'pending_approval' : 'approved',
  });
  const msg = await db('growth_messages').where({ id }).first();
  if (msg.status === 'pending_approval') return 'pending';
  await sendMessage(ws, agent, p, msg);
  return 'sent';
}

// ---------------------------------------------------------------- approvals

async function messageFor(ws, publicId) {
  const msg = await scoped(db, ws.id)
    .table('growth_messages')
    .where({ public_id: publicId })
    .first();
  if (!msg) throw notFound('Email');
  return msg;
}

export async function approveMessage(ws, publicId, edits = {}) {
  const msg = await messageFor(ws, publicId);
  if (msg.status !== 'pending_approval')
    throw new AppError('CONFLICT', 'This email was already handled', 409);
  const p = await db('growth_prospects').where({ id: msg.prospect_id }).first();
  const open = (msg.kind ?? 'outreach') === 'outreach' ? ACTIVE : INTERESTED;
  if (!open.includes(p.status)) {
    await db('growth_messages').where({ id: msg.id }).update({ status: 'discarded' });
    throw new AppError('CONFLICT', `${p.name} already ${p.status}: nothing to send`, 409);
  }
  const agent = await db('growth_agents').where({ id: p.agent_id }).first();
  const patch = { status: 'approved' };
  if (edits.subject) patch.subject = edits.subject;
  if (edits.body) patch.body = edits.body;
  await db('growth_messages').where({ id: msg.id }).update(patch);
  return sendMessage(ws, agent, p, { ...msg, ...patch });
}

export async function editMessage(ws, publicId, edits) {
  const msg = await messageFor(ws, publicId);
  if (msg.status !== 'pending_approval')
    throw new AppError('CONFLICT', 'This email was already handled', 409);
  await db('growth_messages').where({ id: msg.id }).update(edits);
  return db('growth_messages').where({ id: msg.id }).first();
}

/** Discarding an email also stops writing to that business. */
export async function discardMessage(ws, publicId) {
  const msg = await messageFor(ws, publicId);
  if (msg.status !== 'pending_approval')
    throw new AppError('CONFLICT', 'This email was already handled', 409);
  await db('growth_messages').where({ id: msg.id }).update({ status: 'discarded' });
  await db('growth_prospects')
    .where({ id: msg.prospect_id })
    .whereIn('status', ACTIVE)
    .update({ status: 'skipped', skip_reason: 'Email discarded by you', next_send_at: null });
}

// ---------------------------------------------------------------- responses

async function discardPending(p) {
  await db('growth_messages')
    .where({ prospect_id: p.id, status: 'pending_approval' })
    .update({ status: 'discarded' });
}

/** Reply or click: stop the cold sequence, create the lead, tell the team, start the follow-ups. */
export async function markResponded(p, kind, { quiet = false } = {}) {
  if (RESPONDED.includes(p.status) || ['unsubscribed', 'bounced'].includes(p.status)) {
    if (kind === 'replied' && p.status === 'clicked')
      await db('growth_prospects').where({ id: p.id }).update({ status: 'replied' });
    if (INTERESTED.includes(p.status)) await startNurture(p, kind);
    return;
  }
  const contact = await contactForEmail(p.workspace_id, { address: p.email, name: p.name });
  await db('contacts')
    .where({ id: contact.id, source: 'email' })
    .update({ source: 'growth_agent' })
    .catch(() => {});
  if (p.phone && !contact.phone_e164) {
    const phone = normalizePhone(p.phone, p.country || 'NG');
    if (phone)
      await db('contacts')
        .where({ id: contact.id })
        .update({ phone_e164: phone })
        .catch(() => {});
  }
  await db('growth_prospects').where({ id: p.id }).update({
    status: kind,
    responded_at: new Date(),
    next_send_at: null,
    contact_id: contact.id,
  });
  if (p.thread_id)
    await db('email_threads').where({ id: p.thread_id }).update({ contact_id: contact.id });
  await discardPending(p);
  await startNurture(p, kind);
  if (quiet) return;
  const ws = await db('workspaces').where({ id: p.workspace_id }).first('public_id');
  const agent = await db('growth_agents').where({ id: p.agent_id }).first();
  await notifyWorkspace(p.workspace_id, ['owner', 'admin'], {
    type: 'growth_lead',
    title:
      kind === 'replied'
        ? `${p.name} replied to your Growth Agent`
        : `${p.name} clicked your Growth Agent link`,
    body: settingsOf(agent).nurture
      ? 'They’re now a lead in your CRM. The agent keeps following up until they buy.'
      : 'They’re now a lead in your CRM. Follow up while they’re interested.',
    link: `/app/w/${ws.public_id}/growth`,
  });
}

export async function prospectByToken(token) {
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(String(token))) return null;
  return db('growth_prospects').where({ token }).first();
}

// Mail security gateways and link previewers open every link in a new email (D-183).
const SCANNER_UA =
  /bot\b|crawler|spider|preview|scanner|curl|wget|python|java\/|go-http|okhttp|axios|node-fetch|undici|headless|phantom|safelinks|barracuda|mimecast|proofpoint|symantec|forcepoint|trendmicro|sophos|fireeye|ironport|microsoft office|outlook-ios|google-?read-?aloud|feedfetcher|facebookexternalhit|slackbot|whatsapp|telegrambot|skypeuripreview|linkedinbot/i;
// A link opened within this many seconds of the email being sent was opened by a machine.
const SCANNER_SECONDS = 30;

/** True when a click came from a scanner or link preview rather than the person. */
export function scannerClick(userAgent, sentAt, now = Date.now()) {
  if (userAgent && SCANNER_UA.test(userAgent)) return true;
  return Boolean(sentAt && now - new Date(sentAt).getTime() < SCANNER_SECONDS * 1000);
}

/** Tracked link: record the click (for that step), stop the sequence, return where to go. */
export async function recordClick(p, step, { userAgent = null } = {}) {
  const agent = await db('growth_agents').where({ id: p.agent_id }).first();
  const [kind, n] = String(step).startsWith('n')
    ? ['nurture', Number(String(step).slice(1))]
    : step === 'r'
      ? ['reply', 0]
      : ['outreach', Number(step) || 1];
  const msg = await db('growth_messages')
    .where({ prospect_id: p.id, kind, step: n, status: 'sent' })
    .orderBy('id', 'desc')
    .first('id', 'sent_at', 'clicked_at');
  // A scanner's visit still lands on the page, but isn't the person showing interest.
  if (scannerClick(userAgent, msg?.sent_at)) {
    const sig = json(p.signals) ?? {};
    await db('growth_prospects')
      .where({ id: p.id })
      .update({
        signals: JSON.stringify({ ...sig, scannerClicks: (sig.scannerClicks ?? 0) + 1 }),
      });
  } else {
    if (msg && !msg.clicked_at)
      await db('growth_messages').where({ id: msg.id }).update({ clicked_at: new Date() });
    if (['contacting', 'qualified'].includes(p.status)) await markResponded(p, 'clicked');
  }
  // Artists (D-172): the email's button opens the song preview page.
  const track = await featuredTrackUrl(p.workspace_id, p.token).catch(() => null);
  return track || settingsOf(agent).link || env.APP_URL;
}

export async function unsubscribeProspect(p) {
  if (p.status !== 'unsubscribed')
    await db('growth_prospects').where({ id: p.id }).update({
      status: 'unsubscribed',
      next_send_at: null,
      nurture_next_at: null,
      responded_at: new Date(),
    });
  await discardPending(p);
  await suppress(p.workspace_id, p.email, 'manual', 'unsubscribed (growth agent)');
}

on('email.received', async ({ workspaceId, threadId, emailId, automated, kind, alternates }) => {
  const p = await db('growth_prospects')
    .where({ workspace_id: workspaceId, thread_id: threadId })
    .first();
  if (!p || STOPPED.includes(p.status)) return;
  // "Thanks for your email, please write to reservations@…": write there instead (D-132).
  if (kind === 'auto_reply' && alternates?.length) {
    await tryAlternate(p, alternates, 'auto_reply');
    return;
  }
  // Out-of-office and other automatic replies are not a response.
  if (automated) return;
  const em = emailId
    ? await db('email_messages').where({ id: emailId }).first('text', 'from_addr')
    : null;
  // Only their own words: never our footer ("Not interested? Unsubscribe…") quoted back to us.
  const said = theirWords(em?.text ?? '');
  const ws = await db('workspaces').where({ id: workspaceId }).first();
  const meaning = await classifyReply(ws, said, em?.from_addr ?? p.email);
  if (meaning.intent === 'unsubscribe') return unsubscribeProspect(p);
  await db('growth_prospects').where({ id: p.id }).update({ last_reply_at: new Date() });
  await markResponded({ ...p }, 'replied');
  const sig = json(p.signals) ?? {};
  const remember = (extra) =>
    db('growth_prospects')
      .where({ id: p.id })
      .update({
        signals: JSON.stringify({
          ...sig,
          replyIntent: { intent: meaning.intent, at: new Date().toISOString(), by: meaning.by },
          ...extra,
        }),
      });
  if (meaning.intent === 'not_interested') {
    // Respect a "no": no more follow-ups, and the deal counts as lost (they stay a lead you can
    // still write to yourself).
    await discardPending(p);
    await remember({});
    await db('growth_prospects').where({ id: p.id }).update({
      nurture_next_at: null,
      deal_stage: 'lost',
      skip_reason: 'Said they are not interested',
    });
    return;
  }
  if (meaning.intent === 'later') {
    // "Not now": no answer from the agent, and the follow-ups wait until the time they gave.
    const at = new Date(Date.now() + meaning.days * DAY);
    await discardPending(p);
    await remember({ snoozedUntil: at.toISOString() });
    await db('growth_prospects')
      .where({ id: p.id })
      .update({
        nurture_next_at: settingsOf(await db('growth_agents').where({ id: p.agent_id }).first())
          .nurture
          ? at
          : null,
        skip_reason: `Asked to hear back later (around ${at.toISOString().slice(0, 10)})`,
      });
    return;
  }
  if (meaning.intent === 'referral') {
    // "Please write to jane@…": a new prospect for that person; this one stops.
    await discardPending(p);
    await remember({ referredTo: meaning.email });
    await db('growth_prospects')
      .where({ id: p.id })
      .update({ nurture_next_at: null, skip_reason: `Pointed you to ${meaning.email}` });
    await addReferral(p, meaning.email);
    return;
  }
  // A reply pushes the next follow-up back so the conversation comes first.
  const cfg = await nurtureCfg();
  await db('growth_prospects')
    .where({ id: p.id })
    .whereNotNull('nurture_next_at')
    .where('nurture_next_at', '<', new Date(Date.now() + (cfg.replyPauseHours ?? 48) * 3_600_000))
    .update({ nurture_next_at: new Date(Date.now() + (cfg.replyPauseHours ?? 48) * 3_600_000) });
  if (emailId)
    await enqueue(
      'growth.reply',
      { prospectId: p.id, emailId },
      { workspaceId, maxAttempts: 2, uniqueKey: `growth.reply:${emailId}` },
    );
});

// ---------------------------------------------------------------- listing

export function serializeProspect(p) {
  return {
    id: p.public_id,
    name: p.name,
    category: p.category,
    categoryLabel: categoryBy(p.category)?.label ?? p.category,
    party: p.party ?? 'business',
    website: p.website,
    email: p.email,
    phone: p.phone,
    city: p.city,
    country: p.country,
    socials: json(p.socials) ?? {},
    signals: json(p.signals) ?? {},
    source: p.source,
    fitScore: p.fit_score,
    fitReason: p.fit_reason,
    // D-165
    temperature: p.temperature ?? null,
    scoreBreakdown: json(p.score_breakdown) ?? null,
    need: p.need ?? null,
    evidence: json(p.evidence) ?? [],
    evidenceLevel: p.evidence_level ?? null,
    decisionMaker: p.contact_name
      ? {
          name: p.contact_name,
          title: p.contact_title,
          email: p.contact_email,
          source: p.contact_source,
        }
      : null,
    emailStatus: p.email_status ?? null,
    phoneE164: p.phone ? checkPhone(p.phone, p.country) : null,
    checkedAt: p.checked_at ?? null,
    sourceUrl: p.source_url ?? null,
    dealStage: p.deal_stage ?? null,
    stage: pipelineStage(p),
    status: p.status,
    skipReason: p.skip_reason,
    step: p.step,
    nextSendAt: p.next_send_at,
    lastSentAt: p.last_sent_at,
    respondedAt: p.responded_at,
    nurtureStep: p.nurture_step ?? 0,
    nurtureNextAt: p.nurture_next_at ?? null,
    signedUpAt: p.signed_up_at ?? null,
    convertedAt: p.converted_at ?? null,
    threadId: p.thread_public_id ?? null,
    contactId: p.contact_public_id ?? null,
    createdAt: p.created_at,
  };
}

/**
 * Where a prospect is in the pipeline (D-165), from the fields we already keep:
 * discovered → qualified → outreach_ready → contacted → responded → follow_up → meeting → negotiating
 * → converted | lost (or skipped / stopped).
 */
export function pipelineStage(p) {
  if (p.status === 'converted') return 'converted';
  if (p.deal_stage === 'lost') return 'lost';
  if (p.deal_stage === 'negotiating') return 'negotiating';
  if (p.deal_stage === 'meeting') return 'meeting';
  if (['unsubscribed', 'bounced'].includes(p.status)) return 'stopped';
  if (p.status === 'skipped') return 'skipped';
  if (RESPONDED.includes(p.status)) return p.nurture_step > 0 ? 'follow_up' : 'responded';
  if (p.status === 'contacting' || p.status === 'finished') return 'contacted';
  if (p.status === 'qualified') return p.step > 0 ? 'contacted' : 'outreach_ready';
  return 'discovered';
}

export async function listProspects(ws, { status, q, page = 1, temperature = null, party = null }) {
  const query = db('growth_prospects as p')
    .leftJoin('email_threads as t', 't.id', 'p.thread_id')
    .leftJoin('contacts as c', 'c.id', 'p.contact_id')
    .where('p.workspace_id', ws.id);
  if (status === 'responded') query.whereIn('p.status', RESPONDED);
  else if (status) query.where('p.status', status);
  if (temperature) query.where('p.temperature', temperature);
  // Counts per kind for the Individuals / Businesses filter (before that filter applies).
  const kinds = await query
    .clone()
    .clearSelect()
    .select('p.party')
    .count({ n: '*' })
    .groupBy('p.party');
  if (party) query.where('p.party', party);
  if (q)
    query.where((w) =>
      w
        .where('p.name', 'like', `%${q}%`)
        .orWhere('p.email', 'like', `%${q}%`)
        .orWhere('p.contact_name', 'like', `%${q}%`),
    );
  const [{ n }] = await query.clone().count({ n: '*' });
  const rows = await query
    .select('p.*', 't.public_id as thread_public_id', 'c.public_id as contact_public_id')
    .orderBy('p.id', 'desc')
    .limit(50)
    .offset((page - 1) * 50);
  const parties = { individual: 0, business: 0 };
  for (const k of kinds) parties[k.party] = Number(k.n);
  // D-191: people asking in public posts without an email to write to wait on the Buyer posts tab.
  const [{ posts }] = await db('growth_posts')
    .where({ workspace_id: ws.id, status: 'new' })
    .whereNull('prospect_id')
    .count({ posts: '*' });
  return {
    prospects: rows.map(serializeProspect),
    total: Number(n),
    page,
    parties,
    postsWaiting: Number(posts),
    searchReady: await searchReady(),
  };
}

export async function prospectFor(ws, publicId) {
  const p = await scoped(db, ws.id)
    .table('growth_prospects')
    .where({ public_id: publicId })
    .first();
  if (!p) throw notFound('Prospect');
  return p;
}

/** A person's decision: stop writing to them, or mark them as a customer won. */
export async function updateProspect(ws, publicId, { action }) {
  const p = await prospectFor(ws, publicId);
  if (action === 'exclude') {
    await discardPending(p);
    await db('growth_prospects')
      .where({ id: p.id })
      .update({ status: 'skipped', skip_reason: 'Excluded by you', next_send_at: null });
  } else if (action === 'converted') {
    await markConverted(p, 'marked by you');
  } else if (action === 'stop') {
    await discardPending(p);
    await db('growth_prospects').where({ id: p.id }).update({
      next_send_at: null,
      nurture_next_at: null,
      skip_reason: 'Follow-ups stopped by you',
    });
  } else if (['meeting', 'negotiating', 'lost'].includes(action)) {
    // D-165: the deal after a response. Lost stops every follow-up.
    if (action === 'lost') await discardPending(p);
    await db('growth_prospects')
      .where({ id: p.id })
      .update({
        deal_stage: action,
        ...(action === 'lost' ? { next_send_at: null, nurture_next_at: null } : {}),
      });
  } else if (action === 'reopen') {
    await db('growth_prospects').where({ id: p.id }).update({ deal_stage: null });
  } else if (action === 'resume' && INTERESTED.includes(p.status)) {
    await db('growth_prospects')
      .where({ id: p.id })
      .update({ nurture_next_at: new Date(), skip_reason: null });
  }
  return db('growth_prospects').where({ id: p.id }).first();
}

export async function listMessages(ws, { status = 'pending_approval' }) {
  const rows = await db('growth_messages as m')
    .join('growth_prospects as p', 'p.id', 'm.prospect_id')
    .where('m.workspace_id', ws.id)
    .where('m.status', status)
    .orderBy('m.id', status === 'pending_approval' ? 'asc' : 'desc')
    .limit(100)
    .select(
      'm.*',
      'p.public_id as prospect_public_id',
      'p.name',
      'p.email',
      'p.website',
      'p.token',
    );
  const agent = await getAgent(ws);
  const house = await isHouse(ws);
  return rows.map((m) => ({
    id: m.public_id,
    step: m.step,
    subject: m.subject,
    body: m.body,
    // What the recipient will actually see (footer and tracked link included).
    kind: m.kind ?? 'outreach',
    preview: render(m, {
      ...links(m, m.step, m.kind),
      settings: settingsOf(agent),
      business: ws.name,
    }),
    // Shown as a button in the email (D-167); the preview draws it in place of this address.
    button: {
      label: buttonLabel(settingsOf(agent), house),
      url: links(m, m.step, m.kind).clickUrl,
    },
    aiWritten: Boolean(m.ai_written),
    status: m.status,
    error: m.error,
    sentAt: m.sent_at,
    clickedAt: m.clicked_at,
    prospect: { id: m.prospect_public_id, name: m.name, email: m.email, website: m.website },
  }));
}

export async function stats(agentOrWs) {
  const where =
    'admin_paused' in agentOrWs ? { agent_id: agentOrWs.id } : { workspace_id: agentOrWs.id };
  const byStatus = Object.fromEntries(
    (
      await db('growth_prospects').where(where).select('status').count({ n: '*' }).groupBy('status')
    ).map((r) => [r.status, Number(r.n)]),
  );
  const ids = db('growth_prospects').where(where).select('id');
  const [{ sent }] = await db('growth_messages')
    .whereIn('prospect_id', ids)
    .where({ status: 'sent' })
    .count({ sent: '*' });
  const [{ week }] = await db('growth_messages')
    .whereIn('prospect_id', ids)
    .where({ status: 'sent' })
    .where('sent_at', '>=', new Date(Date.now() - 7 * DAY))
    .count({ week: '*' });
  const [{ pending }] = await db('growth_messages')
    .whereIn('prospect_id', ids)
    .where({ status: 'pending_approval' })
    .count({ pending: '*' });
  const contacted = ['contacting', ...RESPONDED, 'unsubscribed', 'bounced', 'finished'].reduce(
    (a, k) => a + (byStatus[k] ?? 0),
    0,
  );
  const responded = RESPONDED.reduce((a, k) => a + (byStatus[k] ?? 0), 0);
  // Replies that said no (D-183): a response, but not a positive one.
  const [{ declined }] = await db('growth_prospects')
    .where(where)
    .whereIn('status', ['replied'])
    .where('skip_reason', 'Said they are not interested')
    .count({ declined: '*' });
  // D-165: lead quality and outcomes.
  const count = (rows, key) =>
    Object.fromEntries(rows.filter((r) => r[key]).map((r) => [r[key], Number(r.n)]));
  const temps = count(
    await db('growth_prospects')
      .where(where)
      .select('temperature')
      .count({ n: '*' })
      .groupBy('temperature'),
    'temperature',
  );
  const emailChecks = count(
    await db('growth_prospects')
      .where(where)
      .select('email_status')
      .count({ n: '*' })
      .groupBy('email_status'),
    'email_status',
  );
  const deals = count(
    await db('growth_prospects')
      .where(where)
      .select('deal_stage')
      .count({ n: '*' })
      .groupBy('deal_stage'),
    'deal_stage',
  );
  const [{ withPerson }] = await db('growth_prospects')
    .where(where)
    .whereNotNull('contact_name')
    .count({ withPerson: '*' });
  const [{ replies }] = await db('growth_prospects')
    .where(where)
    .whereIn('status', ['replied', 'signed_up', 'converted'])
    .count({ replies: '*' });
  const bounced = byStatus.bounced ?? 0;
  const customers = byStatus.converted ?? 0;
  const qualifiedEver = Object.entries(byStatus)
    .filter(([k]) => !['found', 'skipped'].includes(k))
    .reduce((a, [, n]) => a + n, 0);
  return {
    leads: {
      qualified: qualifiedEver,
      hot: temps.hot ?? 0,
      warm: temps.warm ?? 0,
      cold: temps.cold ?? 0,
      unqualified: temps.unqualified ?? 0,
      verifiedEmails: emailChecks.verified ?? 0,
      unverifiedEmails: emailChecks.unverified ?? 0,
      invalidEmails: emailChecks.invalid ?? 0,
      decisionMakers: Number(withPerson),
    },
    outcomes: {
      replies: Number(replies),
      positive: responded - Number(declined),
      declined: Number(declined),
      meetings: (deals.meeting ?? 0) + (deals.negotiating ?? 0),
      negotiating: deals.negotiating ?? 0,
      lost: deals.lost ?? 0,
      bounceRate: contacted ? Math.round((bounced / contacted) * 1000) / 10 : 0,
      deliveryRate: contacted ? Math.round(((contacted - bounced) / contacted) * 1000) / 10 : 0,
      conversionRate: contacted ? Math.round((customers / contacted) * 1000) / 10 : 0,
    },
    byStatus,
    found: Object.values(byStatus).reduce((a, b) => a + b, 0),
    contacted,
    responded,
    responseRate: contacted ? Math.round((responded / contacted) * 1000) / 10 : 0,
    emailsSent: Number(sent),
    emailsThisWeek: Number(week),
    pendingApproval: Number(pending),
    customers: byStatus.converted ?? 0,
    signedUp: byStatus.signed_up ?? 0,
    followingUp: Number(
      (
        await db('growth_prospects')
          .where(where)
          .whereIn('status', INTERESTED)
          .whereNotNull('nurture_next_at')
          .count({ n: '*' })
      )[0].n,
    ),
  };
}

registerJob('growth.tick', () => tick());
registerJob('growth.discover', ({ agentId }) => discover(agentId));
registerJob('growth.qualify', ({ prospectId }) => qualify(prospectId));
registerJob('growth.reply', ({ prospectId, emailId }) => replyToProspect(prospectId, emailId));
