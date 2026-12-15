/**
 * Analytics (Phase 11): what the AI front desk brought in, revenue first.
 *
 * Everything is computed from the working tables (orders, payments, conversations, messages, contacts,
 * bookings, calls, unanswered_questions); no separate event store. Periods are whole UTC days.
 * `topics()` groups customers' questions into themes without an AI call: known intents first
 * (price, delivery, hours…), then the most common remaining keyword.
 */
import { db } from '../../db/knex.js';

const DAY = 86400000;
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

/** {from, to, days, prevFrom} for "7d" | "30d" | "90d" or explicit ISO dates. */
export function period({ range = '30d', from, to } = {}) {
  const end = to ? new Date(`${to.slice(0, 10)}T23:59:59.999Z`) : new Date();
  const days = from
    ? Math.max(
        1,
        Math.min(366, Math.round((end - new Date(`${from.slice(0, 10)}T00:00:00Z`)) / DAY)),
      )
    : ({ '7d': 7, '30d': 30, '90d': 90 }[range] ?? 30);
  const start = new Date(
    Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate()) - (days - 1) * DAY,
  );
  return { from: start, to: end, days, prevFrom: new Date(start.getTime() - days * DAY) };
}

const dayKey = (d) => new Date(d).toISOString().slice(0, 10);
function emptySeries(p) {
  const out = {};
  for (let i = 0; i < p.days; i++) out[dayKey(p.from.getTime() + i * DAY)] = 0;
  return out;
}
const change = (now, before) =>
  before ? Math.round(((now - before) / before) * 100) : now ? 100 : 0;

async function revenueRows(wsId, from, to) {
  // Paid orders (online or pay-on-delivery marked paid) + paid booking deposits.
  const orders = await db('orders')
    .where({ workspace_id: wsId, payment_status: 'paid' })
    .whereBetween('paid_at', [from, to])
    .select('total as amount', 'currency', 'paid_at as at', 'channel', 'conversation_id');
  const bookings = await db('payments')
    .where({ workspace_id: wsId, status: 'succeeded', purpose: 'booking_deposit' })
    .whereBetween('paid_at', [from, to])
    .select('amount', 'currency', 'paid_at as at');
  return [
    ...orders.map((o) => ({ ...o, source: 'order', viaChat: Boolean(o.conversation_id) })),
    ...bookings.map((b) => ({ ...b, source: 'booking', viaChat: true })),
  ];
}

async function count(table, wsId, from, to, extra = (q) => q, col = 'created_at') {
  const r = await extra(db(table).where({ workspace_id: wsId }).whereBetween(col, [from, to]))
    .count({ n: '*' })
    .first();
  return Number(r?.n ?? 0);
}

/** The dashboard: headline numbers with change vs the previous period, and daily series. */
export async function overview(ws, opts = {}) {
  const p = period(opts);
  const currency = ws.currency ?? 'NGN';
  const [now, before] = await Promise.all([
    revenueRows(ws.id, p.from, p.to),
    revenueRows(ws.id, p.prevFrom, p.from),
  ]);
  const inCur = (rows) => rows.filter((r) => (r.currency ?? currency) === currency);
  const sum = (rows) => rows.reduce((s, r) => s + Number(r.amount), 0);
  const revenue = sum(inCur(now));
  const revenueBefore = sum(inCur(before));
  const viaChat = sum(inCur(now).filter((r) => r.viaChat));
  const revenueSeries = emptySeries(p);
  for (const r of inCur(now)) {
    const k = dayKey(r.at);
    if (k in revenueSeries) revenueSeries[k] += Number(r.amount);
  }
  const byChannel = {};
  for (const r of inCur(now).filter((x) => x.source === 'order')) {
    const k = r.channel || 'shop';
    byChannel[k] = (byChannel[k] ?? 0) + Number(r.amount);
  }

  const notSim = (q) => q.whereNot({ engine: 'simulator' });
  const [conv, convBefore, leads, leadsBefore, bookings, bookingsBefore, calls, orders] =
    await Promise.all([
      count('conversations', ws.id, p.from, p.to),
      count('conversations', ws.id, p.prevFrom, p.from),
      count('contacts', ws.id, p.from, p.to, (q) => q.whereNull('deleted_at')),
      count('contacts', ws.id, p.prevFrom, p.from, (q) => q.whereNull('deleted_at')),
      count('bookings', ws.id, p.from, p.to, (q) => q.whereNot('status', 'cancelled')),
      count('bookings', ws.id, p.prevFrom, p.from, (q) => q.whereNot('status', 'cancelled')),
      count('calls', ws.id, p.from, p.to, notSim),
      count('orders', ws.id, p.from, p.to),
    ]);

  // Conversations the AI handled end to end (no human ever replied, no handoff).
  const handled = await db('conversations as c')
    .where('c.workspace_id', ws.id)
    .whereBetween('c.created_at', [p.from, p.to])
    .whereNull('c.handoff_reason')
    .whereNotExists(
      db('messages as m').whereRaw('m.conversation_id = c.id').where('m.sender', 'agent'),
    )
    .count({ n: '*' })
    .first();
  const aiHandled = Number(handled?.n ?? 0);
  const replies = await db('messages')
    .where({ workspace_id: ws.id, sender: 'bot' })
    .whereBetween('created_at', [p.from, p.to])
    .count({ n: '*' })
    .first();

  const convSeries = emptySeries(p);
  const convRows = await db('conversations')
    .where({ workspace_id: ws.id })
    .whereBetween('created_at', [p.from, p.to])
    .select(db.raw('DATE(created_at) as d'), db.raw('COUNT(*) as n'))
    .groupByRaw('DATE(created_at)');
  for (const r of convRows) {
    const k = dayKey(r.d);
    if (k in convSeries) convSeries[k] = Number(r.n);
  }
  const leadSeries = emptySeries(p);
  const leadRows = await db('contacts')
    .where({ workspace_id: ws.id })
    .whereNull('deleted_at')
    .whereBetween('created_at', [p.from, p.to])
    .select(db.raw('DATE(created_at) as d'), db.raw('COUNT(*) as n'))
    .groupByRaw('DATE(created_at)');
  for (const r of leadRows) {
    const k = dayKey(r.d);
    if (k in leadSeries) leadSeries[k] = Number(r.n);
  }

  const channels = await db('conversations as c')
    .leftJoin('channels as ch', 'ch.id', 'c.channel_id')
    .where('c.workspace_id', ws.id)
    .whereBetween('c.created_at', [p.from, p.to])
    .select(db.raw("COALESCE(ch.type, 'web') as type"), db.raw('COUNT(*) as n'))
    .groupByRaw("COALESCE(ch.type, 'web')");

  const satisfaction = await csat(ws.id, p);

  return {
    period: { from: p.from.toISOString(), to: p.to.toISOString(), days: p.days },
    satisfaction,
    currency,
    revenue: {
      total: revenue,
      change: change(revenue, revenueBefore),
      viaChat,
      orders,
      byChannel,
      otherCurrencies: now.length - inCur(now).length,
    },
    kpis: {
      conversations: { value: conv, change: change(conv, convBefore) },
      aiResolved: { value: aiHandled, rate: conv ? Math.round((aiHandled / conv) * 100) : 0 },
      aiReplies: Number(replies?.n ?? 0),
      leads: { value: leads, change: change(leads, leadsBefore) },
      bookings: { value: bookings, change: change(bookings, bookingsBefore) },
      calls,
    },
    channels: channels.map((c) => ({ type: c.type, count: Number(c.n) })),
    series: Object.keys(revenueSeries).map((d) => ({
      date: d,
      revenue: revenueSeries[d],
      conversations: convSeries[d],
      leads: leadSeries[d],
    })),
  };
}

/**
 * Chat ratings (D-140) for conversations started in the period: CSAT = share of 4–5 star ratings,
 * split by whether a person replied, plus the latest bad ratings and chats started from popups.
 */
export async function csat(wsId, p) {
  const rows = await db('conversations as c')
    .where('c.workspace_id', wsId)
    .whereNull('c.deleted_at')
    .whereBetween('c.created_at', [p.from, p.to])
    .whereNotNull('c.rating')
    .select(
      'c.rating',
      db.raw(
        "EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.sender = 'agent') as human",
      ),
    );
  const score = (list) =>
    list.length ? Math.round((list.filter((r) => r.rating >= 4).length / list.length) * 100) : null;
  const ai = rows.filter((r) => !Number(r.human));
  const human = rows.filter((r) => Number(r.human));
  const low = await db('conversations as c')
    .leftJoin('contacts as ct', 'ct.id', 'c.contact_id')
    .where('c.workspace_id', wsId)
    .whereNull('c.deleted_at')
    .whereBetween('c.created_at', [p.from, p.to])
    .where('c.rating', '<=', 2)
    .orderBy('c.id', 'desc')
    .limit(5)
    .select('c.public_id', 'c.rating', 'c.rating_comment', 'ct.name', 'ct.phone_e164', 'ct.email');
  const popups = await db('conversations')
    .where({ workspace_id: wsId })
    .whereBetween('created_at', [p.from, p.to])
    .whereNotNull('popup_id')
    .count({ n: '*' })
    .first();
  return {
    rated: rows.length,
    score: score(rows),
    average: rows.length
      ? Math.round((rows.reduce((s, r) => s + Number(r.rating), 0) / rows.length) * 10) / 10
      : null,
    ai: { rated: ai.length, score: score(ai) },
    human: { rated: human.length, score: score(human) },
    breakdown: [1, 2, 3, 4, 5].map((n) => rows.filter((r) => Number(r.rating) === n).length),
    low: low.map((r) => ({
      conversationId: r.public_id,
      rating: r.rating,
      comment: r.rating_comment,
      name: r.name || r.phone_e164 || r.email || 'A customer',
    })),
    popupChats: Number(popups?.n ?? 0),
  };
}

// ---------------- questions & topics ----------------

const STOP = new Set(
  `a an the and or but if to of in on at for from by with about as is are was were be been do does did
  have has had i me my we our you your he she it they them this that these those what which who whom
  how when where why can could would should will shall may might must please pls hi hello hey good
  morning afternoon evening thanks thank ok okay yes no not any some there here want need get got just
  so also than then too very much many more most one two its im i'm dont don't u ur abeg na dey o`.split(
    /\s+/,
  ),
);

/** Known themes, checked in order. Labels are shown to the owner. */
export const THEMES = [
  [
    'Delivery & shipping',
    /\b(deliver|delivery|shipping|ship|dispatch|courier|waybill|pickup|pick up)\b/i,
  ],
  ['Opening hours', /\b(open|opening|close|closing|hours|weekend|sunday|saturday|holiday)\b/i],
  [
    'Location & directions',
    /\b(where|location|address|located|direction|directions|map|branch)\b/i,
  ],
  [
    'Bookings & appointments',
    /\b(book|booking|appointment|reserve|reservation|schedule|slot|available)\b/i,
  ],
  ['Payments', /\b(pay|payment|transfer|card|bank|account number|paystack|flutterwave|refund)\b/i],
  ['Order status', /\b(order|tracking|track|status|arrive|arrived|late|received)\b/i],
  [
    'Stock & availability',
    /\b(stock|in stock|available|availability|size|sizes|colour|color|do you (have|sell|stock))\b/i,
  ],
  ['Tokens, airtime & data', /\b(token|meter|airtime|recharge|data|bundle|dstv|gotv)\b/i],
  [
    'Prices & costs',
    /\b(price|prices|cost|how much|fee|fees|charge|rate|rates|expensive|cheap|discount|promo|offer)\b/i,
  ],
  [
    'Complaints & problems',
    /\b(problem|issue|complain|complaint|broken|wrong|bad|not working|angry|expired|spoilt|spoiled|damaged|fake)\b/i,
  ],
  ['Placing an order', /\b(i want|i need|i'd like|can i get|buy|purchase|add to cart|send me)\b/i],
  [
    'Contact a person',
    /\b(human|agent|person|call me|speak|talk to|manager|owner|phone number)\b/i,
  ],
];

const normalise = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^\p{L}\p{N}\s'?]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

function keywords(text) {
  return normalise(text)
    .replace(/\?/g, ' ')
    .split(' ')
    .filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w));
}

/** Group texts into themes: [{label, count, share, examples}]. */
export function topics(texts, { limit = 8 } = {}) {
  const groups = new Map();
  const rest = [];
  for (const t of texts) {
    const theme = THEMES.find(([, re]) => re.test(t));
    if (theme) {
      const g = groups.get(theme[0]) ?? { label: theme[0], count: 0, examples: [] };
      g.count += 1;
      if (g.examples.length < 3 && !g.examples.includes(t)) g.examples.push(t);
      groups.set(theme[0], g);
    } else rest.push(t);
  }
  // Leftovers: cluster by their most common keyword.
  const freq = new Map();
  const kw = rest.map((t) => [...new Set(keywords(t))]);
  for (const ks of kw) for (const k of ks) freq.set(k, (freq.get(k) ?? 0) + 1);
  rest.forEach((t, i) => {
    const best = kw[i].filter((k) => freq.get(k) > 1).sort((a, b) => freq.get(b) - freq.get(a))[0];
    const label = best ? `About “${best}”` : 'Other';
    const g = groups.get(label) ?? { label, count: 0, examples: [] };
    g.count += 1;
    if (g.examples.length < 3 && !g.examples.includes(t)) g.examples.push(t);
    groups.set(label, g);
  });
  const total = texts.length || 1;
  const list = [...groups.values()].sort((a, b) => b.count - a.count);
  const other = list.filter((g) => g.label === 'Other');
  const named = list.filter((g) => g.label !== 'Other').slice(0, limit);
  return [...named, ...other].map((g) => ({ ...g, share: Math.round((g.count / total) * 100) }));
}

/** Top questions customers asked, the ones the AI couldn't answer, and the themes. */
export async function questions(ws, opts = {}) {
  const p = period(opts);
  const rows = await db('messages')
    .where({ workspace_id: ws.id, sender: 'contact', direction: 'in', type: 'text' })
    .whereBetween('created_at', [p.from, p.to])
    .whereNotNull('body')
    .orderBy('id', 'desc')
    .limit(5000)
    .select('body', 'payload');
  // Button taps and one-word replies ("yes", "2") aren't questions.
  const texts = rows
    .filter((r) => !json(r.payload)?.buttonId)
    .map((r) => String(r.body).trim())
    .filter((t) => t.length >= 8 && keywords(t).length >= 1);
  const top = new Map();
  for (const t of texts) {
    const k = normalise(t).replace(/\?+$/, '');
    const e = top.get(k) ?? { question: t, count: 0 };
    e.count += 1;
    top.set(k, e);
  }
  const unanswered = await db('unanswered_questions as u')
    .join('bots as b', 'b.id', 'u.bot_id')
    .where({ 'u.workspace_id': ws.id, 'u.status': 'open' })
    .where('u.last_asked_at', '>=', p.from)
    .orderBy('u.times_asked', 'desc')
    .limit(20)
    .select(
      'u.public_id as id',
      'u.question',
      'u.times_asked as count',
      'u.channel',
      'u.last_asked_at',
      'b.public_id as botId',
    );
  return {
    period: { from: p.from.toISOString(), to: p.to.toISOString(), days: p.days },
    asked: texts.length,
    top: [...top.values()].sort((a, b) => b.count - a.count).slice(0, 15),
    unanswered,
    topics: topics(texts),
  };
}

/** Daily rows for the CSV export. */
export async function dailyRows(ws, opts = {}) {
  const o = await overview(ws, opts);
  return {
    o,
    rows: o.series.map((s) => ({
      date: s.date,
      revenue: (s.revenue / 100).toFixed(2),
      currency: o.currency,
      conversations: s.conversations,
      new_contacts: s.leads,
    })),
  };
}

export function toCsv(rows) {
  if (!rows.length) return '';
  const head = Object.keys(rows[0]);
  const cell = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) || /^[=+\-@]/.test(s)
      ? `"${s.replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"`
      : s;
  };
  return (
    [head.join(','), ...rows.map((r) => head.map((h) => cell(r[h])).join(','))].join('\n') + '\n'
  );
}

// ---------------- digest settings ----------------

export function digestSettings(ws) {
  const s = json(ws.settings)?.analytics ?? {};
  return {
    weeklyDigest: s.weeklyDigest !== false,
    monthlyReport: s.monthlyReport !== false,
    digestSentAt: s.digestSentAt ?? null,
  };
}

export async function setDigestSettings(ws, patch) {
  const fresh = await db('workspaces').where({ id: ws.id }).first();
  const settings = json(fresh.settings) ?? {};
  settings.analytics = { ...(settings.analytics ?? {}), ...patch };
  await db('workspaces')
    .where({ id: ws.id })
    .update({ settings: JSON.stringify(settings) });
  return digestSettings({ settings });
}
