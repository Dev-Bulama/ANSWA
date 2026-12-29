/**
 * Funding Finder (D-211): a Growth Agent tab for NGOs and charities (industry `ngo`) only.
 * - Profile: the causes they work on (detected from their own website/knowledge, editable) and their country.
 * - Search (job `growth.funding.find`): open grant calls from the public web (Brave, the same admin key as buyer
 *   posts), kept only when they read like a real, still-open call for organisations; scored by cause, country and
 *   deadline. Plus starter funders from `FUNDERS` that give to their causes in their region.
 * - Tracker: found → preparing → submitted → won / lost (or dismissed), notes, deadline reminders 7 and 2 days
 *   before (job `growth.funding.remind`).
 * - Drafts: concept note, letter of inquiry or intro email from their own facts (AI, or a template in demo).
 *   Nothing is ever submitted or sent for them.
 */
import crypto from 'node:crypto';
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { scoped } from '../../lib/tenantRepo.js';
import { newPublicId } from '../../lib/ids.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { searchPosts, searchReady } from '../../adapters/prospects/index.js';
import { COUNTRIES } from '../../config/countries.js';
import { notifyWorkspace } from '../notifications/service.js';
import { aiText } from '../toolkit/ai.js';
import { businessContext } from './business.js';
import { AFRICA, CAUSES, CAUSE_KEYS, FUNDERS, causesIn, fundsIn } from './funders.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const hash = (s) => crypto.createHash('sha1').update(String(s)).digest('hex');
const SEARCH_GAP_MS = 30 * 60_000;
export const STATUSES = ['found', 'preparing', 'submitted', 'won', 'lost', 'dismissed'];
const REMIND_DAYS = [7, 2];

/** Only NGOs and charities see the Funding tab. */
export const fundingAllowed = (ws) => ws?.industry === 'ngo';

function assertAllowed(ws) {
  if (!fundingAllowed(ws))
    throw new AppError(
      'NOT_AVAILABLE',
      'Funding Finder is for NGOs and charities. Change your business type in Settings → Business if that’s you.',
      403,
    );
}

let searchOverride = null;
/** Tests: replace the web search (fn({ query }) → [{ title, url, description, age }]). */
export function setFundingSearch(fn) {
  searchOverride = fn;
}

const countryName = (code) => COUNTRIES[code]?.name ?? null;

// ---------------------------------------------------------------- profile

export const profileSchema = z.object({
  causes: z.array(z.enum(CAUSE_KEYS)).max(8).optional(),
  about: z.string().trim().max(1500).optional(),
});

async function freshSettings(ws) {
  const row = await db('workspaces').where({ id: ws.id }).first('settings');
  return json(row?.settings) ?? {};
}

/** What they work on: saved causes, else detected from their profile and knowledge base. */
export async function fundingProfile(ws) {
  const saved = (await freshSettings(ws)).funding ?? {};
  let detected = [];
  if (!saved.causes?.length) {
    const onboarding = json(ws.onboarding) ?? {};
    const profile = onboarding.profile ?? onboarding.site ?? {};
    const biz = await businessContext(ws, {}, 'mission programmes beneficiaries').catch(() => ({
      text: '',
    }));
    detected = causesIn(
      [ws.name, ws.description, profile.summary, profile.description, saved.about, biz.text]
        .filter(Boolean)
        .join('\n'),
    ).slice(0, 4);
  }
  return {
    causes: saved.causes?.length ? saved.causes : detected,
    detected: !saved.causes?.length,
    about: saved.about ?? '',
    country: ws.country ?? null,
    countryName: countryName(ws.country),
    lastSearchAt: saved.lastSearchAt ?? null,
    causeOptions: CAUSE_KEYS.map((k) => ({ key: k, label: CAUSES[k].label })),
  };
}

export async function saveProfile(ws, patch) {
  assertAllowed(ws);
  const settings = await freshSettings(ws);
  settings.funding = { ...(settings.funding ?? {}), ...patch };
  await db('workspaces')
    .where({ id: ws.id })
    .update({ settings: JSON.stringify(settings) });
  return fundingProfile({ ...ws, settings });
}

// ---------------------------------------------------------------- reading a grant call

const GRANT_WORDS =
  /\b(grants?|call for (?:proposals|applications|concept notes)|request for (?:proposals|applications)|funding (?:opportunit\w+|call|round)|small grants?|seed funding|apply for funding|fund for)\b/i;
const NOT_A_CALL =
  /\b(job|vacanc\w+|hiring|recruit\w*|loan|mortgage|essay|internship|we are a grant[- ]making|how to write)\b/i;
const CLOSED =
  /\b(closed|expired|winners (?:are )?announced|deadline (?:has )?passed|no longer accepting)\b/i;
const MONTHS = 'jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec';
const MONTH_INDEX = Object.fromEntries(
  ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].map(
    (m, i) => [m, i],
  ),
);

const asDate = (y, m, d) => {
  const t = new Date(Date.UTC(Number(y), m, Number(d)));
  return Number.isNaN(t.getTime()) || t.getUTCDate() !== Number(d) ? null : t;
};

/** The deadline in a call's text (prefers a date near "deadline"/"closing"), as a Date or null. */
export function deadlineIn(text) {
  const s = String(text ?? '');
  const near = s.match(/(?:deadline|closing date|closes?|due|submit by|apply by|until)[^.]{0,60}/i);
  const scopes = near ? [near[0], s] : [s];
  for (const part of scopes) {
    let m = part.match(
      new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTHS})[a-z]*,?\\s+(20\\d\\d)\\b`, 'i'),
    );
    if (m) return asDate(m[3], MONTH_INDEX[m[2].toLowerCase().slice(0, 3)], m[1]);
    m = part.match(
      new RegExp(`\\b(${MONTHS})[a-z]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(20\\d\\d)\\b`, 'i'),
    );
    if (m) return asDate(m[3], MONTH_INDEX[m[1].toLowerCase().slice(0, 3)], m[2]);
    m = part.match(/\b(20\d\d)-(\d{2})-(\d{2})\b/);
    if (m) return asDate(m[1], Number(m[2]) - 1, m[3]);
  }
  return null;
}

/** "Up to $50,000", "€10 000", "₦5 million" … as written. */
export function amountIn(text) {
  const m = String(text ?? '').match(
    /(?:up to\s+)?(?:US\$|USD|\$|€|EUR|£|GBP|₦|NGN|CAD|KES|GHS|ZAR)\s?\d[\d,. ]*(?:\s?(?:million|m|k|thousand))?/i,
  );
  return m ? m[0].trim().replace(/\s+/g, ' ').slice(0, 120) : null;
}

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
};

/**
 * Is this search result a real, open grant call for organisations like theirs? Returns null (skip) or
 * { score, reasons, causes, deadline, amount }.
 */
export function judgeCall(result, profile, now = new Date()) {
  const text = `${result.title ?? ''}\n${result.description ?? ''}`;
  if (!GRANT_WORDS.test(text) || NOT_A_CALL.test(text) || CLOSED.test(text)) return null;
  const deadline = deadlineIn(text);
  if (deadline && deadline < new Date(now.getTime() - 86_400_000)) return null;
  const causes = causesIn(text);
  const shared = causes.filter((c) => profile.causes.includes(c));
  const reasons = [];
  let score = 20;
  if (shared.length) {
    score += Math.min(45, shared.length * 20);
    reasons.push(`About ${shared.map((c) => CAUSES[c].label.toLowerCase()).join(', ')}`);
  } else if (profile.causes.length && causes.length) return null; // clearly about something else
  const name = profile.countryName;
  if (name && new RegExp(`\\b${name}\\b`, 'i').test(text)) {
    score += 20;
    reasons.push(`Mentions ${name}`);
  } else if (profile.country && AFRICA.has(profile.country) && /\b(africa|african)\b/i.test(text)) {
    score += 12;
    reasons.push('Open to African organisations');
  } else if (/\b(worldwide|global|all countries|any country|international)\b/i.test(text)) {
    score += 8;
    reasons.push('Open internationally');
  }
  if (deadline) {
    score += 10;
    reasons.push(`Deadline ${deadline.toISOString().slice(0, 10)}`);
  }
  const amount = amountIn(text);
  if (amount) score += 5;
  return { score: Math.min(100, score), reasons, causes, deadline, amount };
}

// ---------------------------------------------------------------- search

/** Web queries for their causes and country (most important cause first). */
export function fundingQueries(profile, now = new Date()) {
  const year = now.getUTCFullYear();
  const where = profile.countryName ?? (AFRICA.has(profile.country) ? 'Africa' : '');
  const out = [];
  for (const c of profile.causes.slice(0, 3)) {
    const label = CAUSES[c].label.replace('&', 'and').toLowerCase();
    out.push(`"call for proposals" ${label} NGO ${where} ${year}`.replace(/\s+/g, ' ').trim());
    out.push(`${label} grants for NGOs ${where} deadline ${year}`.replace(/\s+/g, ' ').trim());
  }
  out.push(
    `"call for proposals" civil society organisations ${where} ${year}`.replace(/\s+/g, ' ').trim(),
  );
  return [...new Set(out)].slice(0, 7);
}

const DEMO_CALLS = () => {
  const y = new Date().getUTCFullYear() + 1;
  return [
    {
      title: 'Call for Proposals: Girls’ Education Small Grants for NGOs in Nigeria',
      url: 'https://funder-demo.example/calls/girls-education',
      description: `Grants of up to $25,000 for registered civil society organisations in Nigeria working on girls’ education and school retention. Deadline: 30 March ${y}.`,
    },
    {
      title: 'Community Health Innovation Fund – open call for African organisations',
      url: 'https://health-fund-demo.example/open-call',
      description: `Seed funding for African community health organisations improving maternal and child health. Applications close 15 May ${y}.`,
    },
    {
      title: 'We are hiring: Grants Officer',
      url: 'https://jobs-demo.example/grants-officer',
      description: 'Vacancy for a grants officer in Abuja.',
    },
  ];
};

async function webSearch(query) {
  if (searchOverride) return searchOverride({ query });
  if (env.DEMO_MODE === 'on') return DEMO_CALLS();
  return searchPosts({ query, count: 15, freshness: 'py' });
}

async function upsert(ws, row) {
  const existing = await db('funding_opportunities')
    .where({ workspace_id: ws.id, url_hash: row.url_hash })
    .first('id');
  if (existing) return false;
  await db('funding_opportunities').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    ...row,
  });
  return true;
}

/** Starter funders that give to their causes in their region (added once each). */
export async function addStarterFunders(ws, profile) {
  let added = 0;
  for (const f of FUNDERS) {
    if (!fundsIn(f, profile.country)) continue;
    const shared = f.causes.filter((c) => profile.causes.includes(c));
    const universal = f.causes.length === CAUSE_KEYS.length;
    if (!shared.length && !universal) continue;
    const reasons = [];
    if (shared.length && !universal)
      reasons.push(`Funds ${shared.map((c) => CAUSES[c].label.toLowerCase()).join(', ')}`);
    reasons.push(f.regions.includes('global') ? 'Gives worldwide' : 'Gives in your region');
    if (!f.open) reasons.push('Usually by invitation or through partners');
    const ok = await upsert(ws, {
      kind: 'funder',
      title: f.name,
      funder: f.name,
      funder_type: f.type,
      url: f.url,
      url_hash: hash(`funder:${f.key}`),
      summary: null,
      how: f.how,
      causes: JSON.stringify(shared.length ? shared : profile.causes),
      score: Math.min(90, 30 + (universal ? 10 : shared.length * 15) + (f.open ? 15 : 0)),
      reasons: JSON.stringify(reasons),
      source: 'list',
      invite_only: !f.open,
    });
    if (ok) added += 1;
  }
  return added;
}

/** One search: web calls + starter funders. Returns counts. */
export async function runFundingSearch(ws) {
  const profile = await fundingProfile(ws);
  let calls = 0;
  const funders = await addStarterFunders(ws, profile);
  const now = new Date();
  for (const query of fundingQueries(profile, now)) {
    let results;
    try {
      results = await webSearch(query);
    } catch (err) {
      logger.warn({ err: err.message }, 'funding search failed');
      continue;
    }
    for (const r of results ?? []) {
      if (!r?.url) continue;
      const verdict = judgeCall(r, profile, now);
      if (!verdict || verdict.score < 35) continue;
      const ok = await upsert(ws, {
        kind: 'call',
        title: String(r.title ?? '').slice(0, 300),
        funder: hostOf(r.url),
        url: String(r.url).slice(0, 500),
        url_hash: hash(r.url),
        summary: String(r.description ?? '').slice(0, 2000) || null,
        amount_text: verdict.amount,
        deadline: verdict.deadline,
        causes: JSON.stringify(verdict.causes),
        score: verdict.score,
        reasons: JSON.stringify(verdict.reasons),
        source: 'web',
      });
      if (ok) calls += 1;
    }
  }
  return { calls, funders };
}

/** Start a search in the background (at most every 30 minutes). */
export async function startFundingSearch(ws) {
  assertAllowed(ws);
  const settings = await freshSettings(ws);
  const last = settings.funding?.lastSearchAt ? new Date(settings.funding.lastSearchAt) : null;
  if (last && Date.now() - last.getTime() < SEARCH_GAP_MS)
    throw new AppError(
      'TOO_SOON',
      'A search ran a few minutes ago. New calls appear over days, so try again later.',
      429,
    );
  const profile = await fundingProfile(ws);
  if (!profile.causes.length)
    throw new AppError('NO_CAUSES', 'Choose the causes you work on first.', 400);
  settings.funding = { ...(settings.funding ?? {}), lastSearchAt: new Date().toISOString() };
  await db('workspaces')
    .where({ id: ws.id })
    .update({ settings: JSON.stringify(settings) });
  await enqueue('growth.funding.find', {}, { workspaceId: ws.id });
  return { started: true, webSearch: await searchReady() };
}

registerJob('growth.funding.find', async (_payload, job) => {
  const ws = await db('workspaces').where({ id: job.workspace_id }).first();
  if (!ws || !fundingAllowed(ws)) return;
  await runFundingSearch(ws);
});

// ---------------------------------------------------------------- tracker

const dateOnly = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);

/** Outreach fields for the Funding tab (D-212). `threads` maps thread id → public id. */
function outreachOf(o, threads = {}) {
  return {
    state: o.outreach ?? 'none',
    step: Number(o.outreach_step ?? 0),
    email: o.contact_email ?? null,
    emailFrom: o.contact_source === 'you' ? 'you' : o.contact_email ? 'their website' : null,
    note: o.outreach_note ?? null,
    nextAt: o.next_outreach_at ?? null,
    lastAt: o.last_outreach_at ?? null,
    pendingSubject: o.pending_subject ?? null,
    pendingBody: o.pending_body ?? null,
    inviteOnly: Boolean(o.invite_only),
    threadId: o.thread_id ? (threads[o.thread_id] ?? null) : null,
  };
}

export function serialize(o, threads = {}) {
  return {
    id: o.public_id,
    kind: o.kind,
    title: o.title,
    funder: o.funder,
    funderType: o.funder_type,
    url: o.url,
    summary: o.summary,
    amount: o.amount_text,
    deadline: dateOnly(o.deadline),
    causes: (json(o.causes) ?? []).map((c) => CAUSES[c]?.label ?? c),
    how: o.how,
    score: o.score,
    reasons: json(o.reasons) ?? [],
    status: o.status,
    notes: o.notes,
    draft: o.draft,
    source: o.source,
    createdAt: o.created_at,
    outreach: outreachOf(o, threads),
  };
}

async function find(ws, id) {
  const o = await scoped(db, ws.id).table('funding_opportunities').where({ public_id: id }).first();
  if (!o) throw new AppError('NOT_FOUND', 'Opportunity not found', 404);
  return o;
}

export async function listFunding(ws, { status = 'open', kind = null } = {}) {
  assertAllowed(ws);
  const q = scoped(db, ws.id).table('funding_opportunities');
  if (status === 'open') q.whereIn('status', ['found', 'preparing', 'submitted']);
  else if (status !== 'all') q.where({ status });
  if (kind) q.where({ kind });
  // Calls with the nearest deadline first, then the best matches.
  const rows = await q
    .orderByRaw('CASE WHEN deadline IS NULL THEN 1 ELSE 0 END')
    .orderBy('deadline', 'asc')
    .orderBy('score', 'desc')
    .limit(200);
  const counts = await scoped(db, ws.id)
    .table('funding_opportunities')
    .select('status')
    .count({ n: '*' })
    .groupBy('status');
  const threadIds = rows.map((r) => r.thread_id).filter(Boolean);
  const threads = threadIds.length
    ? Object.fromEntries(
        (
          await scoped(db, ws.id)
            .table('email_threads')
            .whereIn('id', threadIds)
            .select('id', 'public_id')
        ).map((t) => [t.id, t.public_id]),
      )
    : {};
  return {
    opportunities: rows.map((r) => serialize(r, threads)),
    counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])),
  };
}

export const updateSchema = z.object({
  status: z.enum(STATUSES).optional(),
  notes: z.string().max(5000).nullable().optional(),
  deadline: z.iso.date().nullable().optional(),
  draft: z.string().max(20000).nullable().optional(),
});

export async function updateFunding(ws, id, patch) {
  const o = await find(ws, id); // another workspace's id → 404 before anything else
  assertAllowed(ws);
  const row = { updated_at: new Date() };
  if (patch.status !== undefined) row.status = patch.status;
  if (patch.notes !== undefined) row.notes = patch.notes;
  if (patch.draft !== undefined) row.draft = patch.draft;
  if (patch.deadline !== undefined) {
    row.deadline = patch.deadline;
    row.reminded_days = null;
  }
  await db('funding_opportunities').where({ id: o.id }).update(row);
  return serialize(await find(ws, id));
}

export const addSchema = z.object({
  title: z.string().trim().min(3).max(300),
  funder: z.string().trim().max(191).optional(),
  url: z.url().max(500).optional(),
  deadline: z.iso.date().optional(),
  amount: z.string().trim().max(120).optional(),
  notes: z.string().max(5000).optional(),
});

/** One they found themselves (a call someone forwarded, a funder they met). */
export async function addFunding(ws, body) {
  assertAllowed(ws);
  const publicId = newPublicId();
  await db('funding_opportunities').insert({
    public_id: publicId,
    workspace_id: ws.id,
    kind: 'call',
    title: body.title,
    funder: body.funder ?? (body.url ? hostOf(body.url) : null),
    url: body.url ?? null,
    url_hash: hash(body.url ?? `manual:${publicId}`),
    deadline: body.deadline ?? null,
    amount_text: body.amount ?? null,
    notes: body.notes ?? null,
    status: 'preparing',
    score: 0,
    reasons: JSON.stringify(['Added by you']),
    source: 'manual',
  });
  return serialize(await find(ws, publicId));
}

// ---------------------------------------------------------------- drafts

export const DRAFT_KINDS = {
  concept: { label: 'Concept note', words: '450-650' },
  loi: { label: 'Letter of inquiry', words: '250-400' },
  email: { label: 'Introduction email', words: '120-180' },
};

const DRAFT_SYSTEM = `You help a small NGO or charity write to a funder. Write in clear, warm, professional English.
Use ONLY the facts given about the organisation; where a fact is missing (numbers reached, budget, registration
number, results) write a placeholder in square brackets like [number of beneficiaries] instead of inventing it.
Match the funder's focus where the facts allow. No hashtags, no emojis. Plain text with short headings where useful.`;

function templateDraft(kind, ws, o, profile) {
  const causes =
    profile.causes.map((c) => CAUSES[c].label.toLowerCase()).join(', ') || '[your cause]';
  const where = profile.countryName ?? '[your country]';
  const funder = o.funder ?? '[funder]';
  if (kind === 'email')
    return `Subject: ${ws.name}: working on ${causes} in ${where}\n\nDear ${funder} team,\n\nI lead ${ws.name}, an organisation working on ${causes} in ${where}. ${profile.about || '[One sentence on what you do and for whom.]'}\n\nWe believe our work fits your focus on ${causes}. Could we share a short concept note, or is there a call we should apply to?\n\nThank you for your time.\n\n[Your name]\n${ws.name}`;
  if (kind === 'loi')
    return `Dear ${funder} team,\n\n${ws.name} works on ${causes} in ${where}. ${profile.about || '[What you do and for whom.]'}\n\nThe need: [the problem, with one number].\n\nOur proposal: [what you will do, where, for how many people, over how long].\n\nWhat we ask: [amount] to [main use].\n\nResults so far: [what you have achieved].\n\nWe would welcome the chance to send a full proposal.\n\nYours sincerely,\n[Your name], [title]\n${ws.name}`;
  return `CONCEPT NOTE: ${o.title}\n\nOrganisation\n${ws.name}, ${where}. ${profile.about || '[Registration, year founded, what you do.]'}\n\nThe problem\n[Who is affected, how many, and why it matters.]\n\nOur project\n[Activities, location, duration.]\n\nWho benefits\n[Number and type of beneficiaries.]\n\nExpected results\n[2-3 measurable results.]\n\nBudget\n[Total amount requested and main lines.]\n\nWhy us\n[Track record, partners, community trust.]\n\nContact\n[Name, phone, email]`;
}

export async function draftFor(ws, id, kind = 'concept') {
  const o = await find(ws, id);
  assertAllowed(ws);
  const profile = await fundingProfile(ws);
  let text = null;
  if (env.DEMO_MODE !== 'on') {
    const biz = await businessContext(ws, {}, o.title).catch(() => ({ text: '' }));
    text = await aiText(ws, {
      system: DRAFT_SYSTEM,
      prompt: [
        `Write a ${DRAFT_KINDS[kind].label.toLowerCase()} (${DRAFT_KINDS[kind].words} words).`,
        `Organisation: ${ws.name}${profile.countryName ? `, ${profile.countryName}` : ''}.`,
        profile.causes.length
          ? `Causes: ${profile.causes.map((c) => CAUSES[c].label).join(', ')}.`
          : '',
        profile.about ? `About us: ${profile.about}` : '',
        biz.text,
        `Funder / opportunity: ${o.title}${o.funder ? ` (${o.funder})` : ''}.`,
        o.summary ? `What the call says: ${o.summary}` : '',
        o.how ? `How they fund: ${o.how}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      maxTokens: kind === 'concept' ? 1100 : 600,
    }).catch(() => null);
  }
  if (!text) text = templateDraft(kind, ws, o, profile);
  text = String(text).trim().slice(0, 20000);
  await db('funding_opportunities')
    .where({ id: o.id })
    .update({ draft: text, updated_at: new Date() });
  return { draft: text };
}

// ---------------------------------------------------------------- reminders

/** Tell owners/admins 7 and 2 days before a deadline they're working towards. */
export async function remindDeadlines(now = new Date()) {
  const soon = new Date(now.getTime() + REMIND_DAYS[0] * 86_400_000);
  const rows = await db('funding_opportunities as f')
    .join('workspaces as w', 'w.id', 'f.workspace_id')
    .select('f.*', 'w.public_id as ws_public_id')
    .whereIn('f.status', ['found', 'preparing'])
    .whereNotNull('f.deadline')
    .where('f.deadline', '>=', dateOnly(now))
    .where('f.deadline', '<=', dateOnly(soon));
  let sent = 0;
  for (const o of rows) {
    const days = Math.max(
      0,
      Math.round((new Date(dateOnly(o.deadline)) - new Date(dateOnly(now))) / 86_400_000),
    );
    const step = REMIND_DAYS.filter((d) => days <= d).pop();
    if (step == null || (o.reminded_days != null && o.reminded_days <= step)) continue;
    if (o.status === 'found' && step === REMIND_DAYS[0] && o.score < 50) continue;
    await notifyWorkspace(o.workspace_id, ['owner', 'admin'], {
      type: 'funding_deadline',
      title:
        `${days === 0 ? 'Today' : `${days} day${days === 1 ? '' : 's'}`} left: ${o.title}`.slice(
          0,
          190,
        ),
      body: 'Funding Finder: the deadline is close. Open it to draft your application.',
      link: `/app/w/${o.ws_public_id}/growth?tab=funding`,
    });
    await db('funding_opportunities').where({ id: o.id }).update({ reminded_days: step });
    sent += 1;
  }
  return { sent };
}

registerJob('growth.funding.remind', async () => {
  await remindDeadlines();
});
