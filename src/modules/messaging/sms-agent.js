/**
 * SMS sending agent (D-214): one message to a very large list (millions of numbers), sent in batches over
 * hours or days and tracked number by number. Yearly Growth and Pro plans (limit `sms_blast_numbers`).
 *
 * - Lists come in pieces from the browser (`addNumbers`, ~50k lines a request) or from Contacts who agreed
 *   to marketing texts (`addContacts`). Each number is a light row in `sms_blast_recipients`.
 * - Every minute (`sms.blasts.tick`) each running send gets one batch (`sms.blast.batch`) sized by its
 *   pace: the pace the business picked, or what it takes to finish by `finish_by`, inside local sending
 *   hours (08:00-20:00 by default). The agent halves the pace when many texts fail, pauses the send when
 *   most fail, waits (and resumes by itself) when SMS credits run out, and skips numbers that replied STOP
 *   or are on the do-not-contact list at the moment of sending.
 * - Delivery receipts update the rows (`recordReceipt`, called from the inbound status pipeline).
 * - The AI rewrites the message to be clear and cheap to send (`improveMessage`).
 */
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import { normalizePhone } from '../../lib/phone.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { getSetting } from '../platform/settings.service.js';
import { effectiveLimits } from '../billing/limits.js';
import { limitError } from '../../lib/planLimits.js';
import { bump, counter, monthKey } from '../ai/metering.js';
import { smsSegments } from '../campaigns/personalize.js';
import { zonedParts, zonedToUtc, addDays } from '../bookings/time.js';

export const METRIC = 'sms_blast_numbers';
export const MAX_PER_BLAST = 5_000_000;
export const MAX_LINES = 60_000; // per upload request
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const OPEN = ['running', 'waiting_credits'];

export const settings = () => getSetting('smsBlasts');

// ---------------------------------------------------------------- plan

/** Whether this workspace may use the agent, and how many numbers it has left this month. */
export async function allowance(ws) {
  const { limits, name } = await effectiveLimits(ws);
  const raw = limits[METRIC];
  const limit = raw == null || raw === '' ? null : Number(raw);
  const used = await counter(ws.id, monthKey(), METRIC);
  return {
    included: limit !== 0 && raw !== undefined,
    plan: name,
    limit,
    used,
    left: limit == null ? null : Math.max(0, limit - used),
  };
}

const notIncluded = () =>
  new AppError(
    'PLAN_LIMIT',
    'The SMS sending agent comes with the yearly Growth and Pro plans. Switch to yearly billing on Growth or Pro to use it.',
    402,
    { cta: ['upgrade'], details: { limit: METRIC, max: 0, current: 0 } },
  );

async function assertIncluded(ws) {
  const a = await allowance(ws);
  if (!a.included) throw notIncluded();
  return a;
}

// ---------------------------------------------------------------- text

/** The text one person gets: their name in, and the opt-out line when switched on. */
export function textFor(blast, name, cfg) {
  const first = String(name ?? '').split(/\s+/)[0] || '';
  let t = String(blast.message)
    .replace(/\{\s*(first_?name|name)\s*\}/gi, first)
    .replace(/[ \t]+([,.!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  const optOut = cfg?.optOutText || 'Reply STOP to opt out.';
  if (blast.opt_out_line && !/\bSTOP\b/.test(t)) t = `${t} ${optOut}`;
  return t;
}

/** Characters that make a text cost more (outside the GSM alphabet), e.g. ₦, emoji, curly quotes. */
export function costlyChars(text) {
  const out = new Set();
  for (const ch of String(text ?? '')) if (!isGsm(ch)) out.add(ch);
  return [...out];
}
const isGsm = (ch) =>
  /^[\n\r @£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ!"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà^{}\\[~\]|€]$/.test(
    ch,
  );

/** Swap costly characters for plain ones where the meaning stays (₦5,000 → N5,000, “ ” → "). */
export function plainText(text) {
  return String(text ?? '')
    .replace(/₦/g, 'N')
    .replace(/[“”„]/g, '"')
    .replace(/[‘’‚]/g, "'")
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/\u{FE0F}|\u{200D}/gu, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

const SPAMMY =
  /\b(free money|act now|100% free|winner|congratulations you|click here now|urgent!!)\b/i;

/** Things worth fixing before a big send. */
export function messageWarnings(text) {
  const w = [];
  const s = String(text ?? '');
  const costly = costlyChars(s);
  if (costly.length)
    w.push(
      `These characters make every text cost more (70 characters a page instead of 160): ${costly.join(' ')}`,
    );
  if (smsSegments(s) > 2)
    w.push('Long texts cost a page per 153 characters. Most big sends fit in one page (160).');
  const letters = s.replace(/[^A-Za-z]/g, '');
  if (letters.length > 20 && letters === letters.toUpperCase())
    w.push('ALL CAPITALS reads as shouting and networks often filter it.');
  if (SPAMMY.test(s) || /!{3,}/.test(s))
    w.push('Phrases like "act now" or "!!!" look like spam to networks and people.');
  if (!/\b(https?:\/\/|www\.|call|reply|visit|order|book|whatsapp|dial)/i.test(s))
    w.push('Tell people what to do next (a link, a number to call, or what to reply).');
  return w;
}

const IMPROVE_SYSTEM = `You rewrite marketing SMS for small businesses in Nigeria and elsewhere.
Rules:
- Keep every fact exactly: prices, dates, names, links, phone numbers, codes. Never invent any.
- One page if at all possible: at most 150 characters. Plain GSM characters only: no emoji, no curly quotes, write N for naira.
- Lead with the benefit, then one clear next step (the link, number or reply word already given).
- Friendly and specific. No ALL CAPS, no "!!!", no "act now".
- Do not add "Reply STOP": it is added automatically.
- {name} may be kept where it is: it becomes the person's first name.
Return exactly three versions, one per line, nothing else.`;

/** Three better versions of the message (AI), or a tidied plain version without AI. */
export async function improveMessage(ws, { message, goal = '' }) {
  const plain = plainText(message);
  const suggestions = [];
  try {
    const { aiText } = await import('../toolkit/ai.js');
    const out = await aiText(ws, {
      system: IMPROVE_SYSTEM,
      prompt: `Business: ${ws.name}\n${goal ? `Goal: ${goal}\n` : ''}Message:\n${message}`,
      maxTokens: 400,
    });
    for (const line of String(out ?? '').split(/\n+/)) {
      const t = plainText(line.replace(/^\s*(\d+[.)]|[-*•])\s*/, '').replace(/^"|"$/g, ''));
      if (t.length >= 10 && !suggestions.includes(t)) suggestions.push(t);
    }
  } catch (err) {
    logger.warn({ err: err.message }, 'sms improve failed');
  }
  if (!suggestions.length && plain !== String(message).trim()) suggestions.push(plain);
  return {
    ai: suggestions.length > 0 && suggestions[0] !== plain,
    suggestions: suggestions.slice(0, 3).map((text) => ({
      text,
      pages: smsSegments(text),
      length: text.length,
      warnings: messageWarnings(text),
    })),
  };
}

// ---------------------------------------------------------------- lists

/** "phone[,name]" lines (CSV/TSV, header row optional) → unique valid numbers. */
export function parseNumbers(text, country = 'NG') {
  const people = new Map();
  let invalid = 0;
  const lines = String(text ?? '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue;
    const cells = line.split(/[,;\t|]/).map((c) => c.trim().replace(/^"|"$/g, ''));
    let phone = null;
    let name = null;
    for (const c of cells) {
      if (!phone && /^\+?[\d\s()-]{7,20}$/.test(c)) phone = normalizePhone(c, country);
      else if (!name && /[A-Za-z]/.test(c) && c.length <= 80) name = c;
    }
    if (phone) {
      if (!people.has(phone)) people.set(phone, name);
    } else if (i > 0 || !/phone|number|mobile|msisdn|name/i.test(line)) invalid += 1; // a header row isn't an error
  }
  return { people, invalid };
}

async function loadBlast(ws, publicId, { forUpdate = false } = {}) {
  const q = db('sms_blasts').where({ workspace_id: ws.id, public_id: publicId });
  const b = await (forUpdate ? q.forUpdate().first() : q.first());
  if (!b) throw new AppError('NOT_FOUND', 'Send not found', 404);
  return b;
}

const assertDraft = (b) => {
  if (b.status !== 'draft' && b.status !== 'paused')
    throw new AppError('BAD_STATUS', 'Pause the send before changing it.', 409);
};

async function recount(blast) {
  const r = await db('sms_blast_recipients')
    .where({ blast_id: blast.id })
    .count({ n: '*' })
    .first();
  const total = Number(r.n);
  await db('sms_blasts').where({ id: blast.id }).update({ total });
  return total;
}

async function insertPeople(ws, blast, entries) {
  let added = 0;
  for (let i = 0; i < entries.length; i += 2000) {
    const chunk = entries.slice(i, i + 2000);
    const placeholders = chunk.map(() => '(?,?,?,?)').join(',');
    const values = chunk.flatMap(([phone, name]) => [
      blast.id,
      ws.id,
      phone,
      name ? String(name).slice(0, 80) : null,
    ]);
    const [r] = await db.raw(
      `INSERT IGNORE INTO sms_blast_recipients (blast_id, workspace_id, phone, name) VALUES ${placeholders}`,
      values,
    );
    added += Number(r?.affectedRows ?? 0);
  }
  return added;
}

/** Add one piece of an uploaded list. Returns { added, duplicates, invalid, total }. */
export async function addNumbers(ws, publicId, text) {
  const blast = await loadBlast(ws, publicId);
  assertDraft(blast);
  const { people, invalid } = parseNumbers(text, ws.country || 'NG');
  if (people.size > MAX_LINES)
    throw new AppError(
      'TOO_MANY',
      `Send at most ${MAX_LINES.toLocaleString('en')} lines at a time`,
      413,
    );
  if (blast.total + people.size > MAX_PER_BLAST)
    throw new AppError(
      'TOO_MANY',
      `One send can have up to ${MAX_PER_BLAST.toLocaleString('en')} numbers. Split the list into two sends.`,
      422,
    );
  const added = await insertPeople(ws, blast, [...people]);
  const total = await recount(blast);
  return { added, duplicates: people.size - added, invalid, total };
}

/** Add contacts (a tag, or everyone) whose latest marketing consent for SMS is "granted". */
export async function addContacts(ws, publicId, { tagId = null } = {}) {
  const blast = await loadBlast(ws, publicId);
  assertDraft(blast);
  let tagFilter = '';
  const bindings = [blast.id, ws.id, ws.id];
  if (tagId) {
    const tag = await db('tags').where({ workspace_id: ws.id, public_id: tagId }).first('id');
    if (!tag) throw new AppError('NOT_FOUND', 'Tag not found', 404);
    tagFilter =
      'AND EXISTS (SELECT 1 FROM contact_tags ct WHERE ct.contact_id = c.id AND ct.tag_id = ?)';
    bindings.push(tag.id);
  }
  const before = blast.total;
  await db.raw(
    `INSERT IGNORE INTO sms_blast_recipients (blast_id, workspace_id, phone, name)
     SELECT ?, ?, c.phone_e164, LEFT(c.name, 80) FROM contacts c
     WHERE c.workspace_id = ? AND c.deleted_at IS NULL AND c.phone_e164 IS NOT NULL ${tagFilter}
       AND (SELECT cs.status FROM consents cs WHERE cs.workspace_id = c.workspace_id AND cs.contact_id = c.id
            AND cs.purpose = 'marketing' AND cs.channel IN ('sms', 'all') ORDER BY cs.id DESC LIMIT 1) = 'granted'
     LIMIT ${MAX_PER_BLAST}`,
    bindings,
  );
  const total = await recount(blast);
  return { added: total - before, total };
}

export async function clearNumbers(ws, publicId) {
  const blast = await loadBlast(ws, publicId);
  if (blast.status !== 'draft')
    throw new AppError('BAD_STATUS', 'Only a send that hasn’t started can be emptied.', 409);
  while ((await db('sms_blast_recipients').where({ blast_id: blast.id }).limit(20000).del()) > 0) {
    /* deleting in pieces keeps each statement short */
  }
  await recount(blast);
}

// ---------------------------------------------------------------- create / edit

async function smsChannel(ws, channelId) {
  const q = db('channels').where({ workspace_id: ws.id, type: 'sms', status: 'active' });
  const ch = channelId
    ? await q.clone().where({ public_id: channelId }).first()
    : await q.clone().orderBy('id').first();
  if (!ch)
    throw new AppError('NO_CHANNEL', 'Connect SMS first (Channels → SMS).', 409, {
      cta: { label: 'Connect SMS', href: 'channels' },
    });
  return ch;
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export async function createBlast(ws, input, userId) {
  await assertIncluded(ws);
  const cfg = await settings();
  const ch = await smsChannel(ws, input.channelId);
  const publicId = newPublicId();
  await db('sms_blasts').insert({
    workspace_id: ws.id,
    public_id: publicId,
    channel_id: ch.id,
    name: (input.name?.trim() || `SMS send ${new Date().toISOString().slice(0, 10)}`).slice(0, 160),
    message: input.message ?? '',
    opt_out_line: input.optOutLine ?? true,
    per_minute: clampPace(input.perMinute ?? 120, cfg),
    finish_by: input.finishBy ? new Date(input.finishBy) : null,
    window_start: cfg.window?.start ?? '08:00',
    window_end: cfg.window?.end ?? '20:00',
    log: JSON.stringify([]),
    created_by: userId ?? null,
  });
  return loadBlast(ws, publicId);
}

const clampPace = (n, cfg) =>
  Math.max(
    Number(cfg.minPerMinute ?? 10),
    Math.min(Number(cfg.maxPerMinute ?? 600), Math.round(Number(n) || 0)),
  );

export async function updateBlast(ws, publicId, patch) {
  const blast = await loadBlast(ws, publicId);
  assertDraft(blast);
  const cfg = await settings();
  const next = {};
  if (patch.name !== undefined) next.name = String(patch.name).trim().slice(0, 160) || blast.name;
  if (patch.message !== undefined) next.message = patch.message;
  if (patch.optOutLine !== undefined) next.opt_out_line = patch.optOutLine;
  if (patch.perMinute !== undefined) next.per_minute = clampPace(patch.perMinute, cfg);
  if (patch.finishBy !== undefined)
    next.finish_by = patch.finishBy ? new Date(patch.finishBy) : null;
  if (patch.channelId !== undefined) next.channel_id = (await smsChannel(ws, patch.channelId)).id;
  for (const k of ['windowStart', 'windowEnd'])
    if (patch[k] !== undefined) {
      if (!TIME.test(patch[k])) throw new AppError('VALIDATION_FAILED', 'Use HH:MM times', 422);
      next[k === 'windowStart' ? 'window_start' : 'window_end'] = patch[k];
    }
  const ws0 = next.window_start ?? blast.window_start;
  const we0 = next.window_end ?? blast.window_end;
  if (ws0 >= we0)
    throw new AppError('VALIDATION_FAILED', 'The sending hours must end after they start', 422, {
      details: { fields: { windowEnd: 'Pick a later time' } },
    });
  if (Object.keys(next).length) await db('sms_blasts').where({ id: blast.id }).update(next);
  return loadBlast(ws, publicId);
}

export async function deleteBlast(ws, publicId) {
  const blast = await loadBlast(ws, publicId);
  if (OPEN.includes(blast.status))
    throw new AppError('BAD_STATUS', 'Pause or stop the send first.', 409);
  await clearNumbersForce(blast);
  await db('sms_blasts').where({ id: blast.id }).del();
}
async function clearNumbersForce(blast) {
  while ((await db('sms_blast_recipients').where({ blast_id: blast.id }).limit(20000).del()) > 0) {
    /* in pieces */
  }
}

// ---------------------------------------------------------------- time

const tzOf = (ws) => ws.timezone || 'Africa/Lagos';
const inWindow = (blast, ws, now) => {
  const t = zonedParts(now, tzOf(ws)).time;
  return t >= blast.window_start && t < blast.window_end;
};
const windowMinutes = (b) => {
  const [a, c] = [b.window_start, b.window_end].map((t) => t.split(':').map(Number));
  return c[0] * 60 + c[1] - (a[0] * 60 + a[1]);
};

/** Sending minutes left between now and `until` inside the daily window. */
export function minutesBetween(blast, ws, now, until) {
  const tz = tzOf(ws);
  let total = 0;
  let day = zonedParts(now, tz).date;
  for (let i = 0; i < 400; i++) {
    const from = zonedToUtc(day, blast.window_start, tz);
    const to = zonedToUtc(day, blast.window_end, tz);
    const a = Math.max(from.getTime(), now.getTime());
    const b = Math.min(to.getTime(), until.getTime());
    if (b > a) total += (b - a) / 60000;
    if (from.getTime() > until.getTime()) break;
    day = addDays(day, 1);
  }
  return total;
}

/** The next time the window opens (for "waiting until 08:00"). */
function nextOpen(blast, ws, now) {
  const tz = tzOf(ws);
  const today = zonedParts(now, tz).date;
  const open = zonedToUtc(today, blast.window_start, tz);
  return open > now ? open : zonedToUtc(addDays(today, 1), blast.window_start, tz);
}

/** The agent's pace now (texts a minute). */
export function paceFor(blast, ws, cfg, remaining, now = new Date()) {
  let target = blast.per_minute;
  if (blast.finish_by) {
    const mins = minutesBetween(blast, ws, now, new Date(blast.finish_by));
    target = mins > 0 ? Math.ceil(remaining / mins) : Number(cfg.maxPerMinute ?? 600);
  }
  const cap = blast.current_per_minute ?? Number(cfg.maxPerMinute ?? 600);
  return clampPace(Math.min(target, cap), cfg);
}

/** Estimated finish at a pace, counting only sending hours. */
export function estimateFinish(blast, ws, remaining, pace, now = new Date()) {
  if (!remaining) return now;
  let need = remaining / Math.max(1, pace);
  const tz = tzOf(ws);
  let day = zonedParts(now, tz).date;
  for (let i = 0; i < 3650; i++) {
    const from = zonedToUtc(day, blast.window_start, tz);
    const to = zonedToUtc(day, blast.window_end, tz);
    const a = Math.max(from.getTime(), now.getTime());
    const avail = Math.max(0, (to.getTime() - a) / 60000);
    if (avail >= need) return new Date(a + need * 60000);
    need -= avail;
    day = addDays(day, 1);
  }
  return null;
}

// ---------------------------------------------------------------- stats

export async function statsOf(blast) {
  const rows = await db('sms_blast_recipients')
    .where({ blast_id: blast.id })
    .groupBy('status')
    .select('status')
    .count({ n: '*' });
  const s = { pending: 0, sending: 0, sent: 0, delivered: 0, failed: 0, skipped: 0 };
  for (const r of rows) s[r.status] = Number(r.n);
  const done = s.sent + s.delivered + s.failed + s.skipped;
  return {
    ...s,
    total: Object.values(s).reduce((a, b) => a + b, 0),
    done,
    reached: s.sent + s.delivered,
  };
}

function addLog(blast, text, kind = 'info') {
  const log = json(blast.log) ?? [];
  log.push({ at: new Date().toISOString(), text, kind });
  blast.log = JSON.stringify(log.slice(-60));
  return db('sms_blasts').where({ id: blast.id }).update({ log: blast.log });
}

async function tellOwner(blast, title, body) {
  const ws = await db('workspaces').where({ id: blast.workspace_id }).first('id', 'public_id');
  const { notifyWorkspace } = await import('../notifications/service.js');
  await notifyWorkspace(ws.id, ['owner', 'admin'], {
    type: 'sms_agent',
    title,
    body,
    link: `/app/w/${ws.public_id}/campaigns/sms-agent/${blast.public_id}`,
  }).catch((err) => logger.warn({ err: err.message }, 'sms agent notice failed'));
}

// ---------------------------------------------------------------- check / test / start

const isPlatform = (ch) => ch?.provider === 'platform_sms';
const SAMPLE_NAME = 'Oluwaseun';

/** Everything worth knowing before pressing Start. */
export async function preflight(ws, publicId, now = new Date()) {
  const blast = await loadBlast(ws, publicId);
  const cfg = await settings();
  const ch = blast.channel_id ? await db('channels').where({ id: blast.channel_id }).first() : null;
  const stats = await statsOf(blast);
  const sample = textFor(blast, SAMPLE_NAME, cfg);
  const pages = smsSegments(sample);
  const remaining = stats.pending + stats.sending;
  const optedOut = await countOptedOut(ws, blast);
  const pace = paceFor(blast, ws, cfg, remaining, now);
  const a = await allowance(ws);
  let credits = null;
  if (isPlatform(ch)) {
    const { smsUsage } = await import('./platform-sms.js');
    const u = await smsUsage(ws);
    const have = u.limit == null ? null : u.left + u.credits;
    const need = remaining * pages;
    credits = {
      need,
      have,
      enough: have == null || have >= need,
      short: have == null ? 0 : Math.max(0, need - have),
    };
  }
  const problems = [];
  if (!blast.message.trim()) problems.push('Write the message.');
  if (!remaining) problems.push('Add the numbers to send to.');
  if (!ch || ch.status !== 'active') problems.push('Connect an SMS channel (Channels → SMS).');
  if (!a.included) problems.push('Needs a yearly Growth or Pro plan.');
  else if (a.left != null && blast.status === 'draft' && stats.total > a.left)
    problems.push(
      `Your plan has ${a.left.toLocaleString('en')} numbers left this month; this list has ${stats.total.toLocaleString('en')}.`,
    );
  return {
    sample,
    pages,
    length: sample.length,
    warnings: messageWarnings(sample),
    numbers: stats.total,
    remaining,
    optedOut,
    totalPages: remaining * pages,
    pace,
    finishEstimate: estimateFinish(blast, ws, Math.max(0, remaining - optedOut), pace, now),
    windowMinutes: windowMinutes(blast),
    credits,
    allowance: a,
    problems,
    ready: problems.length === 0 && (credits?.enough ?? true),
  };
}

async function countOptedOut(ws, blast) {
  const [r1] = await db.raw(
    `SELECT COUNT(*) AS n FROM sms_blast_recipients r
     WHERE r.blast_id = ? AND r.status = 'pending' AND (
       EXISTS (SELECT 1 FROM dnc_entries d WHERE d.workspace_id = ? AND d.value = r.phone)
       OR EXISTS (SELECT 1 FROM contact_channels cc WHERE cc.workspace_id = ? AND cc.address = r.phone
                  AND cc.opted_out_at IS NOT NULL))`,
    [blast.id, ws.id, ws.id],
  );
  return Number(r1?.[0]?.n ?? 0);
}

async function driverFor(ch) {
  const { channelDriver } = await import('../../adapters/channels/index.js');
  return channelDriver(ch);
}

/** Send the message to one phone (the owner's) to see it as people will. */
export async function testSend(ws, publicId, phone) {
  const blast = await loadBlast(ws, publicId);
  const cfg = await settings();
  const to = normalizePhone(phone, ws.country || 'NG');
  if (!to)
    throw new AppError('VALIDATION_FAILED', 'Enter a valid phone number', 422, {
      details: { fields: { phone: 'Enter a valid phone number' } },
    });
  const ch = await db('channels').where({ id: blast.channel_id }).first();
  if (!ch || ch.status !== 'active') throw new AppError('NO_CHANNEL', 'Connect SMS first.', 409);
  const text = textFor(blast, SAMPLE_NAME, cfg);
  if (isPlatform(ch)) await (await import('./platform-sms.js')).assertSmsQuota(ch, text);
  try {
    await (await driverFor(ch)).send({ to, text });
  } catch (err) {
    throw new AppError('SEND_FAILED', `The SMS provider refused the test: ${err.message}`, 502);
  }
  if (isPlatform(ch))
    await (await import('./platform-sms.js')).countSmsPages(ch, smsSegments(text));
  return { to, text };
}

export async function startBlast(ws, publicId, { consent }, now = new Date()) {
  if (!consent)
    throw new AppError(
      'VALIDATION_FAILED',
      'Please confirm these people agreed to get texts',
      422,
      {
        details: { fields: { consent: 'Only text people who agreed to hear from you' } },
      },
    );
  const blast = await loadBlast(ws, publicId);
  if (blast.status !== 'draft' && blast.status !== 'paused')
    throw new AppError('BAD_STATUS', 'This send has already started.', 409);
  const check = await preflight(ws, publicId, now);
  const blocking = check.problems.filter((p) => !p.startsWith('Your plan has'));
  if (blocking.length)
    throw new AppError('NOT_READY', blocking[0], 422, { details: { problems: blocking } });
  const a = check.allowance;
  const first = blast.status === 'draft';
  if (first && a.left != null && check.numbers > a.left)
    throw limitError(a.plan, METRIC, a.limit, a.used);
  const cfg = await settings();
  await db('sms_blasts')
    .where({ id: blast.id })
    .update({
      status: 'running',
      pause_reason: null,
      consent_confirmed: true,
      started_at: blast.started_at ?? now,
      current_per_minute: blast.current_per_minute ?? Number(cfg.maxPerMinute ?? 600),
      busy_until: null,
    });
  // The plan counts numbers when a send first starts (resuming doesn't count them again).
  if (first) await bump(ws.id, monthKey(now), METRIC, check.numbers);
  await addLog(
    blast,
    first
      ? `Started: ${check.remaining.toLocaleString('en')} numbers at up to ${check.pace}/min between ${blast.window_start} and ${blast.window_end}.`
      : 'Resumed.',
  );
  await enqueue('sms.blasts.tick', { blastId: blast.id }, { workspaceId: ws.id });
  return loadBlast(ws, publicId);
}

export async function blastAction(ws, publicId, action) {
  const blast = await loadBlast(ws, publicId);
  if (action === 'pause') {
    if (!OPEN.includes(blast.status))
      throw new AppError('BAD_STATUS', 'This send isn’t running.', 409);
    await db('sms_blasts')
      .where({ id: blast.id })
      .update({ status: 'paused', pause_reason: 'Paused by you' });
    await addLog(blast, 'Paused by you.');
  } else if (action === 'resume') {
    if (blast.status !== 'paused') throw new AppError('BAD_STATUS', 'This send isn’t paused.', 409);
    return startBlast(ws, publicId, { consent: true });
  } else if (action === 'cancel') {
    if (['finished', 'cancelled'].includes(blast.status))
      throw new AppError('BAD_STATUS', 'This send has already ended.', 409);
    await db('sms_blasts')
      .where({ id: blast.id })
      .update({ status: 'cancelled', finished_at: new Date(), pause_reason: null });
    await addLog(blast, 'Stopped by you. Numbers not reached yet won’t get the text.');
  }
  return loadBlast(ws, publicId);
}

// ---------------------------------------------------------------- the agent

/** Every minute: give each running send its next batch (one at a time per send). */
export async function tick(now = new Date(), { blastId = null } = {}) {
  const q = db('sms_blasts').whereIn('status', OPEN);
  if (blastId) q.where({ id: blastId });
  const blasts = await q.select('id', 'workspace_id', 'busy_until');
  let queued = 0;
  for (const b of blasts) {
    if (b.busy_until && new Date(b.busy_until) > now) continue;
    const n = await db('sms_blasts')
      .where({ id: b.id })
      .where((w) => w.whereNull('busy_until').orWhere('busy_until', '<=', now))
      .update({ busy_until: new Date(now.getTime() + 5 * 60_000) });
    if (!n) continue;
    await enqueue('sms.blast.batch', { blastId: b.id }, { workspaceId: b.workspace_id });
    queued += 1;
  }
  return queued;
}

/** Texts interrupted by a crash mid-send: we can't know if they went, so they aren't sent twice. */
async function settleStuck(blast, now) {
  await db('sms_blast_recipients')
    .where({ blast_id: blast.id, status: 'sending' })
    .where('sent_at', '<', new Date(now.getTime() - 10 * 60_000))
    .update({ status: 'failed', error: 'Interrupted: not confirmed' });
}

async function pool(items, size, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) {
      const item = items[i++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}

const temporary = (err) =>
  !err.permanent &&
  /timeout|timed out|ECONN|ENOTFOUND|EAI_AGAIN|429|50[0-4]|rate/i.test(String(err.message));

/** One batch of one send. Returns what happened (tests use it). */
export async function runBatch(blastId, now = new Date()) {
  const blast = await db('sms_blasts').where({ id: blastId }).first();
  const release = () => db('sms_blasts').where({ id: blastId }).update({ busy_until: null });
  if (!blast || !OPEN.includes(blast.status)) return { skipped: 'not running' };
  try {
    const ws = await db('workspaces').where({ id: blast.workspace_id }).first();
    const cfg = await settings();
    if (cfg.enabled === false) return { skipped: 'switched off' };
    const ch = blast.channel_id
      ? await db('channels').where({ id: blast.channel_id }).first()
      : null;
    if (!ch || ch.status !== 'active') {
      await pause(blast, 'The SMS channel is disconnected. Reconnect it, then resume.');
      return { paused: 'channel' };
    }
    await settleStuck(blast, now);
    if (!inWindow(blast, ws, now))
      return { skipped: 'outside sending hours', opensAt: nextOpen(blast, ws, now) };

    const stats = await statsOf(blast);
    if (!stats.pending) return finish(blast, ws, stats);
    let size = paceFor(blast, ws, cfg, stats.pending, now);
    const pages = smsSegments(textFor(blast, 'Abcdefghijkl', cfg));

    // Platform SMS: the month's allowance, then credits. None left → wait for a top-up.
    if (isPlatform(ch)) {
      const { smsUsage } = await import('./platform-sms.js');
      const u = await smsUsage(ws);
      if (u.limit != null) {
        const can = Math.floor((u.left + u.credits) / pages);
        if (can < 1) {
          if (blast.status !== 'waiting_credits') {
            await db('sms_blasts')
              .where({ id: blast.id })
              .update({ status: 'waiting_credits', pause_reason: 'Out of SMS credits' });
            await addLog(
              blast,
              'Out of SMS credits: waiting. Buy credits and sending continues by itself.',
              'warn',
            );
            await tellOwner(
              blast,
              `“${blast.name}” is waiting for SMS credits`,
              `${stats.pending.toLocaleString('en')} texts are still to go. Buy SMS credits (Campaigns → Bulk SMS) and the agent carries on by itself.`,
            );
          }
          return { waiting: 'credits' };
        }
        size = Math.min(size, can);
      }
    }
    if (blast.status === 'waiting_credits') {
      await db('sms_blasts')
        .where({ id: blast.id })
        .update({ status: 'running', pause_reason: null });
      blast.status = 'running';
      await addLog(blast, 'Credits found: sending again.');
    }

    // Claim the next numbers.
    const rows = await db('sms_blast_recipients')
      .where({ blast_id: blast.id, status: 'pending' })
      .orderBy('id')
      .limit(size)
      .select('id', 'phone', 'name', 'attempts');
    if (!rows.length) return finish(blast, ws, stats);
    const ids = rows.map((r) => r.id);
    await db('sms_blast_recipients')
      .whereIn('id', ids)
      .where({ status: 'pending' })
      .update({ status: 'sending', sent_at: now });

    // Who said no since the list was made: STOP replies and the do-not-contact list.
    const phones = rows.map((r) => r.phone);
    const blocked = new Set([
      ...(await db('dnc_entries')
        .where({ workspace_id: ws.id })
        .whereIn('value', phones)
        .pluck('value')),
      ...(await db('contact_channels')
        .where({ workspace_id: ws.id })
        .whereIn('address', phones)
        .whereNotNull('opted_out_at')
        .pluck('address')),
    ]);
    const skip = rows.filter((r) => blocked.has(r.phone));
    if (skip.length)
      await db('sms_blast_recipients')
        .whereIn(
          'id',
          skip.map((r) => r.id),
        )
        .update({ status: 'skipped', error: 'Opted out' });

    const driver = await driverFor(ch);
    const toSend = rows.filter((r) => !blocked.has(r.phone));
    const result = { sent: 0, failed: 0, retry: 0, skipped: skip.length, errors: {} };
    let sentPages = 0;
    await pool(toSend, Number(cfg.concurrency ?? 8), async (r) => {
      const text = textFor(blast, r.name, cfg);
      try {
        const out = await driver.send({ to: r.phone, text });
        result.sent += 1;
        sentPages += smsSegments(text);
        await db('sms_blast_recipients')
          .where({ id: r.id })
          .update({
            status: 'sent',
            external_id: out?.externalId ? String(out.externalId).slice(0, 120) : null,
            attempts: r.attempts + 1,
            sent_at: new Date(),
            error: null,
          });
      } catch (err) {
        const msg = String(err.message ?? err).slice(0, 200);
        result.errors[msg] = (result.errors[msg] ?? 0) + 1;
        const again = temporary(err) && r.attempts + 1 < Number(cfg.maxAttempts ?? 2);
        if (again) result.retry += 1;
        else result.failed += 1;
        await db('sms_blast_recipients')
          .where({ id: r.id })
          .update({ status: again ? 'pending' : 'failed', attempts: r.attempts + 1, error: msg });
      }
    });
    if (isPlatform(ch) && sentPages)
      await (
        await import('./platform-sms.js')
      ).countSmsPages(ch, sentPages, `SMS send “${blast.name}”`);

    await adapt(blast, cfg, result, size);
    const after = await statsOf(blast);
    await milestones(blast, after);
    if (!after.pending && !after.sending) await finish(blast, ws, after);
    return result;
  } finally {
    await release();
  }
}

/** Slow down when texts fail, pause when most fail, speed back up when it's clean. */
async function adapt(blast, cfg, r, pace) {
  const tries = r.sent + r.failed + r.retry;
  if (!tries) return;
  const fails = r.failed + r.retry;
  const share = fails / tries;
  const max = Number(cfg.maxPerMinute ?? 600);
  const min = Number(cfg.minPerMinute ?? 10);
  const current = blast.current_per_minute ?? max;
  const top = Object.entries(r.errors).sort((a, b) => b[1] - a[1])[0]?.[0];
  const why = top ? ` (“${top}”)` : '';
  // Recent results across batches, so slow sends (10 a minute) can still be paused on a bad run.
  const recentTries = Number(blast.recent_tries ?? 0) / 2 + tries;
  const recentFails = Number(blast.recent_fails ?? 0) / 2 + fails;
  await db('sms_blasts')
    .where({ id: blast.id })
    .update({ recent_tries: recentTries, recent_fails: recentFails });
  if (recentTries >= 20 && recentFails / recentTries >= Number(cfg.pauseAt ?? 0.5)) {
    await pause(
      blast,
      `Paused: ${Math.round((recentFails / recentTries) * 100)}% of the last ${Math.round(recentTries)} texts failed${why}. Check the SMS connection or the numbers, then resume.`,
    );
    return;
  }
  if (share >= Number(cfg.slowDownAt ?? 0.1)) {
    const next = Math.max(min, Math.floor(Math.min(current, pace) / 2));
    const pct = `${Math.round(share * 100)}% of the last batch failed${why}`;
    if (next < pace) {
      await db('sms_blasts').where({ id: blast.id }).update({ current_per_minute: next });
      await addLog(blast, `${pct}: slowing to ${next}/min.`, 'warn');
    } else await addLog(blast, `${pct}: already at the slowest pace (${pace}/min).`, 'warn');
  } else if (current < max) {
    await db('sms_blasts')
      .where({ id: blast.id })
      .update({ current_per_minute: Math.min(max, Math.ceil(current * 1.25)) });
  }
}

async function pause(blast, reason) {
  await db('sms_blasts').where({ id: blast.id }).update({ status: 'paused', pause_reason: reason });
  await addLog(blast, reason, 'warn');
  await tellOwner(blast, `“${blast.name}” was paused`, reason);
}

async function milestones(blast, s) {
  if (!s.total) return;
  const pct = Math.floor((s.done / s.total) * 100);
  const step = [25, 50, 75].filter((m) => pct >= m && m > blast.milestone).pop();
  if (!step) return;
  await db('sms_blasts').where({ id: blast.id }).update({ milestone: step });
  const text = `${step}% done: ${s.reached.toLocaleString('en')} sent, ${s.delivered.toLocaleString('en')} delivered, ${s.failed.toLocaleString('en')} failed.`;
  await addLog(blast, text);
  await tellOwner(blast, `“${blast.name}” is ${step}% done`, text);
}

async function finish(blast, ws, s) {
  if (s.pending || s.sending) return { finished: false };
  const n = await db('sms_blasts')
    .where({ id: blast.id })
    .whereIn('status', OPEN)
    .update({ status: 'finished', finished_at: new Date(), milestone: 100, pause_reason: null });
  if (!n) return { finished: false };
  const hours = blast.started_at
    ? (Date.now() - new Date(blast.started_at).getTime()) / 3_600_000
    : 0;
  const text = `Finished: ${s.reached.toLocaleString('en')} of ${s.total.toLocaleString('en')} sent${
    s.delivered ? ` (${s.delivered.toLocaleString('en')} delivered so far)` : ''
  }, ${s.failed.toLocaleString('en')} failed, ${s.skipped.toLocaleString('en')} skipped (opted out)${
    hours >= 1 ? `, over ${Math.round(hours)} hours` : ''
  }.`;
  await addLog(blast, text, 'success');
  await tellOwner(blast, `“${blast.name}” has finished`, text);
  return { finished: true };
}

/** A provider's delivery receipt for one of our texts (no conversation message has this id). */
export async function recordReceipt(channel, ev) {
  if (!ev.externalId) return false;
  const status = ev.status === 'delivered' || ev.status === 'read' ? 'delivered' : ev.status;
  if (!['delivered', 'failed'].includes(status)) return false;
  const n = await db('sms_blast_recipients')
    .where({ workspace_id: channel.workspace_id, external_id: String(ev.externalId) })
    .whereIn('status', status === 'delivered' ? ['sent', 'failed'] : ['sent'])
    .update({
      status,
      error: status === 'failed' ? String(ev.error ?? 'Not delivered').slice(0, 200) : null,
    });
  return n > 0;
}

// ---------------------------------------------------------------- views

export async function listBlasts(ws) {
  const rows = await db('sms_blasts')
    .where({ workspace_id: ws.id })
    .orderBy('id', 'desc')
    .limit(100);
  const out = [];
  for (const b of rows) out.push(await serialize(b, ws, { light: true }));
  return out;
}

export async function serialize(b, ws, { light = false } = {}) {
  const cfg = await settings();
  const stats = await statsOf(b);
  const ch = b.channel_id
    ? await db('channels').where({ id: b.channel_id }).first('public_id', 'name', 'provider')
    : null;
  const remaining = stats.pending + stats.sending;
  const pace =
    OPEN.includes(b.status) || b.status === 'draft' ? paceFor(b, ws, cfg, remaining) : null;
  const view = {
    id: b.public_id,
    name: b.name,
    message: b.message,
    optOutLine: Boolean(b.opt_out_line),
    status: b.status,
    pauseReason: b.pause_reason,
    perMinute: b.per_minute,
    currentPerMinute: b.current_per_minute,
    pace,
    finishBy: b.finish_by,
    windowStart: b.window_start,
    windowEnd: b.window_end,
    channel: ch
      ? { id: ch.public_id, name: ch.name, platform: ch.provider === 'platform_sms' }
      : null,
    stats,
    progress: stats.total ? Math.round((stats.done / stats.total) * 1000) / 10 : 0,
    finishEstimate:
      pace && remaining ? estimateFinish(b, ws, remaining, pace) : (b.finished_at ?? null),
    sendingNow: OPEN.includes(b.status) && inWindow(b, ws, new Date()),
    opensAt:
      OPEN.includes(b.status) && !inWindow(b, ws, new Date()) ? nextOpen(b, ws, new Date()) : null,
    startedAt: b.started_at,
    finishedAt: b.finished_at,
    createdAt: b.created_at,
  };
  if (light) return view;
  const errors = await db('sms_blast_recipients')
    .where({ blast_id: b.id, status: 'failed' })
    .whereNotNull('error')
    .groupBy('error')
    .select('error')
    .count({ n: '*' })
    .orderBy('n', 'desc')
    .limit(5);
  return {
    ...view,
    sample: textFor(b, SAMPLE_NAME, cfg),
    pages: smsSegments(textFor(b, SAMPLE_NAME, cfg)),
    log: (json(b.log) ?? []).slice().reverse(),
    errors: errors.map((e) => ({ error: e.error, count: Number(e.n) })),
  };
}

export async function blastView(ws, publicId) {
  return serialize(await loadBlast(ws, publicId), ws);
}

/** Numbers that didn't get the text, as CSV (to fix and try again). */
export async function failedCsv(ws, publicId) {
  const blast = await loadBlast(ws, publicId);
  const rows = await db('sms_blast_recipients')
    .where({ blast_id: blast.id })
    .whereIn('status', ['failed', 'skipped'])
    .orderBy('id')
    .limit(1_000_000)
    .select('phone', 'name', 'status', 'error');
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return [
    'phone,name,status,reason',
    ...rows.map((r) => [r.phone, r.name, r.status, r.error].map(esc).join(',')),
  ].join('\n');
}

registerJob('sms.blasts.tick', async (payload = {}) => {
  await tick(new Date(), { blastId: payload.blastId ?? null });
});
registerJob('sms.blast.batch', async ({ blastId }) => {
  await runBatch(blastId);
});
