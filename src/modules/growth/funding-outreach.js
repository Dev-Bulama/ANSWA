/**
 * Funding outreach (D-212): optional emails to funders from the Funding Finder, with gentle follow-ups.
 *
 * - Off by default. The NGO turns it on, picks the Business Email address to send from and chooses:
 *   approach new funders by themselves (`autoStart`), send without approval (`autopilot`), and whether to follow
 *   up (`followUps`, `maxFollowUps`, `gapDays`). A daily cap keeps it small (`dailyCap`).
 * - Who: funders and calls still being worked on. Funders that only fund by invitation (`invite_only`) are never
 *   written to automatically: unsolicited emails would hurt the NGO's name with them.
 * - Address: only one the funder publishes on its own website (read like the Growth Agent reads a site); never a
 *   guessed address. The owner can type one they were given.
 * - Letters: warm and personal, built only from the NGO's own facts. Nothing invented: a letter that still needs a
 *   real figure ([brackets]) always waits for approval, even on autopilot.
 * - Stops on any reply (the owner is told), when the opportunity is marked submitted/won/lost/dismissed, after the
 *   last follow-up, or when the address bounces.
 * Job `growth.funding.outreach` (scheduler, every 15 min) and `growth.funding.contact` (find the address).
 */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { scoped } from '../../lib/tenantRepo.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { notifyWorkspace } from '../notifications/service.js';
import { aiText } from '../toolkit/ai.js';
import { createOutgoing, queueSend, reSubject } from '../email/send.js';
import { classifyInbound } from '../email/classify.js';
import { zonedParts } from '../bookings/time.js';
import { businessContext } from './business.js';
import { enrichSite, hostOf } from './enrich.js';
import { CAUSES } from './funders.js';
import { fundingAllowed, fundingProfile } from './funding.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const DAY = 86_400_000;
const CLOSED_STATUSES = ['submitted', 'won', 'lost', 'dismissed'];
const PLACEHOLDER_RE = /\[[^\]\n]{2,80}\]/;

export const OUTREACH_DEFAULTS = {
  enabled: false,
  autoStart: false,
  autopilot: false,
  followUps: true,
  maxFollowUps: 3,
  gapDays: 10,
  dailyCap: 5,
  addressId: null,
  senderName: '',
};

export const outreachSchema = z.object({
  enabled: z.boolean().optional(),
  autoStart: z.boolean().optional(),
  autopilot: z.boolean().optional(),
  followUps: z.boolean().optional(),
  maxFollowUps: z.number().int().min(1).max(5).optional(),
  gapDays: z.number().int().min(5).max(60).optional(),
  dailyCap: z.number().int().min(1).max(20).optional(),
  addressId: z.string().max(40).nullable().optional(),
  senderName: z.string().trim().max(120).optional(),
});

let contactOverride = null;
/** Tests: replace reading the funder's site (fn(url) → { emails: [...] }). */
export function setContactFinder(fn) {
  contactOverride = fn;
}

async function wsSettings(wsId) {
  const row = await db('workspaces').where({ id: wsId }).first('settings');
  return json(row?.settings) ?? {};
}

export async function outreachSettings(ws) {
  const s = (await wsSettings(ws.id)).funding?.outreach ?? {};
  return { ...OUTREACH_DEFAULTS, ...s };
}

/** Addresses this workspace can send from (shared Business Email addresses). */
async function addressesOf(ws) {
  const rows = await db('email_addresses as a')
    .join('email_domains as d', 'd.id', 'a.domain_id')
    .where({ 'a.workspace_id': ws.id, 'a.kind': 'shared' })
    .whereNull('a.deleted_at')
    .select('a.public_id', 'a.local_part', 'd.domain');
  return rows.map((r) => ({ id: r.public_id, address: `${r.local_part}@${r.domain}` }));
}

export async function outreachView(ws) {
  return { settings: await outreachSettings(ws), addresses: await addressesOf(ws) };
}

export async function saveOutreach(ws, patch) {
  if (!fundingAllowed(ws))
    throw new AppError('NOT_AVAILABLE', 'Funding Finder is for NGOs and charities.', 403);
  const all = await wsSettings(ws.id);
  const next = { ...OUTREACH_DEFAULTS, ...(all.funding?.outreach ?? {}), ...patch };
  if (patch.addressId) {
    const ok = (await addressesOf(ws)).some((a) => a.id === patch.addressId);
    if (!ok)
      throw new AppError('VALIDATION_FAILED', 'Choose one of your email addresses', 422, {
        details: { fields: { addressId: 'Choose one of your email addresses' } },
      });
  }
  if (next.enabled && !next.addressId)
    throw new AppError('VALIDATION_FAILED', 'Choose the address to send from', 422, {
      details: { fields: { addressId: 'Choose the address to send from' } },
    });
  all.funding = { ...(all.funding ?? {}), outreach: next };
  await db('workspaces')
    .where({ id: ws.id })
    .update({ settings: JSON.stringify(all) });
  return outreachView(ws);
}

async function senderFor(ws, s) {
  if (!s.addressId) return null;
  const address = await scoped(db, ws.id)
    .table('email_addresses')
    .where({ public_id: s.addressId })
    .whereNull('deleted_at')
    .first();
  if (!address) return null;
  const domain = await db('email_domains').where({ id: address.domain_id }).first();
  return domain ? { address, domain } : null;
}

// ---------------------------------------------------------------- the funder's address

// Best first: grants/partnerships desks, then general contact addresses.
const PREFERRED = [
  /^(grants?|grant-?making|giving|funding|philanthropy)\b/,
  /^(programs?|programmes?|partnerships?|partners|foundation)\b/,
  /^(info|contact|hello|enquiries|inquiries|office|secretariat|admin)\b/,
];
const rankOf = (e) => {
  const i = PREFERRED.findIndex((re) => re.test(e));
  return i < 0 ? PREFERRED.length : i;
};
const NEVER =
  /^(no-?reply|donotreply|careers?|jobs|recruit\w*|hr|press|media|news|privacy|dpo|legal|abuse|webmaster|security|support|billing|accounts?|fraud|whistle\w*|ethics|procurement|tenders?)\b/;

/** The funder's own published address, best first: grants/partnerships, then general contact. */
export function bestFunderEmail(emails, siteHost) {
  const own = (e) => {
    const d = String(e).split('@')[1] ?? '';
    return siteHost && (d === siteHost || d.endsWith(`.${siteHost}`) || siteHost.endsWith(d));
  };
  const ok = (emails ?? [])
    .map((e) => String(e).toLowerCase().trim())
    .filter(
      (e) => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(e) && own(e) && !NEVER.test(e.split('@')[0]),
    );
  ok.sort((a, b) => rankOf(a) - rankOf(b));
  return ok[0] ?? null;
}

async function readSite(url) {
  if (contactOverride) return contactOverride(url);
  if (env.DEMO_MODE === 'on') return { emails: [`partnerships@${hostOf(url)}`] };
  return enrichSite(url);
}

/** Job: find the funder's published address, then queue the first email (or say none was found). */
export async function findContact(oppId) {
  const o = await db('funding_opportunities').where({ id: oppId }).first();
  if (!o || o.outreach !== 'finding') return;
  let email = null;
  if (o.url) {
    const site = await readSite(o.url).catch(() => null);
    email = bestFunderEmail(site?.emails, hostOf(o.url));
  }
  await db('funding_opportunities')
    .where({ id: o.id })
    .update(
      email
        ? {
            contact_email: email,
            contact_source: o.url,
            outreach: 'queued',
            next_outreach_at: new Date(),
            outreach_note: null,
          }
        : {
            outreach: 'no_email',
            outreach_note:
              'This funder doesn’t publish an email address on its website. Use its contact form or application portal, or type an address you were given.',
          },
    );
}

// ---------------------------------------------------------------- letters

const LETTER_SYSTEM = `You write emails from a small NGO or charity to a funder (a foundation, agency or donor programme).
The goal: a busy grants officer reads it to the end, feels the human reality of the work, trusts the organisation,
and wants to talk. Write like a real person who cares, not like a marketer.
- Open with one concrete, human moment or need drawn ONLY from the facts given (a person, a place, a change seen).
  Never invent people, stories, quotes, numbers or results. If no story is given, describe the need plainly.
- Show you understand what this funder cares about and why the work fits it, in one or two sentences.
- Be specific about what the organisation does, for whom and where. Humble and honest; no exaggeration, no guilt,
  no pity language, no flattery, no "urgent" pressure, no begging.
- One clear, gentle ask: a short call, or guidance on whether and how to apply (respect their process).
- Short: 120-170 words for a first email; follow-ups 60-110 words.
- Plain text, short paragraphs, no emojis, no hashtags, no links unless given.
- If a fact the email truly needs is missing, use a placeholder in square brackets like [number of girls supported].
Answer as:
SUBJECT: <subject, max 9 words, warm and specific, no clickbait>
<blank line>
<body, starting with "Dear ... team," and ending with the sign-off lines given>`;

const FOLLOW_UP_BRIEF = [
  'This is a gentle follow-up to an email that got no answer yet. Acknowledge they are busy. Add ONE new, true detail from the facts (a recent moment, who is still waiting for help, what a small grant would make possible). Repeat the ask briefly.',
  'Second follow-up. Very short and kind. Offer something easy: a one-page summary, or to be pointed to the right person or programme.',
  'Last note. Thank them sincerely for their time and the work they fund, say you will not write again about this, and leave the door open warmly. No ask beyond "if it ever fits, we would love to talk".',
];

function signOff(ws, s) {
  return [s.senderName, ws.name].filter(Boolean).join('\n');
}

function templateLetter(ws, o, profile, step, s) {
  const causes = profile.causes.map((c) => CAUSES[c].label.toLowerCase()).join(' and ');
  const where = profile.countryName ?? '';
  const funder = o.funder || o.title;
  const about =
    profile.about || `${ws.name} works on ${causes || 'its cause'}${where ? ` in ${where}` : ''}.`;
  if (step === 0)
    return {
      subject: `${ws.name}: ${causes || 'our work'}${where ? ` in ${where}` : ''}`.slice(0, 120),
      body: `Dear ${funder} team,\n\n${about}\n\nWe have followed your support for ${causes || 'communities like ours'}, and we believe our work fits what you care about. Would you be open to a short call, or could you point us to the right way to apply?\n\nThank you for your time and for the work you make possible.\n\nWith gratitude,\n${signOff(ws, s)}`,
    };
  const last = step >= (s.maxFollowUps ?? 3);
  return {
    subject: null,
    body: last
      ? `Dear ${funder} team,\n\nThank you for the work you fund. We won’t write again about this, but if our work ever fits your plans, we would love to talk.\n\nWith gratitude,\n${signOff(ws, s)}`
      : `Dear ${funder} team,\n\nI know your inbox is full, so just a short note. ${about}\n\nIf it helps, we can send a one-page summary, or you could point us to the right person or programme.\n\nWarm regards,\n${signOff(ws, s)}`,
  };
}

/** Parse "SUBJECT: …\n\nbody". */
export function parseLetter(text) {
  const t = String(text ?? '').trim();
  const m = t.match(/^SUBJECT:\s*(.+)\n+([\s\S]+)$/i);
  if (!m) return { subject: null, body: t };
  return { subject: m[1].trim().slice(0, 200), body: m[2].trim() };
}

/** The next email for this funder (step 0 = first, 1.. = follow-ups). */
export async function writeLetter(ws, o, step, s) {
  const profile = await fundingProfile(ws);
  let letter = null;
  if (env.DEMO_MODE !== 'on') {
    const biz = await businessContext(ws, {}, `${o.title} ${o.summary ?? ''}`).catch(() => ({
      text: '',
    }));
    const text = await aiText(ws, {
      system: LETTER_SYSTEM,
      prompt: [
        step === 0
          ? 'Write the first email.'
          : FOLLOW_UP_BRIEF[step >= s.maxFollowUps ? 2 : step === 1 ? 0 : 1],
        `Organisation: ${ws.name}${profile.countryName ? `, ${profile.countryName}` : ''}.`,
        profile.causes.length
          ? `Causes: ${profile.causes.map((c) => CAUSES[c].label).join(', ')}.`
          : '',
        profile.about ? `In their own words: ${profile.about}` : '',
        biz.text,
        `Funder: ${o.funder || o.title}.`,
        o.kind === 'call' ? `The call: ${o.title}. ${o.summary ?? ''}` : '',
        o.how ? `How this funder usually gives: ${o.how}` : '',
        o.deadline ? `Deadline: ${new Date(o.deadline).toISOString().slice(0, 10)}.` : '',
        `Sign off with exactly these lines:\n${signOff(ws, s) || ws.name}`,
      ]
        .filter(Boolean)
        .join('\n'),
      maxTokens: 600,
    }).catch(() => null);
    if (text) letter = parseLetter(text);
  }
  if (!letter?.body) letter = templateLetter(ws, o, profile, step, s);
  const subject =
    step > 0
      ? null
      : (letter.subject || `${ws.name} and ${o.funder || 'your foundation'}`).slice(0, 200);
  return {
    subject,
    body: letter.body.slice(0, 6000),
    needsFacts: PLACEHOLDER_RE.test(`${subject ?? ''} ${letter.body}`),
  };
}

const OPT_OUT = `\n\n—\nIf you’d rather we didn’t write again, just reply “no thanks” and we won’t.`;

// ---------------------------------------------------------------- sending

async function find(ws, id) {
  const o = await scoped(db, ws.id).table('funding_opportunities').where({ public_id: id }).first();
  if (!o) throw new AppError('NOT_FOUND', 'Opportunity not found', 404);
  return o;
}

/** Send one email now and move the funder on to its next step. */
async function sendLetter(ws, o, s, { subject, body }) {
  const sender = await senderFor(ws, s);
  if (!sender)
    throw new AppError(
      'FUNDING_NO_SENDER',
      'Choose the address to send from (Write to funders)',
      422,
    );
  const { address, domain } = sender;
  const thread = o.thread_id
    ? await scoped(db, ws.id).table('email_threads').where({ id: o.thread_id }).first()
    : null;
  const em = await createOutgoing(ws, domain, address, {
    to: [{ address: o.contact_email, name: o.funder || null }],
    subject: thread ? reSubject(thread.subject) : subject || o.pending_subject || o.title,
    text: `${body}${OPT_OUT}`,
    thread,
    status: 'draft',
    aiGenerated: env.DEMO_MODE !== 'on',
  });
  try {
    await queueSend(ws, domain, em);
  } catch (err) {
    await db('email_messages').where({ id: em.id }).update({ status: 'failed' });
    const stop = err.code === 'EMAIL_SUPPRESSED' || err.code === 'EMAIL_LOOKS_LIKE_SPAM';
    await db('funding_opportunities')
      .where({ id: o.id })
      .update({
        outreach: stop ? 'stopped' : o.outreach,
        // A refusal for now (daily cap, paused domain): try again in a few hours.
        next_outreach_at: stop ? null : new Date(Date.now() + 4 * 3600_000),
        outreach_note: String(err.message).slice(0, 300),
      });
    throw err;
  }
  const step = Number(o.outreach_step) + 1;
  await db('funding_opportunities')
    .where({ id: o.id })
    .update({
      outreach: 'sent',
      outreach_step: step,
      thread_id: em.thread_id,
      last_outreach_at: new Date(),
      next_outreach_at: new Date(Date.now() + (s.gapDays ?? 10) * DAY),
      pending_subject: null,
      pending_body: null,
      outreach_note: null,
      status: o.status === 'found' ? 'preparing' : o.status,
      updated_at: new Date(),
    });
}

/** Why this one can't be written to automatically (null when it can). */
export function blockedReason(o) {
  if (CLOSED_STATUSES.includes(o.status))
    return 'It’s marked as submitted, won, not successful or dismissed.';
  if (o.invite_only)
    return 'This funder only funds by invitation or through partners, so an unsolicited email could hurt your chances. Build a relationship through their partners or events instead.';
  return null;
}

export const actionSchema = z.object({
  action: z.enum(['start', 'stop', 'approve', 'skip']),
  contactEmail: z.email().max(254).optional(),
  subject: z.string().trim().max(200).optional(),
  body: z.string().trim().max(6000).optional(),
});

/** Start / stop / approve (send the waiting email, with any edits) / skip (drop the waiting one). */
export async function outreachAction(ws, id, { action, contactEmail, subject, body }) {
  const o = await find(ws, id);
  if (!fundingAllowed(ws))
    throw new AppError('NOT_AVAILABLE', 'Funding Finder is for NGOs and charities.', 403);
  const s = await outreachSettings(ws);
  if (action === 'stop') {
    await db('funding_opportunities').where({ id: o.id }).update({
      outreach: 'stopped',
      next_outreach_at: null,
      pending_body: null,
      pending_subject: null,
    });
    return;
  }
  if (!s.enabled)
    throw new AppError('FUNDING_OUTREACH_OFF', 'Turn on “Write to funders” first', 409);
  const why = blockedReason(o);
  if (why && action === 'start' && !contactEmail) throw new AppError('FUNDING_NOT_NOW', why, 409);
  if (action === 'start') {
    const email = contactEmail?.toLowerCase() ?? o.contact_email;
    await db('funding_opportunities')
      .where({ id: o.id })
      .update({
        contact_email: email ?? null,
        contact_source: contactEmail ? 'you' : o.contact_source,
        outreach: email ? 'queued' : 'finding',
        outreach_step: 0,
        next_outreach_at: email ? new Date() : null,
        outreach_note: null,
      });
    if (!email)
      await enqueue(
        'growth.funding.contact',
        { oppId: o.id },
        {
          workspaceId: ws.id,
          queue: 'crawl',
          maxAttempts: 2,
          uniqueKey: `funding.contact:${o.id}`,
        },
      );
    else await enqueue('growth.funding.outreach', {}, { uniqueKey: 'growth.funding.outreach' });
    return;
  }
  if (o.outreach !== 'waiting_approval')
    throw new AppError('FUNDING_NOTHING_WAITING', 'No email is waiting for approval', 409);
  if (action === 'skip') {
    await db('funding_opportunities').where({ id: o.id }).update({
      outreach: 'stopped',
      next_outreach_at: null,
      pending_body: null,
      pending_subject: null,
    });
    return;
  }
  const finalBody = body ?? o.pending_body;
  if (PLACEHOLDER_RE.test(`${subject ?? o.pending_subject ?? ''} ${finalBody}`))
    throw new AppError(
      'FUNDING_PLACEHOLDERS',
      'Replace the [bracketed] parts with your real details before sending',
      422,
    );
  await sendLetter(ws, o, s, { subject: subject ?? o.pending_subject, body: finalBody });
}

// ---------------------------------------------------------------- the tick

const inHours = (tz, at) => {
  const p = zonedParts(at, tz || 'Africa/Lagos');
  return !['sat', 'sun'].includes(p.weekday) && p.hh >= 9 && p.hh < 17;
};

/**
 * Replies: a person writing back stops follow-ups and tells the owner. Out-of-office answers are ignored;
 * a bounce stops this funder (the address is suppressed by Business Email).
 */
async function checkReplies() {
  const rows = await db('funding_opportunities as f')
    .join('workspaces as w', 'w.id', 'f.workspace_id')
    .where('f.outreach', 'sent')
    .whereNotNull('f.thread_id')
    .whereExists(
      db('email_messages as m')
        .whereRaw('m.thread_id = f.thread_id')
        .where('m.direction', 'in')
        .whereRaw('m.created_at > f.last_outreach_at'),
    )
    .select('f.*', 'w.public_id as ws_public_id');
  let n = 0;
  for (const o of rows) {
    const msgs = await db('email_messages')
      .where({ thread_id: o.thread_id, direction: 'in' })
      .where('created_at', '>', o.last_outreach_at)
      .select('from_addr', 'from_name', 'subject', 'text');
    const kinds = msgs.map(
      (m) =>
        classifyInbound({
          from: { address: m.from_addr, name: m.from_name },
          subject: m.subject,
          text: m.text,
          headers: {},
        }).kind,
    );
    if (kinds.includes('human')) {
      n += 1;
      await db('funding_opportunities')
        .where({ id: o.id })
        .update({ outreach: 'replied', next_outreach_at: null, updated_at: new Date() });
      await notifyWorkspace(o.workspace_id, ['owner', 'admin'], {
        type: 'funding_outreach',
        title: `${o.funder || o.title} replied`,
        body: 'Follow-ups have stopped. Read their reply in Business Email.',
        link: `/app/w/${o.ws_public_id}/growth?tab=funding`,
      }).catch(() => null);
    } else if (kinds.includes('bounce')) {
      await db('funding_opportunities')
        .where({ id: o.id })
        .update({
          outreach: 'stopped',
          next_outreach_at: null,
          outreach_note: `${o.contact_email} bounced. Type another address from their website, or use their contact form.`,
        });
    }
  }
  return n;
}

/** Workspaces that turned on autoStart: queue funders not yet approached (within the daily cap). */
async function autoStart(ws, s) {
  if (!s.autoStart) return;
  const busy = await scoped(db, ws.id)
    .table('funding_opportunities')
    .whereIn('outreach', ['finding', 'queued'])
    .count({ n: '*' })
    .first();
  const room = s.dailyCap - Number(busy?.n ?? 0);
  if (room <= 0) return;
  const fresh = await scoped(db, ws.id)
    .table('funding_opportunities')
    .where({ outreach: 'none', invite_only: false })
    .whereIn('status', ['found', 'preparing'])
    .whereNotNull('url')
    .orderBy('score', 'desc')
    .limit(room);
  for (const o of fresh) {
    await db('funding_opportunities').where({ id: o.id }).update({ outreach: 'finding' });
    await enqueue(
      'growth.funding.contact',
      { oppId: o.id },
      { workspaceId: ws.id, queue: 'crawl', maxAttempts: 2, uniqueKey: `funding.contact:${o.id}` },
    );
  }
}

async function sentToday(wsId, now) {
  const r = await db('funding_opportunities')
    .where({ workspace_id: wsId })
    .where('last_outreach_at', '>', new Date(now.getTime() - DAY))
    .count({ n: '*' })
    .first();
  return Number(r?.n ?? 0);
}

export async function runOutreach(now = new Date(), { ignoreHours = false } = {}) {
  const replied = await checkReplies();
  const wss = await db('workspaces').where({ industry: 'ngo' }).whereNull('deleted_at');
  let sent = 0;
  let waiting = 0;
  for (const ws of wss) {
    const s = await outreachSettings(ws);
    if (!s.enabled) continue;
    await autoStart(ws, s);
    const due = await scoped(db, ws.id)
      .table('funding_opportunities')
      .whereIn('outreach', ['queued', 'sent'])
      .where('next_outreach_at', '<=', now)
      .orderBy('next_outreach_at')
      .limit(20);
    for (const o of due) {
      if (CLOSED_STATUSES.includes(o.status)) {
        await db('funding_opportunities')
          .where({ id: o.id })
          .update({ outreach: 'finished', next_outreach_at: null });
        continue;
      }
      if (o.outreach === 'sent' && (!s.followUps || o.outreach_step > s.maxFollowUps)) {
        await db('funding_opportunities')
          .where({ id: o.id })
          .update({ outreach: 'finished', next_outreach_at: null });
        continue;
      }
      if (!o.contact_email) continue;
      if (!ignoreHours && !inHours(ws.timezone, now)) continue;
      if ((await sentToday(ws.id, now)) >= s.dailyCap) break;
      const letter = await writeLetter(ws, o, Number(o.outreach_step), s);
      if (s.autopilot && !letter.needsFacts) {
        try {
          await sendLetter(ws, o, s, letter);
          sent += 1;
        } catch (err) {
          logger.warn({ err: err.message, oppId: o.id }, 'funding outreach send failed');
        }
        continue;
      }
      await db('funding_opportunities')
        .where({ id: o.id })
        .update({
          outreach: 'waiting_approval',
          pending_subject: letter.subject,
          pending_body: letter.body,
          next_outreach_at: null,
          outreach_note: letter.needsFacts
            ? 'Fill in the [bracketed] parts with your real details, then send.'
            : null,
        });
      waiting += 1;
      await notifyWorkspace(ws.id, ['owner', 'admin'], {
        type: 'funding_outreach',
        title: `An email to ${o.funder || o.title} is ready for you`,
        body: 'Read it, change anything you like, and send it.',
        link: `/app/w/${ws.public_id}/growth?tab=funding`,
      }).catch(() => null);
    }
  }
  return { replied, sent, waiting };
}

registerJob('growth.funding.outreach', async () => runOutreach());
registerJob('growth.funding.contact', async ({ oppId }) => findContact(oppId));
