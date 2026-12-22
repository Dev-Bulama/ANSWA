/**
 * Admin → Review leads (D-187): businesses on Google with a low rating and unhappy reviews, their
 * public website, phone and (found on their own website) email, and an email from the platform team
 * offering help with reviews. Emails go out through the house workspace's Growth Agent (tracked link,
 * unsubscribe, follow-ups and replies work as for any prospect), one approved email per click.
 *
 * Google listing data comes from Places API (New) Text Search (`listings`, Demo Mode without a key).
 * Emails are only ever ones the business publishes on its own site.
 */
import { db } from '../../db/knex.js';
import { newPublicId } from '../../lib/ids.js';
import { AppError, notFound } from '../../lib/errors.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { placesDriver } from '../../adapters/places/index.js';
import { placesAvailable, placesProblem } from '../reviews/places.js';
import { brandName } from '../platform/settings.service.js';
import { aiText } from '../toolkit/ai.js';
import { enrichSite, hostOf, notBusinessEmail } from './enrich.js';
import { LINK, aiEmailProblem } from './compose.js';
import {
  getAgent,
  houseWorkspace,
  insertProspect,
  readiness,
  sendMessage,
  settingsOf,
} from './service.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const LOW = 2; // reviews at or below this many stars count as unhappy

export function serializeLead(r) {
  return {
    id: r.public_id,
    name: r.name,
    query: r.query,
    address: r.address,
    rating: r.rating == null ? null : Number(r.rating),
    total: r.total,
    website: r.website,
    phone: r.phone,
    email: r.email,
    emailStatus: r.email_status,
    mapsUrl: r.maps_url,
    badReviews: json(r.bad_reviews) ?? [],
    demo: Boolean(r.demo),
    status: r.status,
    emailedAt: r.emailed_at,
    lastError: r.last_error,
  };
}

/**
 * Search Google for e.g. "restaurants in Ikeja" and keep the listings rated at or below `maxRating`
 * with at least `minReviews` reviews. Existing leads are refreshed, never duplicated.
 */
export async function searchLeads({ query, maxRating = 3.9, minReviews = 5 }) {
  const demo = !(await placesAvailable());
  const driver = await placesDriver({ demo });
  let found;
  try {
    found = await driver.listings(query);
  } catch (err) {
    throw placesProblem(err);
  }
  const kept = found.filter(
    (p) => p.rating != null && p.rating <= maxRating && (p.total ?? 0) >= minReviews,
  );
  const ids = [];
  for (const p of kept) {
    const bad = (p.reviews ?? [])
      .filter((r) => r.rating <= LOW && r.body)
      .slice(0, 5)
      .map((r) => ({ rating: r.rating, body: r.body.slice(0, 600), postedAt: r.postedAt }));
    const row = {
      name: p.name.slice(0, 200),
      query: query.slice(0, 200),
      address: p.address?.slice(0, 300) ?? null,
      rating: p.rating,
      total: p.total ?? 0,
      website: p.website?.slice(0, 500) ?? null,
      phone: p.phone?.slice(0, 40) ?? null,
      maps_url: p.mapsUrl?.slice(0, 500) ?? null,
      bad_reviews: JSON.stringify(bad),
      demo,
    };
    const existing = await db('review_leads').where({ place_id: p.id }).first();
    let id = existing?.id;
    if (existing) await db('review_leads').where({ id }).update(row);
    else
      [id] = await db('review_leads').insert({
        ...row,
        public_id: newPublicId(),
        place_id: String(p.id).slice(0, 200),
        email_status: p.website ? 'checking' : 'none',
      });
    if (!existing && p.website)
      await enqueue('growth.review_leads.email', { id }, { queue: 'crawl' });
    ids.push(id);
  }
  const rows = ids.length ? await db('review_leads').whereIn('id', ids).orderBy('rating') : [];
  return { demo, scanned: found.length, leads: rows.map(serializeLead) };
}

/** Read the business's own website for the email it publishes. */
export async function findEmail(lead) {
  if (!lead.website) {
    await db('review_leads').where({ id: lead.id }).update({ email_status: 'none' });
    return null;
  }
  let email;
  if (lead.demo) email = `hello@${hostOf(lead.website)}`;
  else {
    const site = await enrichSite(lead.website);
    const host = site.host ?? hostOf(lead.website);
    email = (site.emails ?? []).find((e) => !notBusinessEmail(e, host)) ?? null;
  }
  await db('review_leads')
    .where({ id: lead.id })
    .update({ email: email?.slice(0, 254) ?? null, email_status: email ? 'found' : 'none' });
  return email;
}

registerJob('growth.review_leads.email', async ({ id }) => {
  const lead = await db('review_leads').where({ id }).first();
  if (lead) await findEmail(lead);
});

export async function listLeads({ status = null, q = '' } = {}) {
  const rows = await db('review_leads')
    .modify((b) => {
      if (status) b.where({ status });
      if (q) b.where((w) => w.whereILike('name', `%${q}%`).orWhereILike('query', `%${q}%`));
    })
    .orderBy([{ column: 'status' }, { column: 'rating' }, { column: 'id', order: 'desc' }])
    .limit(300);
  const sender = await senderState();
  return { leads: rows.map(serializeLead), sender };
}

export async function leadFor(publicId) {
  const lead = await db('review_leads').where({ public_id: publicId }).first();
  if (!lead) throw notFound('Lead');
  return lead;
}

/** Is the house workspace's Growth Agent able to send? */
async function senderState() {
  const ws = await houseWorkspace();
  if (!ws)
    return { ready: false, missing: ['Choose the house workspace under Admin → Growth Agent'] };
  const missing = await readiness(await getAgent(ws));
  const blocking = missing.filter((m) => /address|sending/i.test(m));
  return { ready: !blocking.length, missing: blocking, workspace: ws.name };
}

/** A short, honest first email: their rating, what unhappy reviewers say, what we'd do. */
export async function draftEmail(lead) {
  const brand = await brandName();
  const ws = await houseWorkspace();
  const agent = ws ? await getAgent(ws) : null;
  const from = (agent && settingsOf(agent).senderName?.trim()) || `The ${brand} team`;
  const bad = json(lead.bad_reviews) ?? [];
  const rating = lead.rating == null ? null : Number(lead.rating);
  const themes = complaintThemes(bad);
  const fallback = {
    subject: `${lead.name}'s Google reviews: a quick idea`,
    body: `Hello ${lead.name} team,\n\nI came across ${lead.name} on Google${rating ? ` (${rating.toFixed(1)}★ from ${lead.total} reviews)` : ''}.${themes ? ` A few recent reviews mention ${themes}, which is usually fixable and often comes down to customers not getting a quick reply.` : ''}\n\n${brand} helps businesses like yours:\n• reply to every Google review, quickly and politely, with AI drafts you can edit\n• answer customers on WhatsApp, your website and phone day and night, so fewer people leave frustrated\n• ask happy customers for a review after each sale, so new positive reviews keep coming in\n\nYou can try it on your own business in a few minutes: ${LINK}\n\nHappy to help,\n${from}`,
  };
  if (!ws) return { ...fallback, aiWritten: false };
  const out = await aiText(ws, {
    system: `You write short, warm, honest cold emails for ${brand}, a customer engagement platform (AI replies on WhatsApp, website chat and phone, Google review replies and review requests). Never quote reviewers by name, never shame the business, never promise to remove or hide reviews, and never invent numbers. Plain text, under 150 words, one link written exactly as ${LINK}. Reply with "Subject: ..." on the first line, then a blank line, then the body, signed "${from}".`,
    prompt: `Business: ${lead.name}${lead.address ? ` (${lead.address})` : ''}\nGoogle rating: ${rating ?? 'unknown'} from ${lead.total} reviews\nUnhappy reviews (summarise themes only):\n${bad.map((r) => `- ${r.rating}★: ${r.body.slice(0, 300)}`).join('\n') || '(none shown)'}`,
    maxTokens: 400,
  }).catch(() => null);
  const m = out && /^subject:\s*(.+)\n+([\s\S]+)$/i.exec(out.trim());
  if (m) {
    const ai = { subject: m[1].trim().slice(0, 200), body: m[2].trim() };
    if (ai.body.includes(LINK) && !aiEmailProblem(ai)) return { ...ai, aiWritten: true };
  }
  return { ...fallback, aiWritten: false };
}

const THEMES = [
  [
    /no ?(one|body) (answer|respond|repl|pick)|never (got a )?repl|no reply|no response|didn.?t (answer|respond|reply)|unreachable|not picking/i,
    'slow or missing replies',
  ],
  [/wait|late|delay|slow|hours/i, 'long waits'],
  [/rude|attitude|unfriendly|disrespect/i, 'how customers were spoken to'],
  [/wrong|missing|mix.?up|incorrect/i, 'orders going wrong'],
  [/price|expensive|overcharg|refund/i, 'prices and refunds'],
];
export function complaintThemes(bad) {
  const text = bad.map((r) => r.body).join('\n');
  const hits = THEMES.filter(([re]) => re.test(text))
    .map(([, t]) => t)
    .slice(0, 2);
  return hits.join(' and ');
}

/** Send the (edited) email through the house Growth Agent; the lead becomes one of its prospects. */
export async function emailLead(publicId, { subject, body, email = null }) {
  const lead = await leadFor(publicId);
  if (lead.status === 'emailed')
    throw new AppError('CONFLICT', `${lead.name} was already emailed`, 409);
  const to = (email || lead.email || '').trim().toLowerCase();
  if (!to) throw new AppError('VALIDATION_FAILED', 'Add an email address first', 422);
  if (!body.includes(LINK))
    throw new AppError(
      'VALIDATION_FAILED',
      `Keep ${LINK} in the email: it becomes the tracked link`,
      422,
    );
  const ws = await houseWorkspace();
  if (!ws)
    throw new AppError(
      'GROWTH_NO_HOUSE',
      'Choose the house workspace under Admin → Growth Agent first',
      409,
    );
  const agent = await getAgent(ws);
  let prospect = await db('growth_prospects').where({ agent_id: agent.id, email: to }).first();
  if (!prospect) {
    const id = await insertProspect(agent, {
      name: lead.name,
      category: null,
      website: lead.website,
      email: to,
      phone: lead.phone,
      signals: { reviews: { rating: Number(lead.rating), total: lead.total } },
      source: 'manual',
      sourceRef: `review-lead:${lead.public_id}`,
      sourceUrl: lead.maps_url,
    });
    if (!id)
      throw new AppError('CONFLICT', 'This business is already on the Growth Agent’s list', 409);
    await db('growth_prospects').where({ id }).update({ status: 'qualified' });
    prospect = await db('growth_prospects').where({ id }).first();
  }
  const [mid] = await db('growth_messages').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    prospect_id: prospect.id,
    step: 1,
    subject: subject.slice(0, 255),
    body,
    ai_written: false,
    kind: 'outreach',
    status: 'approved',
  });
  const msg = await db('growth_messages').where({ id: mid }).first();
  try {
    await sendMessage(ws, agent, prospect, msg);
  } catch (err) {
    await db('review_leads')
      .where({ id: lead.id })
      .update({
        email: to,
        prospect_id: prospect.id,
        last_error: String(err.message).slice(0, 300),
      });
    throw err;
  }
  await db('review_leads').where({ id: lead.id }).update({
    email: to,
    status: 'emailed',
    emailed_at: new Date(),
    prospect_id: prospect.id,
    last_error: null,
  });
  return serializeLead(await db('review_leads').where({ id: lead.id }).first());
}

export async function setLeadStatus(publicId, status) {
  const lead = await leadFor(publicId);
  if (lead.status === 'emailed') throw new AppError('CONFLICT', 'Already emailed', 409);
  await db('review_leads').where({ id: lead.id }).update({ status });
  return serializeLead(await db('review_leads').where({ id: lead.id }).first());
}

export async function recheckEmail(publicId) {
  const lead = await leadFor(publicId);
  await findEmail(lead);
  return serializeLead(await db('review_leads').where({ id: lead.id }).first());
}
