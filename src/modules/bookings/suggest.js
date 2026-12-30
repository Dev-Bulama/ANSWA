/**
 * "Fill in from my business info" (D-190): draft bookable services (name, length, price, deposit) and
 * business hours from what the business already told us: its knowledge base (website pages, files,
 * FAQs), onboarding profile, industry and products. Nothing is saved here: the owner reviews and edits
 * the draft in the dashboard, then `applySuggestion()` adds what they kept.
 *
 * With an AI key the assistant's model writes the draft (strict JSON). Without one (Demo Mode) or when
 * the answer can't be read, `parseHours()` reads hours from the text and a template for the business
 * type fills the services, with prices found in the text when a service name appears next to one.
 */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { logger } from '../../lib/logger.js';
import { newPublicId, slugify } from '../../lib/ids.js';
import { retrieve } from '../kb/retrieval.js';
import { aiText } from '../toolkit/ai.js';
import { DAYS, hoursSchema, bookingSettings, saveSettings } from '../commerce/settings.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const MAX_TEXT = 5500;

// ---------------- business knowledge ----------------

/** The text we draft from: profile, products and knowledge passages about services, prices and hours. */
export async function businessKnowledge(ws) {
  const onboarding = json(ws.onboarding) ?? {};
  const profile = onboarding.profile ?? onboarding.site ?? {};
  const parts = [];
  const about = profile.description ?? profile.summary ?? null;
  if (about) parts.push(`About: ${about}`);
  if (profile.hours) parts.push(`Opening hours: ${profile.hours}`);
  const products = await db('products')
    .where({ workspace_id: ws.id, status: 'active' })
    .whereNull('deleted_at')
    .limit(15)
    .select('name', 'description');
  if (products.length)
    parts.push(
      `Products listed: ${products.map((p) => p.name + (p.description ? ` (${String(p.description).slice(0, 80)})` : '')).join('; ')}`,
    );

  const bot = await db('bots')
    .where({ workspace_id: ws.id })
    .whereNull('deleted_at')
    .orderBy('id')
    .first();
  const passages = new Map();
  if (bot) {
    for (const q of [
      'services we offer prices cost fee',
      'opening hours open days monday saturday sunday time',
      'appointment booking session duration minutes hours visit',
    ]) {
      try {
        const { items } = await retrieve(ws, bot, q, { topK: 5 });
        for (const i of items) passages.set(i.key, String(i.text));
      } catch (err) {
        logger.info({ err: err.message }, 'booking suggest: retrieval failed');
      }
    }
    // A small knowledge base may not match the searches: fall back to its first passages.
    if (passages.size < 3) {
      const chunks = await db('kb_chunks')
        .where({ bot_id: bot.id })
        .orderBy('id')
        .limit(8)
        .select('id', 'content');
      for (const c of chunks) passages.set(`c${c.id}`, c.content);
      const qa = await db('kb_qa_pairs')
        .where({ bot_id: bot.id, status: 'active' })
        .limit(10)
        .select('id', 'question', 'answer');
      for (const p of qa) passages.set(`q${p.id}`, `Q: ${p.question}\nA: ${p.answer}`);
    }
  }
  let text = parts.join('\n');
  for (const p of passages.values()) {
    const t = p.replace(/\s+/g, ' ').trim();
    if (!t || text.length + t.length > MAX_TEXT) continue;
    text += `\n- ${t}`;
  }
  return {
    text: text.trim(),
    sources: passages.size + (about ? 1 : 0) + (products.length ? 1 : 0),
  };
}

// ---------------- hours from text ----------------

const DAY_RE = {
  mon: 'mon(?:day)?s?',
  tue: 'tue(?:s(?:day)?)?s?',
  wed: 'wed(?:nesday)?s?',
  thu: 'thu(?:r(?:s(?:day)?)?)?s?',
  fri: 'fri(?:day)?s?',
  sat: 'sat(?:urday)?s?',
  sun: 'sun(?:day)?s?',
};
const dayOf = (word) => DAYS.find((d) => new RegExp(`^${DAY_RE[d]}$`, 'i').test(word));
const DAY_WORD = `(?:${Object.values(DAY_RE).join('|')})`;
const TIME = '(\\d{1,2})(?:[:.](\\d{2}))?\\s*(am|pm|a\\.m\\.|p\\.m\\.)?';

/** "8am" / "6:30 pm" / "17:00" → "HH:MM" (null when not a time). */
export function toHhmm(h, m, ap) {
  let hour = Number(h);
  const min = Number(m ?? 0);
  if (Number.isNaN(hour) || hour > 24 || min > 59) return null;
  const a = String(ap ?? '').toLowerCase()[0];
  if (a === 'p' && hour < 12) hour += 12;
  if (a === 'a' && hour === 12) hour = 0;
  if (hour === 24) hour = 23;
  return `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function spanDays(a, b) {
  const i = DAYS.indexOf(a);
  const j = DAYS.indexOf(b);
  if (i < 0 || j < 0) return [];
  const out = [];
  for (let k = i; ; k = (k + 1) % 7) {
    out.push(DAYS[k]);
    if (k === j || out.length > 7) break;
  }
  return out;
}

/**
 * Business hours from free text: "Mon–Fri 8am–6pm, Sat 10am to 4pm, Sunday closed", "open 24/7",
 * "Weekdays 9:00-17:00". Returns an hours object ({ mon: [['08:00','18:00']], … }) or null.
 */
export function parseHours(text) {
  const t = String(text ?? '').replace(/[–—]/g, '-');
  if (/\b24\s*\/\s*7\b|24 hours a day|open 24 hours/i.test(t))
    return Object.fromEntries(DAYS.map((d) => [d, [['00:00', '23:59']]]));
  const hours = {};
  const days = `(${DAY_WORD})(?:\\s*(?:-|to|through|till|until)\\s*(${DAY_WORD}))?`;
  const groups = `((?:${days}\\s*(?:,|&|and)?\\s*)+|weekdays|weekends|daily|every ?day)`;
  const re = new RegExp(
    `${groups}\\s*[:,(]?\\s*(?:from\\s*)?${TIME}\\s*(?:-|to|till|until)\\s*${TIME}`,
    'gi',
  );
  for (const m of t.matchAll(re)) {
    // m[1] = the days, m[2]/m[3] = a day range inside them, then opening and closing time.
    const from = toHhmm(m[4], m[5], m[6]);
    // "9 - 5": a closing hour before 9 without am/pm is in the afternoon.
    const to = toHhmm(m[7], m[8], m[9] ?? (Number(m[7]) < 9 ? 'pm' : null));
    if (!from || !to || from >= to) continue;
    const list = new Set();
    const g = m[1].toLowerCase();
    if (/weekdays/.test(g)) spanDays('mon', 'fri').forEach((d) => list.add(d));
    else if (/weekends/.test(g)) ['sat', 'sun'].forEach((d) => list.add(d));
    else if (/daily|every ?day/.test(g)) DAYS.forEach((d) => list.add(d));
    else
      for (const d of g.matchAll(new RegExp(days, 'gi'))) {
        const a = dayOf(d[1]);
        const b = d[2] ? dayOf(d[2]) : null;
        (b ? spanDays(a, b) : [a]).filter(Boolean).forEach((x) => list.add(x));
      }
    for (const d of list) if (!hours[d]) hours[d] = [[from, to]];
  }
  for (const m of t.matchAll(new RegExp(`(${DAY_WORD})s?\\s*[:-]?\\s*closed`, 'gi'))) {
    const d = dayOf(m[1]);
    if (d) delete hours[d];
  }
  return Object.keys(hours).length ? hours : null;
}

// ---------------- templates (no AI) ----------------

const TEMPLATES = [
  {
    // D-221: restaurants take table reservations.
    match:
      /\b(restaurant|eatery|bistro|grill|lounge|buka|cafe|café|canteen|food ?court|kitchen)\b/i,
    services: [
      ['Table for 2', 90, 'Reserve a table for two.'],
      ['Table for 4', 90, 'Reserve a table for up to four people.'],
      ['Group table (6–10)', 120, 'For bigger groups: tell us the number of people.'],
      [
        'Birthday or celebration',
        150,
        'A table for a celebration: tell us about the cake or decorations.',
      ],
    ],
  },
  {
    match: /\b(home ?care|caregiv|elderly|nursing|aged care|carers?\b)/i,
    services: [
      ['Care needs assessment', 60, 'We visit, meet your loved one and plan the right care.'],
      [
        'Home care visit (2 hours)',
        120,
        'Help with bathing, meals, medication reminders and company.',
      ],
      ['Half-day care (4 hours)', 240, 'A caregiver stays for the morning or afternoon.'],
      ['Nursing visit', 60, 'A nurse checks vitals, dresses wounds or gives medication.'],
      ['Overnight care', 720, 'A caregiver stays through the night.'],
    ],
  },
  {
    match:
      /\b(salon|hair(?:cut|dress|stylist)?|barb(?:er|ing)|braid|beauty|nails?|lash(?:es)?|make ?up|spa)\b/i,
    services: [
      ['Haircut', 45, null],
      ['Braids', 180, null],
      ['Wash and style', 60, null],
      ['Manicure and pedicure', 60, null],
      ['Makeup', 60, null],
    ],
  },
  {
    match: /\b(clinic|hospital|doctor|dental|dentist|medical|physio|health ?care)/i,
    services: [
      ['Consultation', 30, null],
      ['Follow-up visit', 20, null],
      ['Check-up', 45, null],
    ],
  },
  {
    match: /\b(cleaning|cleaners?|laundry|fumigat|pest control)/i,
    services: [
      ['Inspection and quote', 30, null],
      ['Standard cleaning', 180, null],
      ['Deep cleaning', 300, null],
    ],
  },
  {
    match: /\b(gym|fitness|personal train|yoga|pilates)/i,
    services: [
      ['Personal training session', 60, null],
      ['Fitness assessment', 45, null],
      ['Group class', 60, null],
    ],
  },
  {
    match: /\b(tutor|lessons?\b|school|classes\b|coach|academy|music lesson)/i,
    services: [
      ['Trial lesson', 30, null],
      ['Lesson (1 hour)', 60, null],
    ],
  },
  {
    match:
      /\b(law firm|lawyer|legal|accountant|accounting|tax\b|consult|agency|marketing|design|photograph)/i,
    services: [
      ['Free discovery call', 30, null],
      ['Consultation', 60, null],
    ],
  },
];
const GENERIC = [
  ['Consultation', 30, null],
  ['Appointment', 60, null],
];

const MONEY = /(?:₦|ngn|n|\$|£|€|usd|ghs|kes)\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d{1,2})?)\s?(k)?/i;
function priceNear(text, name) {
  const words = name
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length > 3);
  if (!words.length) return 0;
  for (const line of String(text).split(/\n|(?<=[.;])\s/)) {
    const l = line.toLowerCase();
    if (!words.some((w) => l.includes(w))) continue;
    const m = line.match(MONEY);
    if (m) return Math.round(Number(m[1].replace(/,/g, '')) * (m[2] ? 1000 : 1) * 100);
  }
  return 0;
}

function templateDraft(ws, text) {
  // The business type and name decide first; the knowledge text only when they say nothing.
  const own = `${(ws.industry ?? '').replace(/_/g, ' ')} ${ws.name}`;
  const t =
    TEMPLATES.find((x) => x.match.test(own)) ??
    TEMPLATES.find((x) => x.match.test(text.slice(0, 1500)));
  return (t?.services ?? GENERIC).map(([name, durationMin, description]) => ({
    name,
    description,
    durationMin,
    price: priceNear(text, name),
    deposit: 0,
  }));
}

// ---------------- AI draft ----------------

const draftSchema = z.object({
  services: z
    .array(
      z.object({
        name: z.string().min(1).max(160),
        description: z.string().max(500).nullish(),
        durationMin: z.coerce.number().nullish(),
        price: z.coerce.number().nullish(),
        deposit: z.coerce.number().nullish(),
      }),
    )
    .max(20),
  hours: z.record(z.string(), z.any()).nullish(),
});

function readJson(text) {
  const s = String(text ?? '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    return draftSchema.parse(JSON.parse(s.slice(a, b + 1)));
  } catch {
    return null;
  }
}

/** Clean hours from the model: known days, "HH:MM" ranges, opening before closing. */
export function cleanHours(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const d = dayOf(String(k)) ?? (DAYS.includes(k) ? k : null);
    if (!d || !Array.isArray(v)) continue;
    const ranges = (Array.isArray(v[0]) ? v : [v])
      .map((r) =>
        Array.isArray(r) && r.length === 2
          ? r.map((x) => {
              const m = String(x).match(new RegExp(`^\\s*${TIME}\\s*$`, 'i'));
              return m ? toHhmm(m[1], m[2], m[3]) : null;
            })
          : null,
      )
      .filter((r) => r && r[0] && r[1] && r[0] < r[1])
      .slice(0, 4);
    if (ranges.length) out[d] = ranges;
  }
  return Object.keys(out).length && hoursSchema.safeParse(out).success ? out : null;
}

const round5 = (n) => Math.min(720, Math.max(5, Math.round(Number(n) / 5) * 5 || 60));
const minor = (major) => Math.max(0, Math.round(Number(major || 0) * 100));

function cleanService(s) {
  const price = minor(s.price);
  return {
    name: String(s.name).trim().slice(0, 160),
    description: s.description ? String(s.description).trim().slice(0, 500) : null,
    durationMin: round5(s.durationMin),
    price,
    deposit: Math.min(minor(s.deposit), price),
  };
}

/**
 * { services, hours, source: 'ai'|'template', basedOn, existing } — a draft for the owner to edit.
 * `existing` lists service names already set up (the dashboard unticks matching drafts).
 */
export async function suggestSetup(ws) {
  const { text, sources } = await businessKnowledge(ws);
  const existing = (
    await db('services')
      .where({ workspace_id: ws.id })
      .whereNot('status', 'archived')
      .select('name')
  ).map((s) => s.name);
  const currency = ws.currency ?? 'NGN';
  let draft = null;
  if (text) {
    try {
      const out = await aiText(ws, {
        system:
          'You set up an appointment-booking page for a small business. Use ONLY the business information given. ' +
          'Reply with JSON only, no prose: {"services":[{"name":"…","description":"one short sentence","durationMin":60,"price":0,"deposit":0}],' +
          '"hours":{"mon":[["09:00","17:00"]],…}}. Services are things a customer books a time for (visits, sessions, consultations), ' +
          'not products. 2 to 8 services. durationMin is your best estimate in minutes (5-720). price and deposit are in ' +
          `${currency} major units, 0 when not stated: never invent prices. hours: 24-hour "HH:MM" per day the business opens ` +
          '(keys mon tue wed thu fri sat sun), leave out closed days, {} when the information does not say.',
        prompt: `Business: ${ws.name}${ws.industry ? ` (${ws.industry})` : ''}\n\n${text}`,
        maxTokens: 1200,
      });
      draft = readJson(out);
    } catch (err) {
      logger.warn({ err: err.message, workspaceId: ws.id }, 'booking suggest: AI draft failed');
    }
  }
  const services = draft?.services?.length
    ? draft.services.map(cleanService)
    : templateDraft(ws, text);
  const seen = new Set();
  const unique = services.filter((s) => {
    const k = s.name.toLowerCase();
    if (!s.name || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const hours = cleanHours(draft?.hours) ?? parseHours(text);
  return {
    services: unique,
    hours,
    currentHours: bookingSettings(ws).hours,
    source: draft?.services?.length ? 'ai' : 'template',
    basedOn: sources,
    existing,
  };
}

// ---------------- apply ----------------

export const applySchema = z.object({
  services: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(160),
        description: z.string().max(3000).nullish(),
        durationMin: z.number().int().min(5).max(720),
        bufferMin: z.number().int().min(0).max(240).default(0),
        price: z.number().int().min(0).max(1e13).default(0),
        deposit: z.number().int().min(0).max(1e13).default(0),
      }),
    )
    .max(30)
    .default([]),
  hours: hoursSchema.nullish(),
});

/** Add the services the owner kept (names already used are skipped) and save the hours. */
export async function applySuggestion(ws, repo, { services, hours }) {
  const taken = new Set(
    (await repo.table('services').whereNot('status', 'archived').select('name')).map((s) =>
      s.name.toLowerCase(),
    ),
  );
  let added = 0;
  const skipped = [];
  for (const s of services) {
    if (taken.has(s.name.toLowerCase())) {
      skipped.push(s.name);
      continue;
    }
    taken.add(s.name.toLowerCase());
    let slug = slugify(s.name, 160) || 'service';
    if (await repo.table('services').where({ slug }).first('id'))
      slug = `${slug}-${Date.now().toString(36)}${added}`;
    await repo.insert('services', {
      public_id: newPublicId(),
      name: s.name,
      slug,
      description: s.description ?? null,
      duration_min: s.durationMin,
      buffer_min: s.bufferMin,
      price: s.price,
      deposit: Math.min(s.deposit, s.price || s.deposit),
      currency: ws.currency ?? 'NGN',
      status: 'active',
    });
    added += 1;
  }
  if (hours && Object.keys(hours).length) await saveSettings(ws, 'bookings', { hours });
  return { added, skipped, hoursSaved: Boolean(hours && Object.keys(hours).length) };
}

// ---------------- team (D-190) ----------------

const TEAM_COLORS = ['#4f46e5', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#a855f7', '#ec4899'];

const teamSchema = z.object({
  people: z
    .array(
      z.object({
        name: z.string().min(1).max(120),
        hours: z.record(z.string(), z.any()).nullish(),
        services: z.array(z.string()).max(50).nullish(),
      }),
    )
    .max(20),
});

/** Sentences that mention `name` (first name or full name): where their own days and times are written. */
function sentencesAbout(text, name) {
  const first = String(name).trim().split(/\s+/)[0];
  if (!first || first.length < 3) return '';
  const re = new RegExp(`\\b(${escapeRe(name)}|${escapeRe(first)})\\b`, 'i');
  return String(text)
    .split(/\n|(?<=[.;!?])\s+/)
    .filter((s) => re.test(s))
    .join('\n');
}
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function matchServices(names, services) {
  const out = new Set();
  for (const n of names ?? []) {
    const k = String(n).toLowerCase().trim();
    const hit =
      services.find((s) => s.name.toLowerCase() === k) ??
      services.find((s) => s.name.toLowerCase().includes(k) || k.includes(s.name.toLowerCase()));
    if (hit) out.add(hit.public_id);
  }
  return [...out];
}

/**
 * Draft working hours and services per person: existing team members first (by name), then people the
 * business info names as taking appointments (AI only). `hours: null` means "same as business hours".
 * `{ people: [{ id|null, name, hours, serviceIds, found }], services: [{id,name}], businessHours, source }`.
 */
export async function suggestTeam(ws, user = null) {
  const staff = await db('staff').where({ workspace_id: ws.id }).orderBy('name');
  const services = await db('services')
    .where({ workspace_id: ws.id })
    .whereNot('status', 'archived')
    .orderBy(['sort', 'name'])
    .select('id', 'public_id', 'name');
  const links = await db('service_staff')
    .whereIn('staff_id', staff.map((s) => s.id).concat(0))
    .select('staff_id', 'service_id');
  const { text } = await businessKnowledge(ws);
  // Passages about each person (their days, what they do) on top of the general ones.
  let extra = '';
  const bot = await db('bots')
    .where({ workspace_id: ws.id })
    .whereNull('deleted_at')
    .orderBy('id')
    .first();
  if (bot)
    for (const s of staff.slice(0, 10)) {
      try {
        const { items } = await retrieve(ws, bot, `${s.name} works days hours available`, {
          topK: 2,
        });
        for (const i of items) {
          const t = String(i.text).replace(/\s+/g, ' ').trim();
          if (t && !text.includes(t) && extra.length < 2500) extra += `\n- ${t}`;
        }
      } catch {
        /* the general passages still apply */
      }
    }
  const all = `${text}${extra}`;
  const businessHours = bookingSettings(ws).hours;

  let draft = null;
  if (all.trim() && (staff.length || services.length)) {
    try {
      const out = await aiText(ws, {
        system:
          'You set up the team for an appointment-booking page. Use ONLY the business information given. Reply with JSON ' +
          'only: {"people":[{"name":"…","hours":{"mon":[["09:00","17:00"]]} or null,"services":["…"]}]}. Include every ' +
          'existing team member listed (same spelling), plus people the information names as taking appointments ' +
          '(staff, stylists, doctors, caregivers). Never invent people. hours: only when the information gives that ' +
          'person their own days or times (24-hour "HH:MM", keys mon..sun, closed days left out); otherwise null = same as ' +
          'business hours. services: only names from the service list that the information says the person does; [] when ' +
          'it does not say.',
        prompt:
          `Business: ${ws.name}\nExisting team: ${staff.map((s) => s.name).join(', ') || 'none'}\n` +
          `Services: ${services.map((s) => s.name).join('; ') || 'none'}\n\n${all}`,
        maxTokens: 1200,
      });
      const s = String(out ?? '');
      const a = s.indexOf('{');
      const b = s.lastIndexOf('}');
      if (a >= 0 && b > a) draft = teamSchema.parse(JSON.parse(s.slice(a, b + 1)));
    } catch (err) {
      logger.warn({ err: err.message, workspaceId: ws.id }, 'booking suggest: team draft failed');
    }
  }

  const byName = new Map((draft?.people ?? []).map((p) => [p.name.toLowerCase().trim(), p]));
  const people = staff.map((s) => {
    const ai = byName.get(s.name.toLowerCase().trim());
    byName.delete(s.name.toLowerCase().trim());
    const own = json(s.hours);
    const hours = ai ? cleanHours(ai.hours) : parseHours(sentencesAbout(all, s.name));
    const current = links.filter((l) => l.staff_id === s.id).map((l) => l.service_id);
    const fromAi = ai ? matchServices(ai.services, services) : [];
    return {
      id: s.public_id,
      name: s.name,
      hours: hours ?? own ?? null,
      serviceIds: fromAi.length
        ? fromAi
        : services.filter((x) => current.includes(x.id)).map((x) => x.public_id),
      found: Boolean(hours || fromAi.length),
    };
  });
  for (const p of byName.values())
    people.push({
      id: null,
      name: p.name.trim().slice(0, 120),
      hours: cleanHours(p.hours),
      serviceIds: matchServices(p.services, services),
      found: true,
    });
  // Nobody yet and nothing named: start with the person setting it up, on business hours.
  if (!people.length && user?.name)
    people.push({ id: null, name: user.name, hours: null, serviceIds: [], found: false });
  return {
    people,
    services: services.map((s) => ({ id: s.public_id, name: s.name })),
    businessHours,
    source: draft ? 'ai' : 'rules',
  };
}

export const applyTeamSchema = z.object({
  people: z
    .array(
      z.object({
        id: z
          .string()
          .regex(/^[0-9A-HJKMNP-TV-Z]{26}$/)
          .nullish(),
        name: z.string().trim().min(1).max(120),
        hours: hoursSchema.nullish(),
        serviceIds: z
          .array(z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/))
          .max(100)
          .default([]),
      }),
    )
    .max(30),
});

/** Save the reviewed team: hours (null = business hours) and services per person; new people are added. */
export async function applyTeam(ws, repo, { people }) {
  const services = await repo.table('services').select('id', 'public_id');
  const sid = new Map(services.map((s) => [s.public_id, s.id]));
  const count = (await repo.table('staff').count({ n: '*' }).first())?.n ?? 0;
  let added = 0;
  let updated = 0;
  for (const p of people) {
    const hours = p.hours && Object.keys(p.hours).length ? JSON.stringify(p.hours) : null;
    let rowId;
    if (p.id) {
      const row = await repo.table('staff').where({ public_id: p.id }).first();
      if (!row) continue;
      await repo.table('staff').where({ id: row.id }).update({ hours });
      rowId = row.id;
      updated += 1;
    } else {
      [rowId] = await repo.insert('staff', {
        public_id: newPublicId(),
        name: p.name,
        color: TEAM_COLORS[(Number(count) + added) % TEAM_COLORS.length],
        hours,
        active: true,
      });
      added += 1;
    }
    await repo.table('service_staff').where({ staff_id: rowId }).delete();
    const ids = [...new Set(p.serviceIds.map((x) => sid.get(x)).filter(Boolean))];
    if (ids.length)
      await db('service_staff').insert(
        ids.map((service_id) => ({ workspace_id: ws.id, service_id, staff_id: rowId })),
      );
  }
  return { added, updated };
}
