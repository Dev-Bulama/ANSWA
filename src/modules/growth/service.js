/**
 * Growth Agent (D-100): finds businesses that fit, writes to them, follows up a few times and stops the
 * moment someone replies, clicks, unsubscribes or bounces. Replies and clicks become CRM leads.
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
import { notifyWorkspace } from '../notifications/service.js';
import { effectiveLimits } from '../billing/limits.js';
import { limitError } from '../../lib/planLimits.js';
import { findBusinesses, osmProblem } from '../../adapters/prospects/index.js';
import { createOutgoing, queueSend, reSubject } from '../email/send.js';
import { contactForEmail } from '../email/threads.js';
import { suppress, suppressed } from '../email/deliverability.js';
import { zonedParts } from '../bookings/time.js';
import { enrichSite, hostOf, notBusinessEmail } from './enrich.js';
import { CATEGORY_KEYS, categoryBy } from './catalog.js';
import { writeEmail, render } from './compose.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const DAY = 86_400_000;
const ACTIVE = ['qualified', 'contacting'];
const RESPONDED = ['replied', 'clicked', 'converted'];

export const settingsSchema = z.object({
  offer: z.string().trim().max(600).optional(),
  link: z.string().trim().url().max(500).or(z.literal('')).optional(),
  idealCustomer: z.string().trim().max(400).optional(),
  categories: z.array(z.enum(CATEGORY_KEYS)).max(12).optional(),
  places: z.array(z.string().trim().min(2).max(120)).max(10).optional(),
  senderName: z.string().trim().max(80).optional(),
  signature: z.string().trim().max(300).optional(),
  reason: z.string().trim().max(200).optional(),
  approval: z.boolean().optional(),
  dailyCap: z.coerce.number().int().min(1).max(200).optional(),
  steps: z.coerce.number().int().min(1).max(4).optional(),
  addressId: z.string().max(26).nullable().optional(),
});

const DEFAULTS = {
  offer: '',
  link: '',
  idealCustomer: '',
  categories: [],
  places: [],
  senderName: '',
  signature: '',
  reason: '',
  approval: true, // new agents start in approve-before-send mode
  dailyCap: 20,
  steps: 4,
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
  if (!s.categories.length) missing.push('Pick the kinds of businesses to find');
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
    sender: sender ? `${sender.address.local_part}@${sender.domain.domain}` : null,
    missing: await readiness(agent),
    lastDiscoveryAt: agent.last_discovery_at,
    nextDiscoveryAt: agent.next_discovery_at,
    lastError: agent.last_error,
  };
}

export async function updateSettings(ws, input) {
  const agent = await getAgent(ws);
  const { addressId, ...rest } = input;
  const patch = { settings: JSON.stringify({ ...settingsOf(agent), ...rest }) };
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

// ---------------------------------------------------------------- discovery

const monthStart = () => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
};

async function prospectRoom(ws) {
  const { name, limits } = await effectiveLimits(ws);
  const max = limits.growth_prospects ?? 0;
  const [{ n }] = await db('growth_prospects')
    .where({ workspace_id: ws.id })
    .where('created_at', '>=', monthStart())
    .count({ n: '*' });
  return { room: Math.max(0, max - Number(n)), max, current: Number(n), name };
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
  const { room } = await prospectRoom(ws);
  if (room <= 0) {
    await db('growth_agents').where({ id: agent.id }).update({
      last_discovery_at: new Date(),
      next_discovery_at: next,
      last_error: 'This month’s prospect limit is used up. Upgrade or wait for next month.',
    });
    return { found: 0 };
  }
  const categories = s.categories.map(categoryBy).filter(Boolean);
  const limit = Math.min(room, cfg.discoveryBatch);
  // Every place each run (fairly: the starting place rotates), within a time budget.
  const start = (s.placeIndex ?? 0) % s.places.length;
  const order = s.places.map((_, i) => s.places[(start + i) % s.places.length]);
  const budget = Date.now() + 4 * 60_000;
  let found = 0;
  const problems = [];
  const searched = [];
  for (const place of order) {
    if (found >= limit || Date.now() > budget) break;
    // Share the batch between the places still to search.
    const left = order.length - searched.length - problems.length;
    const share = Math.max(5, Math.ceil((limit - found) / Math.max(1, left)));
    try {
      const { listings, country, notFound } = await findBusinesses({
        categories,
        place,
        limit: share * 2,
      });
      if (notFound) {
        problems.push(
          `We couldn’t find “${place}” on the map. Check the spelling, or add the country.`,
        );
        continue;
      }
      searched.push(place);
      let here = 0;
      for (const l of listings) {
        if (found >= limit || here >= share) break;
        const id = await insertProspect(agent, { ...l, country: l.country ?? country });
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
      problems.push(`Couldn’t search ${place} right now (${osmProblem(err)}).`);
    }
  }
  const failedAll = problems.length && !searched.length;
  const soon = new Date(Date.now() + (cfg.retryAfterErrorMinutes ?? 60) * 60_000);
  await db('growth_agents')
    .where({ id: agent.id })
    .update({
      settings: JSON.stringify({ ...s, placeIndex: ((s.placeIndex ?? 0) + 1) % 1000 }),
      last_discovery_at: new Date(),
      // Something failed: try again within the hour instead of tomorrow.
      next_discovery_at: problems.length ? soon : next,
      last_error: problems.length
        ? `${problems.slice(0, 3).join(' ')}${failedAll ? ' We’ll try again within the hour.' : ' The other places were searched; we’ll retry these within the hour.'}`
        : null,
    });
  return { found, searched, problems };
}

const EMAIL_RE = /^[^\s@<>(),;:"]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
const URL_RE = /^(https?:\/\/)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i;

/**
 * Parse pasted contacts: one per line, "email", "email, name", "name <email>", or with a website.
 * @returns {{ entries: {email:string,name:string|null,website:string|null}[], invalid: string[] }}
 */
export function parseContacts(text) {
  const entries = [];
  const invalid = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const angle = line.match(/^(.*)<([^>]+)>(.*)$/);
    const parts = (angle ? [angle[2], angle[1], angle[3]] : line.split(/[,;\t]/))
      .map((x) => x.trim().replace(/^["']|["']$/g, ''))
      .filter(Boolean);
    const email = parts.find((x) => EMAIL_RE.test(x));
    if (!email) {
      invalid.push(line.slice(0, 120));
      continue;
    }
    const rest = parts.filter((x) => x !== email);
    const website = rest.find((x) => URL_RE.test(x) && !x.includes(' ')) ?? null;
    const name = rest.find((x) => x !== website) ?? null;
    entries.push({
      email: email.toLowerCase(),
      name: name ? name.slice(0, 200) : null,
      website: website ? (/^https?:/i.test(website) ? website : `https://${website}`) : null,
    });
  }
  return { entries, invalid };
}

/** The user's own contacts (people they know or met): added straight to the agent's list. */
export async function addManualProspects(ws, { text, category = null }) {
  const agent = await getAgent(ws);
  const { entries, invalid } = parseContacts(text);
  if (!entries.length)
    throw new AppError('VALIDATION_FAILED', 'Add at least one email address', 422, {
      details: { fields: { text: 'Add at least one email address, one per line' } },
    });
  if (entries.length > 200)
    throw new AppError('VALIDATION_FAILED', 'Up to 200 contacts at a time', 422, {
      details: { fields: { text: 'Up to 200 contacts at a time' } },
    });
  const { room } = await prospectRoom(ws);
  if (room <= 0) await assertProspectRoom(ws);
  let added = 0;
  let duplicates = 0;
  let overLimit = 0;
  for (const e of entries) {
    if (added >= room) {
      overLimit += 1;
      continue;
    }
    const [local, host] = e.email.split('@');
    const id = await insertProspect(agent, {
      name: e.name || (FREE_MAIL.test(e.email) ? local : host.split('.')[0]),
      category,
      website: e.website,
      email: e.email,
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
  return { added, duplicates, invalid, overLimit };
}

async function insertProspect(agent, l) {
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
      source_ref: l.sourceRef ? String(l.sourceRef).slice(0, 120) : null,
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

export function scoreProspect(p, agent) {
  const s = json(p.signals) ?? {};
  const settings = settingsOf(agent);
  let score = 40;
  const why = [];
  if (s.hasChat === false) {
    score += 25;
    why.push('no live chat on their website');
  }
  if (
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

async function skip(p, reason) {
  await db('growth_prospects')
    .where({ id: p.id })
    .update({ status: 'skipped', skip_reason: reason.slice(0, 200), next_send_at: null });
  return { status: 'skipped', reason };
}

export async function qualify(prospectId) {
  let p = await db('growth_prospects').where({ id: prospectId }).first();
  if (!p || p.status !== 'found') return null;
  const agent = await db('growth_agents').where({ id: p.agent_id }).first();
  const cfg = await getSetting('growth');
  const signals = json(p.signals) ?? {};
  if (!signals.enriched && p.website) {
    const site = await enrichSite(p.website, { userAgent: cfg.userAgent });
    const email = p.email ?? site.emails?.[0] ?? null;
    const patch = {
      signals: JSON.stringify({
        ...signals,
        ...(site.signals ?? {}),
        reachable: site.reachable,
        enriched: true,
      }),
      socials: JSON.stringify({ ...(json(p.socials) ?? {}), ...(site.socials ?? {}) }),
      email: email ? email.toLowerCase().slice(0, 254) : null,
    };
    try {
      await db('growth_prospects').where({ id: p.id }).update(patch);
    } catch (err) {
      if (err.code !== 'ER_DUP_ENTRY') throw err;
      return skip(p, 'Already on your list');
    }
    p = await db('growth_prospects').where({ id: p.id }).first();
  }
  if (!p.email) return skip(p, 'No public email address');
  const local = p.email.split('@')[0];
  if (cfg.skipLocalParts.includes(local)) return skip(p, 'Only a no-reply or legal address');
  if (p.country && cfg.blockedCountries.includes(p.country))
    return skip(p, `Cold email needs prior consent in ${p.country}`);
  if ((await suppressed(p.workspace_id, [p.email])).size)
    return skip(p, 'Unsubscribed or bounced before');
  if (p.source === 'manual') {
    // Added by the user (someone they know): no fit score or CRM check, the safety rules above still apply.
    await db('growth_prospects').where({ id: p.id }).update({
      status: 'qualified',
      fit_score: 100,
      fit_reason: 'Added by you',
      next_send_at: new Date(),
    });
    return { status: 'qualified', score: 100 };
  }
  const known = await db('contacts')
    .where({ workspace_id: p.workspace_id, email: p.email })
    .whereNull('deleted_at')
    .first('id');
  if (known) return skip(p, 'Already in your CRM');
  const { score, reason } = scoreProspect(p, agent);
  if (score < cfg.minFitScore)
    return db('growth_prospects')
      .where({ id: p.id })
      .update({ status: 'skipped', fit_score: score, fit_reason: reason, skip_reason: 'Low fit' });
  await db('growth_prospects')
    .where({ id: p.id })
    .update({
      status: 'qualified',
      fit_score: score,
      fit_reason: reason.slice(0, 500),
      next_send_at: new Date(),
    });
  return { status: 'qualified', score };
}

// ---------------------------------------------------------------- sending

const links = (p, step) => ({
  clickUrl: `${env.APP_URL}/g/${p.token}/${step}`,
  unsubscribeUrl: `${env.APP_URL}/g/${p.token}/unsubscribe`,
});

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
  const text = render(msg, {
    ...links(p, msg.step),
    settings: settingsOf(agent),
    business: ws.name,
  });
  const em = await createOutgoing(ws, domain, address, {
    to: [{ address: p.email, name: p.name }],
    subject: msg.subject,
    text,
    thread,
    status: 'draft',
    aiGenerated: Boolean(msg.ai_written),
  });
  try {
    await queueSend(ws, domain, em);
  } catch (err) {
    await db('email_messages').where({ id: em.id }).update({ status: 'failed' });
    await db('growth_messages')
      .where({ id: msg.id })
      .update({ status: 'failed', error: String(err.message).slice(0, 300) });
    throw err;
  }
  const s = settingsOf(agent);
  const gcfg = await getSetting('growth');
  const steps = Math.min(s.steps, gcfg.maxSteps);
  const gap =
    msg.step < steps ? (gcfg.stepDays[msg.step] ?? 7) - (gcfg.stepDays[msg.step - 1] ?? 0) : 7;
  await db('growth_messages')
    .where({ id: msg.id })
    .update({ status: 'sent', email_message_id: em.id, sent_at: new Date(), error: null });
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
  const step = p.step + 1;
  // Never start writing to another company's reporting/legal/hiring address picked up from a site.
  if (step === 1 && p.email && notBusinessEmail(p.email, p.domain)) {
    await skip(p, 'Email belongs to another company (not this business)');
    return 'finished';
  }
  const previous = await lastSent(p);
  const mail = await writeEmail(ws, p, { ...s, steps }, step, previous);
  const subject = step > 1 && previous ? reSubject(previous.subject) : mail.subject;
  const [id] = await db('growth_messages').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    prospect_id: p.id,
    step,
    subject: subject.slice(0, 255),
    body: mail.body,
    ai_written: mail.aiWritten,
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

async function sentToday(agent) {
  const [{ n }] = await db('growth_messages as m')
    .join('growth_prospects as p', 'p.id', 'm.prospect_id')
    .where('p.agent_id', agent.id)
    .where('m.status', 'sent')
    .where('m.sent_at', '>=', new Date(Date.now() - DAY))
    .count({ n: '*' });
  return Number(n);
}

/** Bounced/complained emails stop their prospect (and suppress the address). */
async function checkBounces(agent) {
  const rows = await db('growth_prospects as p')
    .join('growth_messages as m', 'm.prospect_id', 'p.id')
    .join('email_messages as e', 'e.id', 'm.email_message_id')
    .where('p.agent_id', agent.id)
    .where('p.status', 'contacting')
    .whereIn('e.status', ['bounced', 'complained'])
    .distinct('p.id', 'p.workspace_id', 'p.email');
  for (const r of rows) {
    await db('growth_prospects')
      .where({ id: r.id })
      .update({ status: 'bounced', next_send_at: null });
    await suppress(r.workspace_id, r.email, 'bounce', 'growth agent');
  }
  return rows.length;
}

const inHours = (tz, at = new Date()) => {
  const p = zonedParts(at, tz || 'Africa/Lagos');
  return !['sat', 'sun'].includes(p.weekday) && p.hh >= 8 && p.hh < 18;
};

/** When the agent sends: weekdays 08:00–18:00 in the workspace's time zone. */
export function sendingWindow(tz, now = new Date()) {
  if (inHours(tz, now)) return { open: true, nextAt: null, timezone: tz || 'Africa/Lagos' };
  // The next full hour that is inside the window (at most a weekend away).
  const t = new Date(now);
  t.setUTCMinutes(0, 0, 0);
  for (let i = 0; i < 24 * 4; i += 1) {
    t.setUTCHours(t.getUTCHours() + 1);
    if (inHours(tz, t)) return { open: false, nextAt: t, timezone: tz || 'Africa/Lagos' };
  }
  return { open: false, nextAt: null, timezone: tz || 'Africa/Lagos' };
}

export async function runAgent(agent, { ignoreHours = false } = {}) {
  const ws = await db('workspaces').where({ id: agent.workspace_id }).first();
  if (!ws) return { sent: 0 };
  await checkBounces(agent);
  if (agent.next_discovery_at && new Date(agent.next_discovery_at) <= new Date())
    await enqueue(
      'growth.discover',
      { agentId: agent.id },
      { workspaceId: ws.id, uniqueKey: `growth.discover:${agent.id}:${hourKey()}` },
    );
  if (!ignoreHours && !inHours(ws.timezone)) return { sent: 0, outsideHours: true };
  const s = settingsOf(agent);
  const cfg = await getSetting('growth');
  const room = Math.min(s.dailyCap, cfg.dailyCap) - (await sentToday(agent));
  if (room <= 0) return { sent: 0, capped: true };
  const due = await db('growth_prospects')
    .where({ agent_id: agent.id })
    .whereIn('status', ACTIVE)
    .whereNotNull('next_send_at')
    .where('next_send_at', '<=', new Date())
    .orderBy('next_send_at')
    .limit(Math.min(room, 10));
  const out = { sent: 0, pending: 0, finished: 0 };
  for (const p of due) {
    try {
      const r = await advance(ws, agent, p);
      if (r === 'sent') out.sent += 1;
      else if (r === 'pending') out.pending += 1;
      else if (r === 'finished') out.finished += 1;
    } catch (err) {
      // Business Email refused (daily cap, paused domain, spam check): stop for now and say why.
      await db('growth_agents')
        .where({ id: agent.id })
        .update({ last_error: String(err.message).slice(0, 500) });
      if (['EMAIL_PAUSED', 'EMAIL_NOT_READY', 'EMAIL_LOOKS_LIKE_SPAM'].includes(err.code))
        await pause(agent, String(err.message).slice(0, 300));
      break;
    }
  }
  return out;
}

export async function tick() {
  const cfg = await getSetting('growth');
  if (!cfg.enabled || cfg.globalPaused) return { agents: 0 };
  const agents = await db('growth_agents').where({ status: 'running', admin_paused: false });
  for (const a of agents)
    await runAgent(a).catch((err) => logger.warn({ err, agentId: a.id }, 'growth tick failed'));
  return { agents: agents.length };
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
  if (!ACTIVE.includes(p.status)) {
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

/** Reply or click: stop the sequence, create the lead, tell the team. */
export async function markResponded(p, kind) {
  if (RESPONDED.includes(p.status) || ['unsubscribed', 'bounced'].includes(p.status)) {
    if (kind === 'replied' && p.status === 'clicked')
      await db('growth_prospects').where({ id: p.id }).update({ status: 'replied' });
    return;
  }
  const contact = await contactForEmail(p.workspace_id, { address: p.email, name: p.name });
  await db('contacts')
    .where({ id: contact.id, source: 'email' })
    .update({ source: 'growth_agent', ...(p.phone && !contact.phone ? { phone: p.phone } : {}) })
    .catch(() => {});
  await db('growth_prospects').where({ id: p.id }).update({
    status: kind,
    responded_at: new Date(),
    next_send_at: null,
    contact_id: contact.id,
  });
  if (p.thread_id)
    await db('email_threads').where({ id: p.thread_id }).update({ contact_id: contact.id });
  await discardPending(p);
  const ws = await db('workspaces').where({ id: p.workspace_id }).first('public_id');
  await notifyWorkspace(p.workspace_id, ['owner', 'admin'], {
    type: 'growth_lead',
    title:
      kind === 'replied'
        ? `${p.name} replied to your Growth Agent`
        : `${p.name} clicked your Growth Agent link`,
    body: 'They’re now a lead in your CRM. Follow up while they’re interested.',
    link: `/app/w/${ws.public_id}/growth`,
  });
}

export async function prospectByToken(token) {
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(String(token))) return null;
  return db('growth_prospects').where({ token }).first();
}

/** Tracked link: record the click (for that step), stop the sequence, return where to go. */
export async function recordClick(p, step) {
  const agent = await db('growth_agents').where({ id: p.agent_id }).first();
  await db('growth_messages')
    .where({ prospect_id: p.id, step: Number(step) || 1, status: 'sent' })
    .whereNull('clicked_at')
    .update({ clicked_at: new Date() });
  if (['contacting', 'qualified'].includes(p.status)) await markResponded(p, 'clicked');
  return settingsOf(agent).link || env.APP_URL;
}

export async function unsubscribeProspect(p) {
  if (p.status !== 'unsubscribed')
    await db('growth_prospects')
      .where({ id: p.id })
      .update({ status: 'unsubscribed', next_send_at: null, responded_at: new Date() });
  await discardPending(p);
  await suppress(p.workspace_id, p.email, 'manual', 'unsubscribed (growth agent)');
}

on('email.received', async ({ workspaceId, threadId }) => {
  const p = await db('growth_prospects')
    .where({ workspace_id: workspaceId, thread_id: threadId })
    .first();
  if (p) await markResponded(p, 'replied');
});

// ---------------------------------------------------------------- listing

export function serializeProspect(p) {
  return {
    id: p.public_id,
    name: p.name,
    category: p.category,
    categoryLabel: categoryBy(p.category)?.label ?? p.category,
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
    status: p.status,
    skipReason: p.skip_reason,
    step: p.step,
    nextSendAt: p.next_send_at,
    lastSentAt: p.last_sent_at,
    respondedAt: p.responded_at,
    threadId: p.thread_public_id ?? null,
    contactId: p.contact_public_id ?? null,
    createdAt: p.created_at,
  };
}

export async function listProspects(ws, { status, q, page = 1 }) {
  const query = db('growth_prospects as p')
    .leftJoin('email_threads as t', 't.id', 'p.thread_id')
    .leftJoin('contacts as c', 'c.id', 'p.contact_id')
    .where('p.workspace_id', ws.id);
  if (status === 'responded') query.whereIn('p.status', RESPONDED);
  else if (status) query.where('p.status', status);
  if (q)
    query.where((w) => w.where('p.name', 'like', `%${q}%`).orWhere('p.email', 'like', `%${q}%`));
  const [{ n }] = await query.clone().count({ n: '*' });
  const rows = await query
    .select('p.*', 't.public_id as thread_public_id', 'c.public_id as contact_public_id')
    .orderBy('p.id', 'desc')
    .limit(50)
    .offset((page - 1) * 50);
  return { prospects: rows.map(serializeProspect), total: Number(n), page };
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
    if (!RESPONDED.includes(p.status)) await markResponded(p, 'replied');
    await db('growth_prospects').where({ id: p.id }).update({ status: 'converted' });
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
  return rows.map((m) => ({
    id: m.public_id,
    step: m.step,
    subject: m.subject,
    body: m.body,
    // What the recipient will actually see (footer and tracked link included).
    preview: render(m, {
      ...links(m, m.step),
      settings: settingsOf(agent),
      business: ws.name,
    }),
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
  return {
    byStatus,
    found: Object.values(byStatus).reduce((a, b) => a + b, 0),
    contacted,
    responded,
    responseRate: contacted ? Math.round((responded / contacted) * 1000) / 10 : 0,
    emailsSent: Number(sent),
    emailsThisWeek: Number(week),
    pendingApproval: Number(pending),
  };
}

registerJob('growth.tick', () => tick());
registerJob('growth.discover', ({ agentId }) => discover(agentId));
registerJob('growth.qualify', ({ prospectId }) => qualify(prospectId));
