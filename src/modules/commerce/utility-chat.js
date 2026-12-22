/**
 * Buying a utility in the chat (D-110), on every channel:
 *   "buy airtime" / tap "Buy now" → (plan) → account (meter / phone / smartcard) → (prepaid or
 *   postpaid) → (amount) → confirm (with the meter owner's name when the provider can check it)
 *   → order placed + payment link → after payment the token arrives in the same chat.
 * The step lives in conversations.meta.utility for 30 minutes; "cancel" or an unrelated question
 * ends it. Buttons: shop:util:<product>[:<variant>], shop:usvc:<service> (the "Buy airtime"
 * starters, D-168), shop:uacct:self, shop:umeter:<type>, shop:uamt:<minor>, shop:upay,
 * shop:ucancel. Channels without buttons get numbered options.
 */
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { formatMoney } from '../../lib/money.js';
import * as catalog from './catalog.js';
import * as cartSvc from './cart.js';
import { orderPayment, orderUrl, placeOrder } from './orders.js';
import { verifyAccount } from './utility-fulfil.js';
import { logger } from '../../lib/logger.js';
import {
  SERVICES,
  extractAccount,
  lineName,
  normalisePhone,
  parseAmount,
  utilityOf,
  validateInputs,
} from './utility.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const short = (s, n = 20) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const TTL = 30 * 60_000;

const RE = {
  cancel: /^\s*(cancel|stop|no|nope|never ?mind|quit|exit|end)\b/i,
  yes: /^\s*(yes|yeah|yep|ok(ay)?|sure|pay( now)?|confirm|go ahead|proceed)\b/i,
  intent:
    /\b(buy|recharge|top[ -]?up|load|purchase|send( me)?|pay( for)?|renew|subscribe|get( me)?|need|want)\b.{0,40}\b(airtime|credit|recharge card|data|bundle|token|electricity|light|nepa|prepaid|postpaid|meter|dstv|gotv|startimes|showmax|cable|tv subscription)\b/i,
  // "I want to buy from here", "can I buy?", "recharge": wants to buy, hasn't said what (D-168).
  buyAny:
    /^\s*(?:(?:hi|hello|hey)[,!. ]*)?(?:please\s+)?(?:i\s*(?:want|wanna|would like|'?d like|need)\s*(?:to\s*)?|can i\s*|how (?:do|can) i\s*|let me\s*)?(?:buy|purchase|recharge|top[ -]?up|make (?:a )?purchase)(?:\s+(?:something|it|now|here|from here|from you|in here|on whatsapp|here on whatsapp|please|directly|in this chat))*\s*[.!?]*\s*$/i,
  buyWord: /\b(buy|want|wanna|need|recharge|top[ -]?up|load|get|send|purchase)\b/i,
};

const GENERIC = new Set([
  'buy',
  'want',
  'need',
  'data',
  'airtime',
  'token',
  'electricity',
  'bundle',
  'bundles',
  'plan',
  'plans',
  'naira',
  'the',
  'and',
  'for',
  'recharge',
  'subscription',
  'prepaid',
  'postpaid',
  'top',
  'card',
  'credit',
  'please',
  'from',
  'with',
  'this',
  'that',
  'here',
  'meter',
  'pay',
  'bill',
]);

const STARTER = {
  airtime: 'Buy airtime',
  data: 'Buy data',
  electricity: 'Pay electricity',
  cable: 'Pay for TV',
};

/**
 * Buttons that start a purchase, one per kind of utility the business sells ("Buy airtime",
 * "Buy data", "Pay electricity"): the first reply's suggestions on messaging channels (D-168).
 */
export async function utilityStarters(ws, limit = 3) {
  const rows = await db('products')
    .where({ workspace_id: ws.id, kind: 'utility', status: 'active' })
    .whereNull('deleted_at')
    .limit(100);
  const have = new Set(rows.map((p) => utilityOf(p).service));
  return Object.keys(STARTER)
    .filter((s) => have.has(s))
    .slice(0, limit)
    .map((s) => ({ id: `shop:usvc:${s}`, title: STARTER[s] }));
}

const SERVICE_WORDS = [
  ['airtime', /\b(airtime|credit|recharge card)\b/i],
  ['data', /\b(data|bundle|gb|mb)\b/i],
  ['electricity', /\b(token|electricity|light|nepa|prepaid|postpaid|meter|kwh)\b/i],
  ['cable', /\b(dstv|gotv|startimes|showmax|cable|tv)\b/i],
];

export async function getState(conv) {
  const row = await db('conversations').where({ id: conv.id }).first('meta');
  const s = json(row?.meta)?.utility ?? null;
  if (!s || Date.now() - s.at > TTL) return null;
  return s;
}

async function saveState(conv, state) {
  const row = await db('conversations').where({ id: conv.id }).first('meta');
  const meta = json(row?.meta) ?? {};
  if (state) meta.utility = { ...state, at: Date.now() };
  else delete meta.utility;
  await db('conversations')
    .where({ id: conv.id })
    .update({ meta: JSON.stringify(meta) });
}

async function productFor(ws, publicId) {
  const p = await db('products')
    .where({ workspace_id: ws.id, public_id: publicId, kind: 'utility', status: 'active' })
    .whereNull('deleted_at')
    .first();
  if (!p) return null;
  const full = (await catalog.hydrate([p]))[0];
  return { row: p, full, u: utilityOf(p) };
}

/**
 * Utility products a message asks for ("buy MTN airtime" → the MTN airtime product).
 * `named`: whether a word of a product's own name ("Glo", "Ikeja", "DStv") picked them.
 */
async function matchProducts(ws, text, services = servicesIn(text)) {
  const rows = await db('products')
    .where({ workspace_id: ws.id, kind: 'utility', status: 'active' })
    .whereNull('deleted_at')
    .orderBy('name')
    .limit(50);
  const list = rows.filter((p) => !services.length || services.includes(utilityOf(p).service));
  const words = (
    String(text)
      .toLowerCase()
      .match(/[a-z0-9]{2,}/g) ?? []
  ).filter((w) => !GENERIC.has(w) && !/^\d+$/.test(w));
  const named = list.filter((p) => {
    const own = p.name.toLowerCase().match(/[a-z0-9]{2,}/g) ?? [];
    return words.some((w) => own.some((o) => o === w || (w.length >= 4 && o.startsWith(w))));
  });
  if (named.length) return Object.assign(named, { named: true });
  return Object.assign(list, { named: false });
}

const servicesIn = (text) => SERVICE_WORDS.filter(([, re]) => re.test(text)).map(([s]) => s);

/** One product: start it (with what the message already says); several: ask which. */
async function startFrom(ctx, matches, t = '') {
  const { ws, channel, reply } = ctx;
  if (matches.length === 1) {
    const p = await productFor(ws, matches[0].public_id);
    const state = { p: p.full.id, v: null };
    // "Buy ₦2000 airtime for 08031234567": take what they already told us.
    const account = extractAccount(p.u, t);
    if (account && account.length >= 7) state.account = account;
    const amount = p.u.amountMode === 'custom' ? parseAmount(t.replace(account ?? '', '')) : null;
    if (amount && amount >= p.u.min && amount <= p.u.max) state.amount = amount;
    return ask(ctx, p, state);
  }
  return reply(channel, 'Sure! Which one would you like?', {
    buttons: matches.slice(0, 10).map((p) => ({
      id: `shop:util:${p.public_id}`,
      title: short(p.name, channel === 'widget' ? 40 : 20),
    })),
  });
}

function nextStep(state, p) {
  if (p.full.variants.length && !state.v) return 'plan';
  if (!state.account) return 'account';
  if (p.u.service === 'electricity' && p.u.meterType === 'ask' && !state.meterType) return 'meter';
  if (p.u.amountMode === 'custom' && !p.full.variants.length && !state.amount) return 'amount';
  return 'confirm';
}

const CANCEL = { id: 'shop:ucancel', title: 'Cancel' };

async function ask(ctx, p, state, lead = null) {
  const { ws, conv, channel, reply, contact } = ctx;
  // Check the meter / smartcard as soon as we have it (and its type), before asking for money.
  if (state.account && !state.checked && nextStep(state, p) !== 'meter') {
    const meterType = state.meterType ?? (p.u.meterType === 'ask' ? null : p.u.meterType);
    const check = await verifyAccount(ws, p.row, { account: state.account, meterType });
    if (!check.ok)
      return ask(
        ctx,
        p,
        { ...state, account: null },
        `I couldn’t find ${p.u.accountLabel.toLowerCase()} ${state.account} for ${p.full.name}. Please check it and send it again.`,
      );
    state = { ...state, checked: true, name: check.name ?? null };
    if (check.name)
      lead = `${
        lead
          ? `${lead}
`
          : ''
      }Found it: ${check.name} ✅`;
  }
  const step = nextStep(state, p);
  await saveState(conv, { ...state, step });
  const pre = lead ? `${lead}\n\n` : '';
  const cur = p.row.currency;
  if (step === 'plan') {
    const avail = p.full.variants.filter((v) => v.inStock);
    return reply(channel, `${pre}Which ${p.full.name} plan would you like?`, {
      buttons: avail.map((v) => ({
        id: `shop:util:${p.full.id}:${v.id}`,
        title: short(`${v.name} · ${v.priceLabel}`, channel === 'widget' ? 40 : 20),
      })),
    });
  }
  if (step === 'account') {
    const svc = SERVICES[p.u.service];
    const own = p.u.phoneAccount ? normalisePhone(contact?.phone_e164) : null;
    return reply(
      channel,
      `${pre}${p.full.name}: please send the ${p.u.accountLabel.toLowerCase()} you want to ${svc.verb}.`,
      {
        buttons: [
          ...(own ? [{ id: 'shop:uacct:self', title: short(`Use ${own}`, 20) }] : []),
          CANCEL,
        ],
      },
    );
  }
  if (step === 'meter')
    return reply(channel, `${pre}Is meter ${state.account} prepaid or postpaid?`, {
      buttons: [
        { id: 'shop:umeter:prepaid', title: 'Prepaid' },
        { id: 'shop:umeter:postpaid', title: 'Postpaid' },
      ],
    });
  if (step === 'amount') {
    const presets = SERVICES[p.u.service].presets
      .map((n) => n * 100)
      .filter((n) => n >= p.u.min && n <= p.u.max)
      .slice(0, 3);
    return reply(
      channel,
      `${pre}How much would you like to buy? Type any amount from ${formatMoney(p.u.min, cur)} to ${formatMoney(p.u.max, cur)}.`,
      {
        buttons: presets.map((n) => ({ id: `shop:uamt:${n}`, title: formatMoney(n, cur) })),
      },
    );
  }
  // confirm
  const variant = state.v ? p.full.variants.find((v) => v.id === state.v) : null;
  const vRow = variant
    ? await db('product_variants').where({ public_id: variant.id }).first()
    : null;
  let d;
  try {
    d = validateInputs(p.row, vRow, state);
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    const field = Object.keys(err.details?.fields ?? {})[0];
    return ask(ctx, p, { ...state, [field ?? 'account']: null }, err.message);
  }
  const check = { name: state.name ?? null };
  const total = d.amount + d.fee;
  const lines = [
    'Please confirm:',
    `• ${lineName(p.row, vRow, d)}`,
    check.name ? `• Name on it: ${check.name}` : null,
    `• Amount: ${formatMoney(d.amount, cur)}`,
    d.fee ? `• Service charge: ${formatMoney(d.fee, cur)}` : null,
    `• Total: ${formatMoney(total, cur)}`,
  ].filter(Boolean);
  return reply(channel, `${pre}${lines.join('\n')}`, {
    buttons: [
      { id: 'shop:upay', title: short(`Pay ${formatMoney(total, cur)}`, 20) },
      { id: `shop:util:${p.full.id}`, title: 'Change' },
      CANCEL,
    ],
  });
}

async function pay(ctx, p, state) {
  const { ws, conv, channel, reply, contact } = ctx;
  const vRow = state.v ? await db('product_variants').where({ public_id: state.v }).first() : null;
  let cart = await cartSvc.createCart(ws.id, {
    conversationId: conv.id,
    contactId: conv.contact_id,
    channel,
  });
  let order;
  try {
    cart = await cartSvc.setItem(cart, {
      productId: p.full.id,
      variantId: vRow?.public_id ?? null,
      qty: 1,
      inputs: { ...state, customerName: state.name },
    });
    order = await placeOrder(
      ws,
      cart,
      {
        name: contact?.name ?? null,
        phone: contact?.phone_e164 ?? (p.u.phoneAccount ? state.account : null),
        email: contact?.email ?? null,
        fulfilment: 'pickup',
      },
      { channel: channel === 'widget' ? 'widget' : channel },
    );
  } catch (err) {
    await db('carts')
      .where({ id: cart.id })
      .update({ status: 'abandoned' })
      .catch(() => {});
    if (err instanceof AppError) return reply(channel, err.message);
    throw err;
  }
  await saveState(conv, null);
  const totalLabel = formatMoney(order.total, order.currency);
  const when = p.u.delivery === 'auto' ? 'right after you pay' : 'as soon as payment is confirmed';
  try {
    const payment = await orderPayment(ws, order);
    return reply(
      channel,
      `Order #${order.number} is ready: ${totalLabel}.\nPay securely here and I’ll send your ${p.u.service === 'electricity' ? 'token' : 'confirmation'} in this chat ${when}.`,
      { link: { url: payment.checkout_url, label: `Pay ${totalLabel}` } },
    );
  } catch (err) {
    if (err.code !== 'NO_PAYMENTS') throw err;
    return reply(
      channel,
      `Order #${order.number} is placed (${totalLabel}). We’ll send you how to pay shortly, then your ${p.u.service === 'electricity' ? 'token' : 'recharge'} right here.`,
      { link: { url: orderUrl(order), label: `Order #${order.number}` } },
    );
  }
}

/** Start buying a product: from a button, or from words that matched one. */
async function start(ctx, p, variantId = null) {
  if (!p) return ctx.reply(ctx.channel, 'Sorry, that isn’t available any more.');
  return ask(ctx, p, { p: p.full.id, v: variantId });
}

/**
 * Handle a utility button tap or a message during the flow (or one that starts it).
 * @returns {Promise<null | {body:string, payload:object}>}
 */
export async function utilityChat(ctx) {
  try {
    return await utilityStep(ctx);
  } catch (err) {
    // Never leave the customer with a bare "Something went wrong": keep the purchase open and say
    // what to do next (a slow or failing provider check, a hiccup saving the order, …).
    logger.warn({ err: err.message, code: err.code }, 'utility chat step failed');
    const state = await getState(ctx.conv).catch(() => null);
    if (!state && !ctx.id?.startsWith('shop:u')) throw err;
    const p = state ? await productFor(ctx.ws, state.p).catch(() => null) : null;
    const step = p ? nextStep(state, p) : null;
    const label = p?.u?.accountLabel?.toLowerCase() ?? 'details';
    const text =
      err instanceof AppError
        ? `${err.message} Please try again, or type cancel.`
        : step === 'account' || step === 'meter' || (state?.account && !state?.checked)
          ? `Sorry, I couldn’t check that ${label} just now. Please send it again in a moment, or type cancel.`
          : 'Sorry, I couldn’t finish that step just now. Please try again in a moment, or type cancel.';
    return ctx.reply(ctx.channel, text, { buttons: [CANCEL] });
  }
}

async function utilityStep(ctx) {
  const { ws, conv, id, text, channel, reply } = ctx;
  if (id?.startsWith('shop:util:')) {
    const [, , pid, vid] = id.split(':');
    return start(ctx, await productFor(ws, pid), vid ?? null);
  }
  if (id?.startsWith('shop:usvc:')) {
    const service = id.split(':')[2];
    const list = await matchProducts(ws, '', [service]);
    if (!list.length) return start(ctx, null);
    await saveState(conv, null);
    return startFrom(ctx, list);
  }
  const state = await getState(conv);
  if (id === 'shop:ucancel' || (state && !id && RE.cancel.test(text ?? ''))) {
    await saveState(conv, null);
    return reply(channel, 'No problem, I’ve cancelled that. Anything else I can help with?');
  }
  if (id?.startsWith('shop:u')) {
    if (!state) return reply(channel, 'That request expired. Tell me what you’d like to buy.');
    const p = await productFor(ws, state.p);
    if (!p) return start(ctx, null);
    const [, action, value] = id.split(':');
    if (action === 'uacct')
      return ask(ctx, p, { ...state, account: normalisePhone(ctx.contact?.phone_e164) });
    if (action === 'umeter') return ask(ctx, p, { ...state, meterType: value, checked: false });
    if (action === 'uamt') return ask(ctx, p, { ...state, amount: Number(value) });
    if (action === 'upay') {
      if (nextStep(state, p) !== 'confirm' || state.step !== 'confirm') return ask(ctx, p, state);
      return pay(ctx, p, state);
    }
    return null;
  }
  if (id) return null;
  const t = String(text ?? '');

  if (state) {
    const p = await productFor(ws, state.p);
    if (!p) {
      await saveState(conv, null);
      return null;
    }
    const step = nextStep(state, p);
    if (step === 'account') {
      const account = extractAccount(p.u, t);
      if (account) return ask(ctx, p, { ...state, account, checked: false });
      // A question instead of a number: let the assistant answer it, and keep the purchase open.
      if (t.trim().split(/\s+/).length > 3) return null;
      return reply(
        channel,
        `That doesn’t look like ${SERVICES[p.u.service].hint}. Please send it again, or type cancel.`,
        { buttons: [CANCEL] },
      );
    }
    if (step === 'meter') {
      if (/post/i.test(t)) return ask(ctx, p, { ...state, meterType: 'postpaid' });
      if (/pre/i.test(t)) return ask(ctx, p, { ...state, meterType: 'prepaid' });
      return null;
    }
    if (step === 'amount') {
      const amount = parseAmount(t);
      if (amount) return ask(ctx, p, { ...state, amount });
      if (t.trim().split(/\s+/).length > 3) return null;
      return ask(ctx, p, state, 'Please type the amount as a number, like 5000.');
    }
    if (step === 'confirm' && RE.yes.test(t)) return pay(ctx, p, state);
    if (step === 'confirm' && parseAmount(t) && p.u.amountMode === 'custom' && !state.v)
      return ask(ctx, p, { ...state, amount: parseAmount(t) }, 'Updated the amount.');
    return null;
  }

  // "I want to buy from here": show what can be bought (D-168).
  if (RE.buyAny.test(t)) {
    const starters = await utilityStarters(ws, 10);
    if (!starters.length) return null;
    return reply(channel, 'Sure! What would you like to buy?', { buttons: starters });
  }
  const services = servicesIn(t);
  const matches = await matchProducts(ws, t, services);
  if (!matches.length) return null;
  const words = t.trim().split(/\s+/).length;
  // "How much is MTN airtime?" is a question: the assistant answers it with the product card.
  const question = /\?|^\s*(how|what|which|when|where|why|do|does|is|are|can|could)\b/i.test(t);
  const wants =
    RE.intent.test(t) ||
    // "500 glo airtime", "glo airtime", "I want to glo", "mtn 1000": a product's own name with a
    // kind of utility, an amount or a buying word (D-168).
    (!question &&
      matches.named &&
      (services.length > 0 || /\d/.test(t) || RE.buyWord.test(t)) &&
      words <= 12) ||
    // "airtime", "data please"
    (!question && services.length > 0 && words <= 3);
  if (!wants) return null;
  return startFrom(ctx, matches, t);
}

const ABOUT_BUYING =
  /\b(buy|purchase|recharge|top[ -]?up|load|airtime|credit|data|bundle|token|electricity|light|nepa|meter|dstv|gotv|startimes|cable|subscription|price|how much|pay|order|sell|link|website|app|login|log in)\b/i;

/**
 * Prompt facts for a business that sells utilities in the chat (D-168): the AI must never send
 * the customer to a website or login to buy, or collect the details itself; the purchase steps
 * run here when the customer taps Buy now or types what they want.
 */
export async function utilitySalesContext({ workspace, text, channel }) {
  if (channel === 'voice' || !ABOUT_BUYING.test(String(text ?? ''))) return [];
  const starters = await utilityStarters(workspace, 10);
  if (!starters.length) return [];
  const kinds = starters.map((b) => b.title.replace(/^(Buy|Pay for|Pay) /, '')).join(', ');
  return [
    {
      key: 'live:utility-sales',
      kind: 'live',
      id: 0,
      title: 'Buying in this chat',
      url: null,
      sourceType: 'catalog',
      text:
        `Customers buy ${kinds} right here in this chat, and it is delivered instantly after payment. ` +
        'To buy, the customer taps "Buy now" under a product, or types what they want in one message, ' +
        'for example: "buy 500 Glo airtime for 08012345678". The chat then asks for anything missing ' +
        'and sends a secure payment link. Never tell the customer to buy on a website, in an app or ' +
        'by logging in somewhere, and never say purchases can’t be made in this chat. Don’t collect ' +
        'their phone number, meter number or amount yourself; ask them to type their request like the example.',
      score: 1,
      cos: null,
    },
  ];
}
