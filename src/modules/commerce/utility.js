/**
 * Utility products (D-110): electricity tokens, airtime, data bundles, TV subscriptions and other
 * bills. A product with kind 'utility' keeps its settings in products.utility. The customer gives an
 * account (meter, phone, smartcard), maybe a meter type and an amount; after payment the order line is
 * delivered automatically through the business's VTU provider or by the team typing in the token.
 *
 * This file has no heavy imports (catalog and cart use it). Fulfilment is in utility-fulfil.js,
 * the chat flow in utility-chat.js.
 */
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { formatMoney } from '../../lib/money.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const minor = z.number().int().min(0).max(1e13);

/**
 * What each kind of utility asks for. `providers` are VTpass service IDs (their docs list one per
 * biller, e.g. eko-electric, portharcourt-electric); the business can type any other ID.
 */
export const SERVICES = {
  electricity: {
    label: 'Electricity token',
    account: 'Meter number',
    verb: 'buy a token for',
    pattern: /^\d{6,13}$/,
    hint: 'a 6–13 digit meter number',
    presets: [1000, 2000, 5000, 10000],
    providers: [
      ['ikeja-electric', 'Ikeja Electric (IKEDC)'],
      ['eko-electric', 'Eko Electric (EKEDC)'],
      ['abuja-electric', 'Abuja Electric (AEDC)'],
      ['kano-electric', 'Kano Electric (KEDCO)'],
      ['portharcourt-electric', 'Port Harcourt Electric (PHED)'],
      ['jos-electric', 'Jos Electric (JED)'],
      ['kaduna-electric', 'Kaduna Electric (KAEDCO)'],
      ['enugu-electric', 'Enugu Electric (EEDC)'],
      ['ibadan-electric', 'Ibadan Electric (IBEDC)'],
      ['benin-electric', 'Benin Electric (BEDC)'],
      ['aba-electric', 'Aba Power (ABA)'],
      ['yola-electric', 'Yola Electric (YEDC)'],
    ],
  },
  airtime: {
    label: 'Airtime',
    account: 'Phone number',
    verb: 'recharge',
    phone: true,
    hint: 'a phone number',
    presets: [100, 200, 500, 1000],
    providers: [
      ['mtn', 'MTN airtime'],
      ['airtel', 'Airtel airtime'],
      ['glo', 'Glo airtime'],
      ['etisalat', '9mobile airtime'],
    ],
  },
  data: {
    label: 'Data bundle',
    account: 'Phone number',
    verb: 'send data to',
    phone: true,
    hint: 'a phone number',
    presets: [500, 1000, 2000, 5000],
    providers: [
      ['mtn-data', 'MTN data'],
      ['airtel-data', 'Airtel data'],
      ['glo-data', 'Glo data'],
      ['etisalat-data', '9mobile data'],
      ['smile-direct', 'Smile'],
      ['spectranet', 'Spectranet'],
    ],
  },
  cable: {
    label: 'TV subscription',
    account: 'Smartcard / IUC number',
    verb: 'renew',
    pattern: /^\d{8,12}$/,
    hint: 'an 8–12 digit smartcard or IUC number',
    presets: [5000, 10000, 15000],
    providers: [
      ['dstv', 'DStv'],
      ['gotv', 'GOtv'],
      ['startimes', 'StarTimes'],
      ['showmax', 'Showmax'],
    ],
  },
  other: {
    label: 'Other bill or PIN',
    account: 'Account number',
    verb: 'pay for',
    pattern: /^[A-Za-z0-9-]{3,30}$/,
    hint: 'the account or reference number',
    presets: [1000, 2000, 5000],
    providers: [],
  },
};

export const utilitySchema = z.object({
  service: z.enum(Object.keys(SERVICES)).default('electricity'),
  /** What we call the account to the customer (defaults per service, e.g. "Meter number"). */
  accountLabel: z.string().trim().max(40).nullish(),
  /** Electricity: sell prepaid, postpaid, or ask the customer. */
  meterType: z.enum(['prepaid', 'postpaid', 'ask']).default('prepaid'),
  /** custom: the customer types any amount between min and max; fixed: the price (or a plan/variant). */
  amountMode: z.enum(['custom', 'fixed']).default('custom'),
  min: minor.nullish(),
  max: minor.nullish(),
  /** A service charge added to every purchase (minor units). */
  fee: minor.default(0),
  /** manual: the team types the token/confirms; auto: bought from the connected provider wallet. */
  delivery: z.enum(['manual', 'auto']).default('manual'),
  /** Provider service ID (e.g. ikeja-electric, mtn, mtn-data, dstv). */
  serviceId: z.string().trim().max(60).nullish(),
  /** Shown to the customer with the token, e.g. "Type the 20 digits on your meter keypad". */
  instructions: z.string().trim().max(300).nullish(),
});

export const DEFAULT_MIN = 10000; // ₦100
export const DEFAULT_MAX = 10000000; // ₦100,000

/** A product's utility settings (filled with defaults), or null for other kinds. */
export function utilityOf(p) {
  if (!p || p.kind !== 'utility') return null;
  const raw = json(p.utility) ?? {};
  const u = utilitySchema.parse(raw);
  const svc = SERVICES[u.service];
  return {
    ...u,
    accountLabel: u.accountLabel || svc.account,
    min: u.min ?? DEFAULT_MIN,
    max: u.max ?? DEFAULT_MAX,
    serviceLabel: svc.label,
    phoneAccount: Boolean(svc.phone),
  };
}

/** Range text for cards: "₦100 – ₦100,000" (custom) or null. */
export function rangeLabel(u, currency) {
  if (!u || u.amountMode !== 'custom') return null;
  return `${formatMoney(u.min, currency)} – ${formatMoney(u.max, currency)}`;
}

/** Normalise a phone typed by a customer ("+234 803…", "0803-…") to local digits when Nigerian. */
export function normalisePhone(s) {
  let d = String(s ?? '').replace(/[^\d+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (/^234\d{10}$/.test(d)) d = `0${d.slice(3)}`;
  return /^\d{7,15}$/.test(d) ? d : null;
}

/** Pull the account number out of a chat message ("my meter is 4501 2345 678"). */
export function extractAccount(u, text) {
  const s = String(text ?? '');
  if (u.phoneAccount) {
    const m = /\+?\d[\d\s-]{6,17}\d/.exec(s);
    return m ? normalisePhone(m[0]) : null;
  }
  if (u.service === 'other') {
    const m = /[A-Za-z0-9-]{3,30}/.exec(s.replace(/\s+/g, ''));
    return m ? m[0] : null;
  }
  const m = /\d[\d\s-]{4,20}\d/.exec(s);
  return m ? m[0].replace(/[\s-]/g, '') : null;
}

/** "5000", "₦5,000", "5k", "N 2,500.50" → minor units, or null. */
export function parseAmount(text) {
  const m = /(\d[\d,]*(?:\.\d{1,2})?)\s*(k|thousand)?\b/i.exec(String(text ?? ''));
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, '')) * (m[2] ? 1000 : 1);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : null;
}

const fieldError = (field, message) =>
  new AppError('VALIDATION_FAILED', message, 422, { details: { fields: { [field]: message } } });

/**
 * Check what the customer entered for a utility product and return the line details kept on the
 * cart item and order line. `variant` is the chosen plan (its SKU is the provider plan code).
 * @returns {{service:string, serviceId:string|null, accountLabel:string, account:string,
 *   meterType:string|null, amount:number, fee:number, variationCode:string|null, plan:string|null,
 *   customerName:string|null}}
 */
export function validateInputs(p, variant, input = {}) {
  const u = utilityOf(p);
  const svc = SERVICES[u.service];
  const raw = String(input.account ?? '').trim();
  const account = u.phoneAccount
    ? normalisePhone(raw)
    : u.service === 'other'
      ? raw
      : raw.replace(/[\s-]/g, '');
  if (!account || (svc.pattern && !svc.pattern.test(account)))
    throw fieldError('account', `Enter ${svc.hint}.`);
  let meterType = null;
  if (u.service === 'electricity') {
    meterType = u.meterType === 'ask' ? input.meterType : u.meterType;
    if (!['prepaid', 'postpaid'].includes(meterType))
      throw fieldError('meterType', 'Choose prepaid or postpaid.');
  }
  let amount;
  if (u.amountMode === 'custom' && !variant) {
    amount = Math.round(Number(input.amount));
    if (!Number.isFinite(amount) || amount <= 0) throw fieldError('amount', 'Enter an amount.');
    const cur = p.currency ?? 'NGN';
    if (amount < u.min || amount > u.max)
      throw fieldError(
        'amount',
        `Choose an amount between ${formatMoney(u.min, cur)} and ${formatMoney(u.max, cur)}.`,
      );
  } else amount = Number(variant?.price ?? p.price);
  return {
    service: u.service,
    serviceId: u.serviceId ?? null,
    accountLabel: u.accountLabel,
    account,
    meterType,
    amount,
    fee: Number(u.fee ?? 0),
    variationCode: variant?.sku ?? null,
    plan: variant?.name ?? null,
    customerName: input.customerName ? String(input.customerName).slice(0, 120) : null,
    instructions: u.instructions ?? null,
  };
}

/** Line name on carts, orders and receipts: "Ikeja Electric token · Meter 45012345678". */
export function lineName(p, variant, d) {
  const meter = d.meterType && d.meterType !== 'prepaid' ? ` (${d.meterType})` : '';
  return `${p.name}${variant ? ` (${variant.name})` : ''} · ${d.accountLabel} ${d.account}${meter}`;
}

/** The customer message that hands over a delivered purchase. */
export function deliveryText(item, d, delivery, currency) {
  const amount = formatMoney(d.amount, currency);
  const lines = [];
  if (d.service === 'electricity') {
    lines.push(
      delivery.token
        ? `⚡ Your electricity token for meter ${d.account}:\n${delivery.token}`
        : `⚡ ${amount} of electricity has been paid to meter ${d.account}.`,
    );
    if (delivery.units) lines.push(`Units: ${delivery.units} kWh`);
  } else if (d.service === 'airtime') lines.push(`✅ ${amount} airtime sent to ${d.account}.`);
  else if (d.service === 'data')
    lines.push(`✅ ${d.plan ? `${d.plan} data` : `${amount} data`} sent to ${d.account}.`);
  else if (d.service === 'cable')
    lines.push(`📺 ${d.plan ?? item.name.split(' · ')[0]} is active on smartcard ${d.account}.`);
  else lines.push(`✅ ${item.name.split(' · ')[0]} for ${d.account} is done.`);
  if (delivery.token && d.service !== 'electricity') lines.push(`PIN / code: ${delivery.token}`);
  if (delivery.note) lines.push(delivery.note);
  if (delivery.reference) lines.push(`Reference: ${delivery.reference}`);
  if (d.instructions) lines.push(d.instructions);
  return lines.join('\n');
}
