/**
 * Platform billing (D-071..D-073): subscriptions, plan changes with proration, coupons, invoices,
 * hosted payments through the platform's gateways, saved-card renewals, dunning, cancellation with
 * a retention offer, recurring add-ons and one-off top-ups, and voice-minute overage.
 *
 * Money moves only after the gateway confirms it server-to-server (verify API), whether we heard
 * about the payment from a webhook or from the customer's return redirect.
 */
import crypto from 'node:crypto';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { encrypt, decrypt } from '../../lib/crypto.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import { formatMoney } from '../../lib/money.js';
import { emit } from '../../lib/events.js';
import { getSetting } from '../platform/settings.service.js';
import { sendTemplate } from '../mail/mailer.js';
import { notifyWorkspace } from '../notifications/service.js';
import { billingAlert } from './outreach.js';
import { billingDriver, configuredGateways } from '../../adapters/billing/index.js';
import { monthKey, effectiveLimits, usage, voiceSplit, splitsNg } from './limits.js';

const DAY = 86400_000;
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const base = () => env.APP_URL.replace(/\/$/, '');
export const demoBillingAllowed = () => env.DEMO_MODE !== 'off';

export const billingCurrency = (ws) => (['NGN', 'USD'].includes(ws.currency) ? ws.currency : 'USD');
export const planPrice = (plan, interval, currency) =>
  Number(json(plan.prices)?.[currency]?.[interval] ?? 0);
const monthlyEquivalent = (plan, interval, currency) =>
  interval === 'yearly'
    ? planPrice(plan, 'yearly', currency) / 12
    : planPrice(plan, 'monthly', currency);

export function addMonths(date, n) {
  const d = new Date(date);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}
export const periodEnd = (start, interval) => addMonths(start, interval === 'yearly' ? 12 : 1);

const wsPath = (ws, path = 'billing') => `${base()}/app/w/${ws.public_id}/${path}`;

// ---------------------------------------------------------------- subscriptions

/** The workspace's subscription row, created on first use from its plan and trial. */
export async function subscriptionFor(ws) {
  const s = await db('subscriptions').where({ workspace_id: ws.id }).first();
  if (s) return s;
  const plan = await db('plans').where({ id: ws.plan_id }).first();
  const currency = billingCurrency(ws);
  const paid = planPrice(plan, 'monthly', currency) > 0;
  const managed =
    ws.agency_id && !(await db('agencies').where({ billing_workspace_id: ws.id }).first('id'));
  const trialEnd = ws.trial_ends_at ? new Date(ws.trial_ends_at) : null;
  const row = {
    public_id: newPublicId(),
    workspace_id: ws.id,
    plan_id: plan.id,
    currency,
    status: managed
      ? 'agency'
      : !paid
        ? 'free'
        : trialEnd && trialEnd > new Date()
          ? 'trialing'
          : 'active',
    trial_end: paid && !managed ? trialEnd : null,
    current_period_start: paid ? (ws.created_at ?? new Date()) : null,
    current_period_end: paid
      ? trialEnd && trialEnd > new Date()
        ? trialEnd
        : periodEnd(new Date(), 'monthly')
      : null,
  };
  await db('subscriptions').insert(row).onConflict('workspace_id').ignore();
  return db('subscriptions').where({ workspace_id: ws.id }).first();
}

export async function gatewayFor(currency) {
  const cfg = await getSetting('billing');
  const configured = await configuredGateways();
  const order = cfg.gatewayOrder?.[currency] ?? [];
  const g = order.find((x) => configured.includes(x));
  if (g) return g;
  if (demoBillingAllowed()) return 'demo';
  throw new AppError(
    'BILLING_UNAVAILABLE',
    'Online payments aren’t set up yet. Please contact support to change your plan.',
    503,
  );
}

// ---------------------------------------------------------------- coupons

export async function findCoupon(code, { ws = null, planCode = null } = {}) {
  const bad = (m) => new AppError('COUPON_INVALID', m, 422, { details: { fields: { coupon: m } } });
  const c = await db('billing_coupons')
    .where({
      code: String(code ?? '')
        .trim()
        .toUpperCase(),
      active: true,
    })
    .first();
  if (!c) throw bad('That code isn’t valid.');
  if (c.expires_at && new Date(c.expires_at) < new Date()) throw bad('That code has expired.');
  if (c.max_redemptions != null && c.redemptions >= c.max_redemptions)
    throw bad('That code has been fully used.');
  const plans = json(c.plan_codes);
  if (plans?.length && planCode && !plans.includes(planCode))
    throw bad('That code doesn’t apply to this plan.');
  if (
    ws &&
    (await db('coupon_redemptions').where({ coupon_id: c.id, workspace_id: ws.id }).first())
  )
    throw bad('You’ve already used this code.');
  return c;
}

export function discountFor(coupon, amount, currency) {
  if (!coupon || amount <= 0) return 0;
  if (coupon.percent_off) return Math.round((amount * coupon.percent_off) / 100);
  return Math.min(amount, Number(json(coupon.amount_off)?.[currency] ?? 0));
}

export function couponLabel(c, currency) {
  if (!c) return null;
  const off = c.percent_off
    ? `${c.percent_off}% off`
    : `${formatMoney(json(c.amount_off)?.[currency] ?? 0, currency)} off`;
  const how =
    c.duration === 'forever'
      ? 'every payment'
      : c.duration === 'repeating'
        ? `for ${c.duration_months} month${c.duration_months === 1 ? '' : 's'}`
        : 'the first payment';
  return `${off} ${how}`;
}

// ---------------------------------------------------------------- invoices

async function customerDetails(ws) {
  const b = json(ws.settings)?.billing ?? {};
  const owner = await db('workspace_members as m')
    .join('users as u', 'u.id', 'm.user_id')
    .where({ 'm.workspace_id': ws.id, 'm.role': 'owner' })
    .first('u.email', 'u.name');
  return {
    name: b.legalName || ws.name,
    email: b.email || owner?.email || null,
    address: b.address || null,
    taxId: b.taxId || null,
    contact: owner?.name ?? null,
  };
}

async function sellerDetails() {
  const [brand, cfg] = await Promise.all([getSetting('branding'), getSetting('billing')]);
  return {
    name: brand.legalEntity || brand.name,
    brand: brand.name,
    address: brand.address || null,
    email: brand.supportEmail || null,
    taxId: cfg.sellerTaxId || null,
    taxName: cfg.taxName || 'Tax',
    taxRate: Number(cfg.taxRate ?? 0),
  };
}

async function nextNumber(trx) {
  const cfg = await getSetting('billing');
  const prefix = `${cfg.invoicePrefix || 'INV'}-${new Date().getUTCFullYear()}-`;
  const last = await trx('invoices')
    .where('number', 'like', `${prefix}%`)
    .orderBy('id', 'desc')
    .forUpdate()
    .first('number');
  const n = last ? Number(last.number.slice(prefix.length)) + 1 : 1;
  return `${prefix}${String(n).padStart(5, '0')}`;
}

/** lines: [{ description, quantity, unitAmount, amount, kind }] (amounts in minor units, may be negative for credits). */
export async function createInvoice(
  ws,
  {
    kind,
    currency,
    lines,
    discount = 0,
    meta = {},
    periodStart = null,
    periodEnd: pEnd = null,
    dueAt = null,
  },
) {
  const seller = await sellerDetails();
  const subtotal = lines.reduce((s, l) => s + l.amount, 0);
  const disc = Math.min(Math.max(0, discount), Math.max(0, subtotal));
  const tax = Math.round((Math.max(0, subtotal - disc) * seller.taxRate) / 100);
  const total = Math.max(0, subtotal - disc + tax);
  const customer = await customerDetails(ws);
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.transaction(async (trx) => {
        const number = await nextNumber(trx);
        const publicId = newPublicId();
        await trx('invoices').insert({
          public_id: publicId,
          workspace_id: ws.id,
          number,
          status: 'open',
          kind,
          currency,
          subtotal,
          discount: disc,
          tax,
          total,
          lines: JSON.stringify(lines),
          customer: JSON.stringify(customer),
          seller: JSON.stringify(seller),
          meta: JSON.stringify(meta),
          period_start: periodStart,
          period_end: pEnd,
          due_at: dueAt ?? new Date(),
          pay_token: crypto.randomBytes(16).toString('hex'),
        });
        return trx('invoices').where({ public_id: publicId }).first();
      });
    } catch (err) {
      if (err.code !== 'ER_DUP_ENTRY' || attempt >= 3) throw err;
    }
  }
}

export function serializeInvoice(i) {
  return {
    id: i.public_id,
    number: i.number,
    status: i.status,
    kind: i.kind,
    currency: i.currency,
    subtotal: Number(i.subtotal),
    discount: Number(i.discount),
    tax: Number(i.tax),
    total: Number(i.total),
    totalLabel: formatMoney(i.total, i.currency),
    lines: json(i.lines) ?? [],
    customer: json(i.customer),
    seller: json(i.seller),
    periodStart: i.period_start,
    periodEnd: i.period_end,
    dueAt: i.due_at,
    paidAt: i.paid_at,
    payUrl: i.status === 'open' ? `${base()}/billing/invoice/${i.pay_token}` : null,
    pdfUrl: `${base()}/billing/invoice/${i.pay_token}.pdf`,
    createdAt: i.created_at,
  };
}

// ---------------------------------------------------------------- payment methods

export function serializeMethod(m) {
  return {
    id: m.public_id,
    gateway: m.gateway,
    kind: m.kind,
    brand: m.brand,
    last4: m.last4,
    expMonth: m.exp_month,
    expYear: m.exp_year,
    isDefault: Boolean(m.is_default),
    label: `${m.brand ? m.brand[0].toUpperCase() + m.brand.slice(1) : 'Card'} ending ${m.last4 ?? '••••'}`,
  };
}
const methodToken = (m) => {
  try {
    return JSON.parse(decrypt(m.token_enc));
  } catch {
    return {};
  }
};

async function saveMethod(ws, gateway, m) {
  if (!m?.token || !m.reusable) return null;
  const existing = await db('payment_methods')
    .where({ workspace_id: ws.id, gateway, last4: m.last4 ?? null, status: 'active' })
    .where({ exp_month: m.expMonth ?? null, exp_year: m.expYear ?? null })
    .first();
  await db('payment_methods').where({ workspace_id: ws.id }).update({ is_default: false });
  const row = {
    token_enc: encrypt(JSON.stringify({ token: m.token, customerRef: m.customerRef ?? null })),
    customer_ref: m.customerRef ?? null,
    email: m.email ?? null,
    brand: m.brand ?? null,
    last4: m.last4 ?? null,
    exp_month: m.expMonth ?? null,
    exp_year: m.expYear ?? null,
    kind: m.kind ?? 'card',
    is_default: true,
  };
  let id = existing?.id;
  if (existing) await db('payment_methods').where({ id }).update(row);
  else
    [id] = await db('payment_methods').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      gateway,
      ...row,
    });
  await db('subscriptions').where({ workspace_id: ws.id }).update({ payment_method_id: id });
  return id;
}

export async function defaultMethod(ws) {
  const sub = await subscriptionFor(ws);
  const q = db('payment_methods').where({ workspace_id: ws.id, status: 'active', reusable: true });
  return (
    (sub.payment_method_id ? q.clone().where({ id: sub.payment_method_id }).first() : null) ??
    q.orderBy('is_default', 'desc').first()
  );
}

// ---------------------------------------------------------------- paying

/** A hosted payment page for an open invoice (the card is saved for renewals). */
export async function startCheckout(ws, invoice, { returnPath = 'billing' } = {}) {
  if (invoice.status !== 'open')
    throw new AppError('INVOICE_CLOSED', 'This invoice is already settled.', 409);
  if (Number(invoice.total) === 0) {
    await markInvoicePaid(invoice);
    return { paid: true };
  }
  const gateway = await gatewayFor(invoice.currency);
  const driver = await billingDriver(gateway);
  const reference = `sub_${newPublicId().toLowerCase()}`;
  const customer = json(invoice.customer) ?? {};
  const stripeCustomer =
    gateway === 'stripe'
      ? (
          await db('payment_methods')
            .where({ workspace_id: ws.id, gateway: 'stripe' })
            .whereNotNull('customer_ref')
            .first('customer_ref')
        )?.customer_ref
      : null;
  const brand = (await getSetting('branding')).name;
  const { url, providerRef } = await driver.checkout({
    reference,
    amount: Number(invoice.total),
    currency: invoice.currency,
    email: customer.email,
    name: customer.name,
    brand,
    description: `${brand} ${invoiceDescription(invoice)} (${invoice.number})`,
    returnUrl: `${base()}/billing/return/${reference}?to=${encodeURIComponent(returnPath)}`,
    customerRef: stripeCustomer,
  });
  if (!url)
    throw new AppError(
      'PAYMENT_START_FAILED',
      'We couldn’t open the payment page. Please try again.',
      502,
    );
  await db('billing_payments').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    invoice_id: invoice.id,
    gateway,
    reference,
    method: 'checkout',
    amount: invoice.total,
    currency: invoice.currency,
    checkout_url: url,
    provider_ref: providerRef,
  });
  return { url, reference };
}

/** Charge the saved card (renewals, or "pay with my saved card"). */
export async function chargeSaved(ws, invoice, method) {
  const t = methodToken(method);
  const reference = `ren_${newPublicId().toLowerCase()}`;
  const [pid] = await db('billing_payments').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    invoice_id: invoice.id,
    gateway: method.gateway,
    reference,
    method: 'saved',
    amount: invoice.total,
    currency: invoice.currency,
  });
  await db('invoices').where({ id: invoice.id }).increment('attempts', 1);
  const driver = await billingDriver(method.gateway);
  const brand = (await getSetting('branding')).name;
  let r;
  try {
    r = await driver.chargeSaved({
      token: t.token,
      customerRef: t.customerRef ?? method.customer_ref,
      email: method.email ?? json(invoice.customer)?.email,
      last4: method.last4,
      amount: Number(invoice.total),
      currency: invoice.currency,
      country: ws.country,
      reference,
      description: `${brand} ${invoiceDescription(invoice)} (${invoice.number})`,
      returnUrl: `${base()}/billing/return/${reference}`,
    });
  } catch (err) {
    r = { status: 'failed', failure: err.message };
  }
  const payment = await db('billing_payments').where({ id: pid }).first();
  if (r.status === 'succeeded') {
    await db('billing_payments')
      .where({ id: pid })
      .update({ provider_ref: r.providerRef ?? null });
    await succeed(payment);
  } else {
    await db('billing_payments')
      .where({ id: pid })
      .update({
        status:
          r.status === 'requires_action'
            ? 'requires_action'
            : r.status === 'pending'
              ? 'pending'
              : 'failed',
        failure: r.failure?.slice(0, 300) ?? null,
        provider_ref: r.providerRef ?? null,
        checkout_url: r.actionUrl ?? null,
      });
    await db('invoices')
      .where({ id: invoice.id })
      .update({ last_error: r.failure?.slice(0, 300) ?? null });
  }
  return { ...r, reference };
}

/** Re-check a payment with the gateway (server-to-server) and settle it. */
export async function confirmPayment(payment) {
  if (payment.status === 'succeeded') return payment;
  // Stripe off-session charges settle synchronously (their status came back from the charge call).
  if (payment.method === 'saved' && payment.gateway === 'stripe') return payment;
  const driver = await billingDriver(payment.gateway);
  let v;
  try {
    v = await driver.verify({ ...payment, raw: json(payment.raw) });
  } catch (err) {
    logger.warn({ err, reference: payment.reference }, 'billing verify failed');
    return payment;
  }
  if (v.status === 'succeeded') {
    // The amount and currency must come back from the gateway and match (D-205): a missing amount
    // used to skip the check.
    if (
      !Number.isFinite(Number(v.amount)) ||
      v.amount == null ||
      Number(v.amount) < Number(payment.amount) ||
      String(v.currency ?? '').toUpperCase() !== String(payment.currency).toUpperCase() ||
      (v.reference && String(v.reference) !== String(payment.reference))
    ) {
      await db('billing_payments')
        .where({ id: payment.id })
        .update({ status: 'failed', failure: 'Amount or currency mismatch' });
      logger.error({ reference: payment.reference, v }, 'billing amount mismatch');
    } else await succeed(payment, v.method);
  } else if (v.status === 'failed') {
    await db('billing_payments')
      .where({ id: payment.id })
      .whereNot('status', 'succeeded')
      .update({ status: 'failed' });
  }
  return db('billing_payments').where({ id: payment.id }).first();
}

async function succeed(payment, method = null) {
  const n = await db('billing_payments')
    .where({ id: payment.id })
    .whereNot('status', 'succeeded')
    .update({ status: 'succeeded', paid_at: new Date() });
  if (!n) return;
  const ws = await db('workspaces').where({ id: payment.workspace_id }).first();
  if (method) await saveMethod(ws, payment.gateway, method);
  const invoice = await db('invoices').where({ id: payment.invoice_id }).first();
  await markInvoicePaid(invoice);
}

export const MANUAL_METHODS = {
  transfer: 'Bank transfer',
  cash: 'Cash',
  cheque: 'Cheque',
  pos: 'POS / card terminal',
  mobile_money: 'Mobile money',
  other: 'Other',
};

/**
 * Money received outside the gateways (bank transfer, cash, cheque…), recorded by staff or by a
 * confirmed bank transfer (D-114). Marks the invoice paid and applies its effects.
 */
export async function recordManualPayment(
  invoice,
  { method = 'transfer', reference = null, note = null, userId = null, paidAt = null } = {},
) {
  if (invoice.status !== 'open')
    throw new AppError('INVOICE_CLOSED', 'This invoice is already settled.', 409);
  const ref = (reference || `man_${newPublicId().toLowerCase()}`).slice(0, 100);
  if (await db('billing_payments').where({ reference: ref }).first('id'))
    throw new AppError('DUPLICATE_REFERENCE', 'That reference was already recorded.', 409);
  await db('billing_payments').insert({
    public_id: newPublicId(),
    workspace_id: invoice.workspace_id,
    invoice_id: invoice.id,
    gateway: 'manual',
    reference: ref,
    method: method === 'transfer' ? 'transfer' : 'manual',
    status: 'succeeded',
    amount: invoice.total,
    currency: invoice.currency,
    raw: JSON.stringify({ method, label: MANUAL_METHODS[method] ?? method, note, userId }),
    paid_at: paidAt ? new Date(paidAt) : new Date(),
  });
  await markInvoicePaid(invoice);
  return db('invoices').where({ id: invoice.id }).first();
}

const invoiceDescription = (inv) => json(inv.lines)?.[0]?.description ?? 'subscription';

// ---------------------------------------------------------------- applying paid invoices

const effects = new Map();
/** Other modules (agency, referrals) can react to their own invoice actions. */
export function registerInvoiceEffect(action, fn) {
  effects.set(action, fn);
}

export async function markInvoicePaid(invoice) {
  const n = await db('invoices')
    .where({ id: invoice.id })
    .whereIn('status', ['open', 'draft'])
    .update({ status: 'paid', amount_paid: invoice.total, paid_at: new Date(), last_error: null });
  if (!n) return;
  const ws = await db('workspaces').where({ id: invoice.workspace_id }).first();
  const meta = json(invoice.meta) ?? {};
  const now = new Date();
  if (meta.action === 'subscribe') {
    const start = now;
    let end = periodEnd(start, meta.interval);
    if (meta.extendDays) end = new Date(end.getTime() + meta.extendDays * DAY);
    const coupon = meta.couponId
      ? await db('billing_coupons').where({ id: meta.couponId }).first()
      : null;
    await db('workspaces')
      .where({ id: ws.id })
      .update({ plan_id: meta.planId, trial_ends_at: null });
    await db('subscriptions')
      .where({ workspace_id: ws.id })
      .update({
        plan_id: meta.planId,
        interval: meta.interval,
        currency: invoice.currency,
        status: 'active',
        current_period_start: start,
        current_period_end: end,
        trial_end: null,
        cancel_at_period_end: false,
        canceled_at: null,
        pending_plan_id: null,
        pending_interval: null,
        dunning_attempts: 0,
        next_attempt_at: null,
        grace_until: null,
        ...(coupon
          ? {
              coupon_id: coupon.id,
              coupon_periods_left:
                coupon.duration === 'forever'
                  ? null
                  : coupon.duration === 'repeating'
                    ? Math.max(0, (coupon.duration_months ?? 1) - 1)
                    : 0,
            }
          : {}),
      });
    if (coupon) {
      await db('coupon_redemptions')
        .insert({ coupon_id: coupon.id, workspace_id: ws.id })
        .onConflict(['coupon_id', 'workspace_id'])
        .ignore();
      await db('billing_coupons').where({ id: coupon.id }).increment('redemptions', 1);
    }
  } else if (meta.action === 'renewal') {
    const sub = await db('subscriptions').where({ workspace_id: ws.id }).first();
    const start =
      sub.current_period_end &&
      new Date(sub.current_period_end) > new Date(now.getTime() - 40 * DAY)
        ? new Date(sub.current_period_end)
        : now;
    await db('subscriptions')
      .where({ workspace_id: ws.id })
      .update({
        status: 'active',
        current_period_start: start,
        current_period_end: periodEnd(start, sub.interval),
        dunning_attempts: 0,
        next_attempt_at: null,
        grace_until: null,
        ...(sub.coupon_id && sub.coupon_periods_left != null && meta.couponApplied
          ? sub.coupon_periods_left <= 0
            ? { coupon_id: null, coupon_periods_left: null }
            : { coupon_periods_left: sub.coupon_periods_left - 1 }
          : {}),
      });
  } else if (meta.action === 'addon') {
    await db('workspace_addons')
      .insert({ workspace_id: ws.id, addon_key: meta.key, quantity: meta.quantity })
      .onConflict(['workspace_id', 'addon_key'])
      .merge(['quantity']);
  } else if (meta.action === 'topup') {
    await db('credit_grants').insert({
      workspace_id: ws.id,
      metric: meta.metric,
      amount: meta.amount,
      period: monthKey(),
      source: 'topup',
      note: meta.label,
      invoice_id: invoice.id,
    });
  } else if (effects.has(meta.action)) await effects.get(meta.action)(ws, invoice, meta);

  emit('billing.invoice_paid', { workspaceId: ws.id, invoiceId: invoice.id });
  const fresh = await db('invoices').where({ id: invoice.id }).first();
  const s = serializeInvoice(fresh);
  if (Number(invoice.total) > 0 && s.customer?.email)
    sendTemplate(
      'billing_receipt',
      s.customer.email,
      {
        number: s.number,
        total: s.totalLabel,
        workspace: ws.name,
        description: invoiceDescription(fresh),
        paidAt: new Date().toISOString().slice(0, 10),
        buttonUrl: s.pdfUrl,
        buttonLabel: 'Download invoice',
      },
      { workspaceId: ws.id },
    );
  await notifyWorkspace(ws.id, ['owner', 'admin'], {
    type: 'billing',
    title: Number(invoice.total) > 0 ? `Payment received: ${s.totalLabel}` : 'Plan updated',
    body: invoiceDescription(fresh),
    link: `/app/w/${ws.public_id}/billing`,
  }).catch(() => {});
}

// ---------------------------------------------------------------- plan changes

async function paidThisPeriod(sub) {
  if (!['active', 'past_due'].includes(sub.status) || !sub.current_period_end) return 0;
  const inv = await db('invoices')
    .where({ workspace_id: sub.workspace_id, status: 'paid' })
    .whereIn('kind', ['subscription', 'change', 'renewal'])
    .orderBy('paid_at', 'desc')
    .first('meta');
  return Number(json(inv?.meta)?.planPaid ?? 0);
}

/** What changing plan would cost now (or that it happens at the end of the period). */
export async function quote(ws, { planCode, interval = 'monthly', couponCode = null }) {
  const sub = await subscriptionFor(ws);
  if (sub.status === 'agency')
    throw new AppError('AGENCY_MANAGED', 'Your agency manages this workspace’s plan.', 409);
  const plan = await db('plans').where({ code: planCode }).first();
  if (!plan) throw notFound('Plan');
  const current = await db('plans').where({ id: sub.plan_id }).first();
  const currency =
    sub.status === 'active' || sub.status === 'past_due' ? sub.currency : billingCurrency(ws);
  const price = planPrice(plan, interval, currency);
  const curPrice = monthlyEquivalent(current, sub.interval, currency);
  const isPaidNow = ['active', 'past_due'].includes(sub.status) && curPrice > 0;
  if (plan.id === current.id && interval === sub.interval && isPaidNow)
    throw new AppError('SAME_PLAN', 'You’re already on this plan.', 409);
  const warnings = await downgradeWarnings(ws, plan);
  // Free, or cheaper than now while paying: switch when the paid period ends.
  if (isPaidNow && (price === 0 || monthlyEquivalent(plan, interval, currency) < curPrice)) {
    return {
      plan: { code: plan.code, name: plan.name },
      interval,
      currency,
      effective: 'period_end',
      effectiveAt: sub.current_period_end,
      total: 0,
      totalLabel: formatMoney(0, currency),
      lines: [],
      warnings,
    };
  }
  if (price === 0) {
    return {
      plan: { code: plan.code, name: plan.name },
      interval,
      currency,
      effective: 'now',
      total: 0,
      totalLabel: formatMoney(0, currency),
      lines: [],
      warnings,
    };
  }
  const coupon = couponCode ? await findCoupon(couponCode, { ws, planCode: plan.code }) : null;
  const lines = [
    {
      kind: 'plan',
      description: `${plan.name} plan (${interval === 'yearly' ? 'yearly' : 'monthly'})`,
      quantity: 1,
      unitAmount: price,
      amount: price,
    },
  ];
  // Unused time on the current paid period becomes a credit.
  let credit = 0;
  if (isPaidNow) {
    const paid = await paidThisPeriod(sub);
    const start = new Date(sub.current_period_start).getTime();
    const end = new Date(sub.current_period_end).getTime();
    const left = Math.max(0, end - Date.now());
    credit = end > start ? Math.round((paid * left) / (end - start)) : 0;
    // Whole naira / dollars on invoices.
    credit = Math.min(Math.round(credit / 100) * 100, price);
    if (credit > 0)
      lines.push({
        kind: 'credit',
        description: `Credit for unused time on ${current.name}`,
        quantity: 1,
        unitAmount: -credit,
        amount: -credit,
      });
  }
  const discount = discountFor(coupon, price - credit, currency);
  const extendDays =
    sub.status === 'trialing' && sub.trial_end && new Date(sub.trial_end) > new Date()
      ? Math.ceil((new Date(sub.trial_end) - Date.now()) / DAY)
      : 0;
  const seller = await sellerDetails();
  const tax = Math.round(((price - credit - discount) * seller.taxRate) / 100);
  const total = price - credit - discount + tax;
  return {
    plan: { id: plan.id, code: plan.code, name: plan.name },
    interval,
    currency,
    effective: 'now',
    lines,
    subtotal: price - credit,
    discount,
    tax,
    taxName: seller.taxName,
    total,
    totalLabel: formatMoney(total, currency),
    coupon: coupon
      ? { code: coupon.code, label: couponLabel(coupon, currency), id: coupon.id }
      : null,
    extendDays,
    periodEnd: new Date(periodEnd(new Date(), interval).getTime() + extendDays * DAY),
    warnings,
  };
}

/** Things that will stop working on a smaller plan (shown before a downgrade). */
export async function downgradeWarnings(ws, plan) {
  const limits = json(plan.limits) ?? {};
  const used = await usage(ws);
  const out = [];
  const { LIMIT_LABELS } = await import('./limits.js');
  for (const key of ['bots', 'seats', 'channels', 'phone_numbers', 'client_workspaces']) {
    if (limits[key] != null && used[key] > limits[key]) {
      const [one, many] = LIMIT_LABELS[key];
      out.push(
        `You have ${used[key]} ${used[key] === 1 ? one : many}; ${plan.name} includes ${limits[key]}. Extra ones will be paused.`,
      );
    }
  }
  return out;
}

export async function changePlan(
  ws,
  user,
  { planCode, interval = 'monthly', couponCode, useSavedCard = false },
) {
  const q = await quote(ws, { planCode, interval, couponCode });
  const sub = await subscriptionFor(ws);
  const plan = await db('plans').where({ code: planCode }).first();
  if (q.effective === 'period_end') {
    await db('subscriptions').where({ id: sub.id }).update({
      pending_plan_id: plan.id,
      pending_interval: interval,
      cancel_at_period_end: false,
    });
    return { scheduled: true, effectiveAt: q.effectiveAt };
  }
  if (q.total === 0 && planPrice(plan, interval, q.currency) === 0) {
    await downgradeToFree(ws, { reason: null, email: false, planId: plan.id });
    return { changed: true };
  }
  const invoice = await createInvoice(ws, {
    kind: ['active', 'past_due'].includes(sub.status) ? 'change' : 'subscription',
    currency: q.currency,
    lines: q.lines,
    discount: q.discount,
    meta: {
      action: 'subscribe',
      planId: plan.id,
      interval,
      couponId: q.coupon?.id ?? null,
      extendDays: q.extendDays,
      planPaid: planPrice(plan, interval, q.currency) - q.discount,
      by: user?.id ?? null,
    },
  });
  // Close older unpaid plan invoices so only one is payable.
  await db('invoices')
    .where({ workspace_id: ws.id, status: 'open' })
    .whereIn('kind', ['subscription', 'change'])
    .whereNot('id', invoice.id)
    .update({ status: 'void' });
  if (useSavedCard) {
    const m = await defaultMethod(ws);
    if (m && m.gateway === (await gatewayFor(q.currency).catch(() => null))) {
      const r = await chargeSaved(ws, invoice, m);
      if (r.status === 'succeeded')
        return {
          paid: true,
          invoice: serializeInvoice(await db('invoices').where({ id: invoice.id }).first()),
        };
    }
  }
  return { ...(await startCheckout(ws, invoice)), invoice: serializeInvoice(invoice) };
}

// ---------------------------------------------------------------- downgrade, cancel

export async function downgradeToFree(ws, { reason, email = true, planId = null } = {}) {
  const free = planId ? { id: planId } : await db('plans').where({ code: 'free' }).first('id');
  await db('workspaces').where({ id: ws.id }).update({ plan_id: free.id, trial_ends_at: null });
  await db('subscriptions').where({ workspace_id: ws.id }).update({
    plan_id: free.id,
    status: 'free',
    current_period_start: null,
    current_period_end: null,
    trial_end: null,
    cancel_at_period_end: false,
    canceled_at: new Date(),
    pending_plan_id: null,
    pending_interval: null,
    coupon_id: null,
    coupon_periods_left: null,
    dunning_attempts: 0,
    next_attempt_at: null,
    grace_until: null,
    allow_overage: false,
  });
  await db('workspace_addons').where({ workspace_id: ws.id }).update({ quantity: 0 });
  await db('invoices')
    .where({ workspace_id: ws.id, status: 'open' })
    .update({ status: 'uncollectible' });
  emit('billing.downgraded', { workspaceId: ws.id });
  if (email && reason)
    await billingAlert(
      ws,
      'downgraded',
      { workspace: ws.name, reason, url: wsPath(ws, 'billing/plans') },
      { issueKey: `down:${ws.id}:${new Date().toISOString().slice(0, 10)}` },
    );
  if (email && reason) {
    const c = await customerDetails(ws);
    if (c.email)
      sendTemplate(
        'billing_downgraded',
        c.email,
        {
          workspace: ws.name,
          reason,
          buttonUrl: wsPath(ws, 'billing/plans'),
          buttonLabel: 'Choose a plan',
        },
        { workspaceId: ws.id },
      );
  }
}

export const CANCEL_REASONS = {
  too_expensive: 'It’s too expensive',
  not_using: 'We’re not using it enough',
  missing_feature: 'It’s missing something we need',
  switching: 'We’re switching to another tool',
  temporary: 'It’s temporary / seasonal',
  other: 'Something else',
};

export async function retentionOffer(ws) {
  const cfg = await getSetting('billing');
  if (!cfg.retention?.enabled || !cfg.retention.couponCode) return null;
  const sub = await subscriptionFor(ws);
  if (sub.coupon_id) return null;
  try {
    const c = await findCoupon(cfg.retention.couponCode, { ws });
    return { code: c.code, label: couponLabel(c, sub.currency) };
  } catch {
    return null;
  }
}

export async function cancel(ws, { reason, feedback = null, acceptOffer = false }) {
  const sub = await subscriptionFor(ws);
  if (!['active', 'past_due', 'trialing'].includes(sub.status))
    throw new AppError('NOT_SUBSCRIBED', 'There’s no paid plan to cancel.', 409);
  if (acceptOffer) {
    const offer = await retentionOffer(ws);
    if (!offer) throw new AppError('NO_OFFER', 'That offer isn’t available any more.', 409);
    const c = await findCoupon(offer.code, { ws });
    await db('subscriptions')
      .where({ id: sub.id })
      .update({
        coupon_id: c.id,
        coupon_periods_left:
          c.duration === 'forever' ? null : c.duration === 'repeating' ? c.duration_months : 1,
        cancel_reason: reason,
        cancel_feedback: feedback,
      });
    await db('coupon_redemptions')
      .insert({ coupon_id: c.id, workspace_id: ws.id })
      .onConflict(['coupon_id', 'workspace_id'])
      .ignore();
    await db('billing_coupons').where({ id: c.id }).increment('redemptions', 1);
    return { kept: true, offer };
  }
  if (sub.status === 'trialing') {
    await downgradeToFree(ws, { reason: null });
    await db('subscriptions')
      .where({ id: sub.id })
      .update({ cancel_reason: reason, cancel_feedback: feedback });
    return { canceled: true, effectiveAt: new Date() };
  }
  await db('subscriptions').where({ id: sub.id }).update({
    cancel_at_period_end: true,
    cancel_reason: reason,
    cancel_feedback: feedback,
    canceled_at: new Date(),
    pending_plan_id: null,
  });
  return { canceled: true, effectiveAt: sub.current_period_end };
}

export async function resume(ws) {
  const sub = await subscriptionFor(ws);
  await db('subscriptions').where({ id: sub.id }).update({
    cancel_at_period_end: false,
    canceled_at: null,
    pending_plan_id: null,
    pending_interval: null,
  });
}

// ---------------------------------------------------------------- add-ons and top-ups

export async function addonCatalog(ws) {
  const cfg = await getSetting('billing');
  const sub = await subscriptionFor(ws);
  const currency = ['active', 'past_due'].includes(sub.status) ? sub.currency : billingCurrency(ws);
  const owned = await db('workspace_addons').where({ workspace_id: ws.id });
  return Object.entries(cfg.addons ?? {}).map(([key, a]) => ({
    key,
    label: a.label,
    recurring: Boolean(a.recurring),
    limit: a.limit,
    amount: a.amount,
    price: Number(a.prices?.[currency] ?? 0),
    priceLabel: `${formatMoney(a.prices?.[currency] ?? 0, currency)}${a.recurring ? ' / month' : ''}`,
    quantity: owned.find((o) => o.addon_key === key)?.quantity ?? 0,
    currency,
  }));
}

export async function buyAddon(ws, { key, quantity = 1 }) {
  const cfg = await getSetting('billing');
  const a = cfg.addons?.[key];
  if (!a) throw notFound('Add-on');
  const sub = await subscriptionFor(ws);
  const currency = ['active', 'past_due'].includes(sub.status) ? sub.currency : billingCurrency(ws);
  const price = Number(a.prices?.[currency] ?? 0);
  if (!a.recurring) {
    const n = Math.max(1, Math.min(20, quantity));
    const invoice = await createInvoice(ws, {
      kind: 'topup',
      currency,
      lines: [
        { kind: 'topup', description: a.label, quantity: n, unitAmount: price, amount: price * n },
      ],
      meta: {
        action: 'topup',
        key,
        metric: a.limit,
        amount: a.amount * n,
        label: `${n} × ${a.label}`,
      },
    });
    return { invoice, ...(await startCheckout(ws, invoice)) };
  }
  // Recurring: `quantity` is the new total. Increases are charged for the rest of the period.
  if (!['active', 'past_due'].includes(sub.status))
    throw new AppError('PAID_PLAN_NEEDED', 'Choose a paid plan before adding extras.', 409, {
      cta: ['upgrade'],
    });
  const owned =
    (await db('workspace_addons').where({ workspace_id: ws.id, addon_key: key }).first())
      ?.quantity ?? 0;
  const next = Math.max(0, Math.min(100, quantity));
  if (next <= owned) {
    if (a.limit) {
      const { limits } = await effectiveLimits(ws);
      const used = (await usage(ws))[a.limit] ?? 0;
      if (used > limits[a.limit] - (owned - next) * a.amount)
        throw new AppError('IN_USE', `You’re using ${used}. Remove some first.`, 409);
    }
    await db('workspace_addons')
      .insert({ workspace_id: ws.id, addon_key: key, quantity: next })
      .onConflict(['workspace_id', 'addon_key'])
      .merge(['quantity']);
    return { changed: true };
  }
  const months = sub.interval === 'yearly' ? 12 : 1;
  const start = new Date(sub.current_period_start).getTime();
  const end = new Date(sub.current_period_end).getTime();
  const fraction = end > start ? Math.max(0, end - Date.now()) / (end - start) : 1;
  const unit = Math.round((price * months * fraction) / 100) * 100;
  const invoice = await createInvoice(ws, {
    kind: 'addon',
    currency,
    lines: [
      {
        kind: 'addon',
        description: `${a.label} (until ${new Date(end).toISOString().slice(0, 10)})`,
        quantity: next - owned,
        unitAmount: unit,
        amount: unit * (next - owned),
      },
    ],
    meta: { action: 'addon', key, quantity: next },
  });
  return { invoice, ...(await startCheckout(ws, invoice)) };
}

// ---------------------------------------------------------------- renewals and dunning

const extraLineProviders = [];
/** Modules (agency) can add lines to a workspace's renewal invoice. */
export function registerRenewalLines(fn) {
  extraLineProviders.push(fn);
}

export async function renewalInvoice(ws, sub) {
  const cfg = await getSetting('billing');
  const plan = await db('plans').where({ id: sub.plan_id }).first();
  const price = planPrice(plan, sub.interval, sub.currency);
  const lines = [
    {
      kind: 'plan',
      description: `${plan.name} plan (${sub.interval})`,
      quantity: 1,
      unitAmount: price,
      amount: price,
    },
  ];
  const months = sub.interval === 'yearly' ? 12 : 1;
  for (const a of await db('workspace_addons')
    .where({ workspace_id: ws.id })
    .where('quantity', '>', 0)) {
    const def = cfg.addons?.[a.addon_key];
    if (!def?.recurring) continue;
    const unit = Number(def.prices?.[sub.currency] ?? 0) * months;
    lines.push({
      kind: 'addon',
      description: def.label,
      quantity: a.quantity,
      unitAmount: unit,
      amount: unit * a.quantity,
    });
  }
  // Pay-as-you-go voice minutes for the month that just ended.
  if (sub.allow_overage) {
    const period = monthKey(new Date(new Date(sub.current_period_end).getTime() - DAY));
    const { limits } = await effectiveLimits(ws);
    const split = await voiceSplit(ws, period);
    const extra = [
      ['voice_minutes', `Extra voice minutes (${period})`, cfg.overage?.voiceMinute],
      // Nigerian lines with their own allowance (D-130) have their own rate.
      ...(splitsNg(limits)
        ? [
            [
              'voice_minutes_ng',
              `Extra Nigerian line minutes (${period})`,
              cfg.overage?.voiceMinuteNg ?? cfg.overage?.voiceMinute,
            ],
          ]
        : []),
    ];
    for (const [key, description, rates] of extra) {
      const over = Math.max(0, split[key] - (limits[key] ?? 0));
      const rate = Number(rates?.[sub.currency] ?? 0);
      if (over > 0 && rate > 0)
        lines.push({
          kind: 'usage',
          description,
          quantity: over,
          unitAmount: rate,
          amount: over * rate,
        });
    }
  }
  for (const fn of extraLineProviders) lines.push(...((await fn(ws, sub)) ?? []));
  const coupon =
    sub.coupon_id && (sub.coupon_periods_left == null || sub.coupon_periods_left > 0)
      ? await db('billing_coupons').where({ id: sub.coupon_id }).first()
      : null;
  const discount = discountFor(coupon, price, sub.currency);
  const start = new Date(sub.current_period_end);
  return createInvoice(ws, {
    kind: 'renewal',
    currency: sub.currency,
    lines,
    discount,
    periodStart: start,
    periodEnd: periodEnd(start, sub.interval),
    meta: { action: 'renewal', planPaid: price - discount, couponApplied: Boolean(coupon) },
  });
}

async function payRenewal(ws, sub, invoice) {
  if (Number(invoice.total) === 0) return markInvoicePaid(invoice);
  const method = await defaultMethod(ws);
  if (method) {
    const r = await chargeSaved(ws, invoice, method);
    if (r.status === 'succeeded') return;
    if (r.status === 'requires_action')
      return failed(ws, sub, invoice, 'Your bank asked you to confirm this payment.', {
        action: true,
      });
    return failed(ws, sub, invoice, r.failure ?? 'The card was declined.');
  }
  return failed(ws, sub, invoice, 'There’s no saved card for automatic renewals.');
}

async function failed(ws, sub, invoice, reason, { action = false } = {}) {
  const cfg = await getSetting('billing');
  const retry = cfg.retryDays ?? [1, 3, 5];
  const attempts = (sub.dunning_attempts ?? 0) + 1;
  const grace = sub.grace_until
    ? new Date(sub.grace_until)
    : new Date(Date.now() + (cfg.graceDays ?? 7) * DAY);
  const nextDays = retry[attempts - 1];
  await db('subscriptions')
    .where({ id: sub.id })
    .update({
      status: 'past_due',
      dunning_attempts: attempts,
      grace_until: grace,
      next_attempt_at: nextDays != null ? new Date(Date.now() + nextDays * DAY) : null,
    });
  const c = await customerDetails(ws);
  const plan = await db('plans').where({ id: sub.plan_id }).first('name');
  const total = formatMoney(invoice.total, invoice.currency);
  const payUrl = `${base()}/billing/invoice/${invoice.pay_token}`;
  if (c.email) {
    if (action)
      sendTemplate(
        'billing_action_required',
        c.email,
        {
          workspace: ws.name,
          plan: plan.name,
          total,
          buttonUrl: payUrl,
          buttonLabel: 'Confirm payment',
        },
        { workspaceId: ws.id },
      );
    else
      sendTemplate(
        'billing_payment_failed',
        c.email,
        {
          workspace: ws.name,
          plan: plan.name,
          total,
          reason,
          nextStep:
            nextDays != null
              ? `We’ll try again in ${nextDays} day${nextDays === 1 ? '' : 's'}, or you can pay now.`
              : 'Please pay now to keep your plan.',
          graceUntil: grace.toISOString().slice(0, 10),
          buttonUrl: payUrl,
          buttonLabel: 'Pay now',
        },
        { workspaceId: ws.id },
      );
  }
  const vars = {
    workspace: ws.name,
    plan: plan.name,
    total,
    graceUntil: grace.toISOString().slice(0, 10),
    failure: reason,
    url: payUrl,
  };
  const issue = { issueKey: `invoice:${invoice.id}`, invoiceId: invoice.id };
  if (action) await billingAlert(ws, 'action_required', vars, issue);
  // First failure: text + AI call. Later retries are covered by email; the call before grace ends follows.
  else if (attempts === 1) await billingAlert(ws, 'payment_failed', vars, issue);
  await notifyWorkspace(ws.id, ['owner', 'admin'], {
    type: 'billing',
    title: `Payment failed: ${total}`,
    body: reason,
    link: `/app/w/${ws.public_id}/billing`,
  }).catch(() => {});
}

async function sendOnce(key) {
  try {
    await db('billing_events').insert({ gateway: 'notice', event_id: key });
    return true;
  } catch {
    return false;
  }
}

/** Hourly: trials ending, renewals due, retries, grace periods, reminders. */
export async function runRenewals(now = new Date()) {
  const cfg = await getSetting('billing');
  const stats = { renewed: 0, failed: 0, downgraded: 0, reminders: 0 };
  const wsOf = (id) => db('workspaces').where({ id }).whereNull('deleted_at').first();

  // Trials that ended: move to Free (they choose a plan to continue).
  for (const sub of await db('subscriptions')
    .where({ status: 'trialing' })
    .where('trial_end', '<=', now)) {
    const ws = await wsOf(sub.workspace_id);
    if (!ws) continue;
    const plan = await db('plans').where({ id: sub.plan_id }).first('name');
    await downgradeToFree(ws, { reason: `Your free trial of ${plan.name} has ended.` });
    stats.downgraded++;
  }
  // Due renewals.
  const due = await db('subscriptions')
    .whereIn('status', ['active'])
    .whereNotNull('current_period_end')
    .where('current_period_end', '<=', now);
  for (const sub of due) {
    const ws = await wsOf(sub.workspace_id);
    if (!ws) continue;
    if (sub.cancel_at_period_end) {
      await downgradeToFree(ws, {
        reason: 'Your plan was canceled at the end of the billing period.',
      });
      stats.downgraded++;
      continue;
    }
    let s = sub;
    if (sub.pending_plan_id) {
      const next = await db('plans').where({ id: sub.pending_plan_id }).first();
      if (planPrice(next, sub.pending_interval ?? sub.interval, sub.currency) === 0) {
        await downgradeToFree(ws, { reason: null, planId: next.id });
        stats.downgraded++;
        continue;
      }
      await db('workspaces').where({ id: ws.id }).update({ plan_id: next.id });
      await db('subscriptions')
        .where({ id: sub.id })
        .update({
          plan_id: next.id,
          interval: sub.pending_interval ?? sub.interval,
          pending_plan_id: null,
          pending_interval: null,
        });
      s = await db('subscriptions').where({ id: sub.id }).first();
    }
    const open = await db('invoices')
      .where({ workspace_id: ws.id, kind: 'renewal', status: 'open' })
      .where('period_start', '>=', new Date(new Date(s.current_period_end).getTime() - 1000))
      .first();
    const invoice = open ?? (await renewalInvoice(ws, s));
    await payRenewal(ws, s, invoice);
    const after = await db('subscriptions').where({ id: sub.id }).first('status');
    if (after.status === 'active') stats.renewed++;
    else stats.failed++;
  }
  // Retries and grace periods.
  for (const sub of await db('subscriptions').where({ status: 'past_due' })) {
    const ws = await wsOf(sub.workspace_id);
    if (!ws) continue;
    const invoice = await db('invoices')
      .where({ workspace_id: ws.id, status: 'open' })
      .whereIn('kind', ['renewal'])
      .orderBy('id', 'desc')
      .first();
    if (!invoice) {
      await db('subscriptions').where({ id: sub.id }).update({
        status: 'active',
        dunning_attempts: 0,
        grace_until: null,
        next_attempt_at: null,
      });
      continue;
    }
    if (sub.grace_until && new Date(sub.grace_until) <= now) {
      // They said they paid by bank transfer: wait for staff to check before downgrading (D-114).
      const claimed = await db('bank_transfers')
        .where({ kind: 'invoice', invoice_id: invoice.id, status: 'claimed' })
        .first('id');
      const extra = (cfg.bankTransfer?.claimGraceDays ?? 3) * DAY;
      if (claimed && new Date(sub.grace_until).getTime() + extra > now.getTime()) continue;
      await downgradeToFree(ws, { reason: 'We couldn’t collect your renewal payment.' });
      stats.downgraded++;
      continue;
    }
    if (sub.next_attempt_at && new Date(sub.next_attempt_at) <= now) {
      const method = await defaultMethod(ws);
      if (method) {
        const r = await chargeSaved(ws, invoice, method);
        if (r.status === 'succeeded') {
          stats.renewed++;
          continue;
        }
      }
      await failed(
        ws,
        await db('subscriptions').where({ id: sub.id }).first(),
        invoice,
        'The retry was declined.',
      );
      stats.failed++;
    }
  }
  // The day before the grace period ends: text + AI call (shares the failed invoice's call limit).
  for (const sub of await db('subscriptions')
    .where({ status: 'past_due' })
    .whereBetween('grace_until', [now, new Date(now.getTime() + DAY)])) {
    const ws = await wsOf(sub.workspace_id);
    if (!ws) continue;
    const invoice = await db('invoices')
      .where({ workspace_id: ws.id, status: 'open', kind: 'renewal' })
      .orderBy('id', 'desc')
      .first();
    if (!invoice || !(await sendOnce(`graceend:${sub.id}:${invoice.id}`))) continue;
    const plan = await db('plans').where({ id: sub.plan_id }).first('name');
    const total = formatMoney(invoice.total, invoice.currency);
    await billingAlert(
      ws,
      'grace_ending',
      {
        workspace: ws.name,
        plan: plan.name,
        total,
        graceUntil: new Date(sub.grace_until).toISOString().slice(0, 10),
        url: `${base()}/billing/invoice/${invoice.pay_token}`,
      },
      { issueKey: `invoice:${invoice.id}`, invoiceId: invoice.id },
    );
    await notifyWorkspace(ws.id, ['owner', 'admin'], {
      type: 'billing',
      title: `Last day to pay ${total}`,
      body: `${plan.name} moves to Free tomorrow unless it’s paid.`,
      link: `/app/w/${ws.public_id}/billing`,
    }).catch(() => {});
    stats.reminders++;
  }
  // The trial's last day: text + AI call.
  for (const sub of await db('subscriptions')
    .where({ status: 'trialing' })
    .whereBetween('trial_end', [now, new Date(now.getTime() + DAY)])) {
    const ws = await wsOf(sub.workspace_id);
    if (!ws) continue;
    const date = new Date(sub.trial_end).toISOString().slice(0, 10);
    if (!(await sendOnce(`lastday:${sub.id}:${date}`))) continue;
    const plan = await db('plans').where({ id: sub.plan_id }).first();
    await billingAlert(
      ws,
      'trial_last_day',
      {
        workspace: ws.name,
        plan: plan.name,
        date,
        total: formatMoney(planPrice(plan, sub.interval, sub.currency), sub.currency),
        url: wsPath(ws, 'billing/plans'),
      },
      { issueKey: `trial:${sub.id}:${date}` },
    );
    await notifyWorkspace(ws.id, ['owner', 'admin'], {
      type: 'billing',
      title: 'Your free trial ends tomorrow',
      body: `Choose a plan to keep ${plan.name}’s features.`,
      link: `/app/w/${ws.public_id}/billing/plans`,
    }).catch(() => {});
    stats.reminders++;
  }
  // Reminders: renewals and trials ending in 7, 3 and 1 days (setting `reminderDays`, D-209).
  for (const days of reminderDays(cfg)) {
    stats.reminders += await remindIn(days, now, wsOf);
  }
  return stats;
}

/** Days before a renewal/trial end that reminders go out, largest first. */
export const reminderDays = (cfg) =>
  [...new Set([].concat(cfg.reminderDays ?? cfg.renewalReminderDays ?? [7, 3, 1]))]
    .map(Number)
    .filter((d) => d >= 1)
    .sort((a, b) => b - a);

async function remindIn(days, now, wsOf) {
  let sent = 0;
  const from = new Date(now.getTime() + days * DAY - DAY / 2);
  const to = new Date(now.getTime() + days * DAY + DAY / 2);
  const upcoming = await db('subscriptions')
    .whereIn('status', ['active', 'trialing'])
    .where('cancel_at_period_end', false)
    .where((q) =>
      q.whereBetween('current_period_end', [from, to]).orWhereBetween('trial_end', [from, to]),
    );
  for (const sub of upcoming) {
    // A trial's last day has its own text + call above.
    if (sub.status === 'trialing' && days <= 1) continue;
    const ws = await wsOf(sub.workspace_id);
    if (!ws) continue;
    const at = sub.status === 'trialing' ? sub.trial_end : sub.current_period_end;
    const day = new Date(at).toISOString().slice(0, 10);
    if (!(await sendOnce(`remind:${sub.id}:${day}:${days}d`))) continue;
    const c = await customerDetails(ws);
    const plan = await db('plans').where({ id: sub.plan_id }).first();
    const date = new Date(at).toISOString().slice(0, 10);
    const trialing = sub.status === 'trialing';
    const total = formatMoney(planPrice(plan, sub.interval, sub.currency), sub.currency);
    const m0 = trialing ? null : await defaultMethod(ws);
    await billingAlert(
      ws,
      trialing ? 'trial_ending' : 'renewal_reminder',
      {
        workspace: ws.name,
        plan: plan.name,
        date,
        total,
        method: m0
          ? `We'll charge ${serializeMethod(m0).label}.`
          : 'Pay before then from your dashboard so nothing pauses.',
        url: trialing ? wsPath(ws, 'billing/plans') : wsPath(ws),
      },
      { issueKey: `${trialing ? 'trial' : 'renew'}:${sub.id}:${date}:${days}d` },
    );
    await notifyWorkspace(ws.id, ['owner', 'admin'], {
      type: 'billing',
      title: trialing ? `Your free trial ends on ${date}` : `${plan.name} renews on ${date}`,
      body: trialing
        ? `Choose a plan to keep ${plan.name}’s features.`
        : `${total}. ${m0 ? `We’ll charge ${serializeMethod(m0).label}.` : 'Pay before then from your dashboard so nothing pauses.'}`,
      link: `/app/w/${ws.public_id}/billing${trialing ? '/plans' : ''}`,
    }).catch(() => {});
    sent++;
    if (!c.email) continue;
    if (sub.status === 'trialing')
      sendTemplate(
        'billing_trial_ending',
        c.email,
        {
          workspace: ws.name,
          plan: plan.name,
          date,
          buttonUrl: wsPath(ws, 'billing/plans'),
          buttonLabel: 'Choose a plan',
        },
        { workspaceId: ws.id },
      );
    else {
      const m = await defaultMethod(ws);
      sendTemplate(
        'billing_renewal_reminder',
        c.email,
        {
          workspace: ws.name,
          plan: plan.name,
          date,
          total: formatMoney(planPrice(plan, sub.interval, sub.currency), sub.currency),
          method: m
            ? `We’ll charge ${serializeMethod(m).label}.`
            : 'Pay before then from your dashboard so nothing pauses.',
          buttonUrl: wsPath(ws),
          buttonLabel: 'Manage billing',
        },
        { workspaceId: ws.id },
      );
    }
  }
  return sent;
}

// ---------------------------------------------------------------- renewal status (D-209)

const daysUntil = (d, now) => Math.max(0, Math.ceil((new Date(d).getTime() - now.getTime()) / DAY));

/**
 * What the dashboard pop-up should say: `expired` (renewal unpaid: pay or upgrade before using the
 * dashboard), `renew_soon` / `trial_ending` (within the first reminder day), or `ok`.
 */
export async function renewalStatus(ws, now = new Date()) {
  const cfg = await getSetting('billing');
  const sub = await subscriptionFor(ws);
  const plan = await db('plans').where({ id: sub.plan_id }).first('name', 'code', 'prices');
  const window = Math.max(...reminderDays(cfg), 1);
  if (sub.status === 'past_due') {
    const invoice = await db('invoices')
      .where({ workspace_id: ws.id, status: 'open', kind: 'renewal' })
      .orderBy('id', 'desc')
      .first();
    const claimed = invoice
      ? await db('bank_transfers')
          .where({ kind: 'invoice', invoice_id: invoice.id, status: 'claimed' })
          .first('id')
      : null;
    return {
      state: 'expired',
      plan: plan.name,
      total: invoice ? formatMoney(invoice.total, invoice.currency) : null,
      payUrl: invoice ? `${base()}/billing/invoice/${invoice.pay_token}` : null,
      graceUntil: sub.grace_until,
      paused: cfg.pauseUnpaid !== false,
      freeOption: cfg.expiredFreeOption !== false,
      transferClaimed: Boolean(claimed),
    };
  }
  if (sub.status === 'trialing' && sub.trial_end) {
    const left = daysUntil(sub.trial_end, now);
    if (left <= window)
      return { state: 'trial_ending', plan: plan.name, date: sub.trial_end, daysLeft: left };
  }
  if (sub.status === 'active' && sub.current_period_end && !sub.cancel_at_period_end) {
    const left = daysUntil(sub.current_period_end, now);
    const price = planPrice(
      await db('plans').where({ id: sub.plan_id }).first(),
      sub.interval,
      sub.currency,
    );
    if (left <= window && price > 0) {
      const m = await defaultMethod(ws);
      return {
        state: 'renew_soon',
        plan: plan.name,
        date: sub.current_period_end,
        daysLeft: left,
        total: formatMoney(price, sub.currency),
        card: m ? serializeMethod(m).label : null,
      };
    }
  }
  return { state: 'ok' };
}

/** Pay the next renewal now (before the due date): the renewal invoice, made early if needed. */
export async function renewNow(ws, now = new Date()) {
  const sub = await subscriptionFor(ws);
  if (sub.status === 'past_due') {
    const open = await db('invoices')
      .where({ workspace_id: ws.id, status: 'open', kind: 'renewal' })
      .orderBy('id', 'desc')
      .first();
    if (open) return { payUrl: `${base()}/billing/invoice/${open.pay_token}` };
  }
  if (sub.status !== 'active' || !sub.current_period_end)
    throw new AppError('NOTHING_TO_RENEW', 'There’s no renewal to pay right now.', 409);
  if (new Date(sub.current_period_end).getTime() - now.getTime() > 31 * DAY)
    throw new AppError('TOO_EARLY', 'You can renew from a month before the renewal date.', 409);
  const open = await db('invoices')
    .where({ workspace_id: ws.id, kind: 'renewal', status: 'open' })
    .where('period_start', '>=', new Date(new Date(sub.current_period_end).getTime() - 1000))
    .first();
  const invoice = open ?? (await renewalInvoice(ws, sub));
  if (Number(invoice.total) === 0) {
    await markInvoicePaid(invoice);
    return { paid: true };
  }
  return { payUrl: `${base()}/billing/invoice/${invoice.pay_token}` };
}

/** From the expired pop-up: stop the unpaid plan and use Free now. */
export async function continueOnFree(ws) {
  const cfg = await getSetting('billing');
  const sub = await subscriptionFor(ws);
  if (sub.status !== 'past_due' || cfg.expiredFreeOption === false)
    throw new AppError('NOT_ALLOWED', 'This option isn’t available.', 409);
  await downgradeToFree(ws, { reason: null });
}

// ---------------------------------------------------------------- overview

export function serializeSubscription(sub, plan) {
  return {
    id: sub.public_id,
    status: sub.status,
    plan: { code: plan.code, name: plan.name },
    interval: sub.interval,
    currency: sub.currency,
    currentPeriodStart: sub.current_period_start,
    currentPeriodEnd: sub.current_period_end,
    trialEnd: sub.trial_end,
    cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
    graceUntil: sub.grace_until,
    nextAttemptAt: sub.next_attempt_at,
    allowOverage: Boolean(sub.allow_overage),
  };
}

/** Whether invoices can be paid by bank transfer, and the open transfer per invoice (D-114). */
async function bankTransferOffer(currency, invoices) {
  const bt = (await getSetting('billing')).bankTransfer ?? {};
  const enabled = Boolean(
    bt.enabled && (bt.accounts ?? []).some((a) => !a.currency || a.currency === currency),
  );
  const rows = invoices.length
    ? await db('bank_transfers')
        .whereIn(
          'invoice_id',
          invoices.map((i) => i.id),
        )
        .where({ kind: 'invoice' })
        .whereIn('status', ['awaiting', 'claimed', 'rejected'])
        .orderBy('id', 'desc')
    : [];
  const byInvoice = {};
  for (const t of rows) {
    const inv = invoices.find((i) => i.id === t.invoice_id);
    if (inv && !byInvoice[inv.public_id])
      byInvoice[inv.public_id] = {
        status: t.status,
        url: `${base()}/t/${t.token}`,
        rejectReason: t.reject_reason,
      };
  }
  return { enabled, byInvoice };
}

export async function overview(ws) {
  const sub = await subscriptionFor(ws);
  const plan = await db('plans').where({ id: sub.plan_id }).first();
  const pending = sub.pending_plan_id
    ? await db('plans').where({ id: sub.pending_plan_id }).first('code', 'name')
    : null;
  const coupon = sub.coupon_id
    ? await db('billing_coupons').where({ id: sub.coupon_id }).first()
    : null;
  const eff = await effectiveLimits(ws);
  const used = await usage(ws);
  const methods = await db('payment_methods')
    .where({ workspace_id: ws.id, status: 'active' })
    .orderBy('is_default', 'desc');
  const invoices = await db('invoices')
    .where({ workspace_id: ws.id })
    .whereNot('status', 'void')
    .orderBy('id', 'desc')
    .limit(24);
  const currency = ['active', 'past_due'].includes(sub.status) ? sub.currency : billingCurrency(ws);
  const gateway = await gatewayFor(currency).catch(() => null);
  const agency = ws.agency_id
    ? await db('agencies').where({ id: ws.agency_id }).first('name')
    : null;
  return {
    subscription: serializeSubscription(sub, plan),
    price: formatMoney(planPrice(plan, sub.interval, sub.currency), sub.currency),
    pendingPlan: pending ? { ...pending, interval: sub.pending_interval } : null,
    coupon: coupon
      ? {
          code: coupon.code,
          label: couponLabel(coupon, sub.currency),
          periodsLeft: sub.coupon_periods_left,
        }
      : null,
    limits: eff.limits,
    extras: eff.extras,
    usage: used,
    paymentMethods: methods.map(serializeMethod),
    invoices: invoices.map(serializeInvoice),
    addons: await addonCatalog(ws),
    currency,
    gateway,
    demo: gateway === 'demo',
    managedBy: sub.status === 'agency' ? (agency?.name ?? 'your agency') : null,
    bankTransfer: await bankTransferOffer(currency, invoices),
    details: json(ws.settings)?.billing ?? {},
    overageRate: formatMoney(
      (await getSetting('billing')).overage?.voiceMinute?.[currency] ?? 0,
      currency,
    ),
  };
}

export async function publicPlans(currency) {
  const plans = await db('plans').where({ is_public: true }).orderBy('sort');
  return plans.map((p) => ({
    code: p.code,
    name: p.name,
    tagline: p.tagline,
    limits: json(p.limits),
    highlights: json(p.highlights) ?? [],
    trialDays: p.trial_days,
    isAgency: Boolean(p.is_agency),
    prices: {
      monthly: planPrice(p, 'monthly', currency),
      yearly: planPrice(p, 'yearly', currency),
      monthlyLabel: formatMoney(planPrice(p, 'monthly', currency), currency),
      yearlyLabel: formatMoney(planPrice(p, 'yearly', currency), currency),
    },
  }));
}
