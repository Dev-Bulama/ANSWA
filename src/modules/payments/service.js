/**
 * Payments for orders and booking deposits through the business's own
 * Paystack / Flutterwave / Stripe / PayPal account, or the demo gateway (D-059).
 * A payment is confirmed only after its webhook is verified AND (for real
 * gateways) the transaction is re-checked with the provider's API.
 */
import crypto from 'node:crypto';
import { demoMoneyAllowed } from '../../lib/demoMoney.js';
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { encrypt } from '../../lib/crypto.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import { formatMoney } from '../../lib/money.js';
import { getSetting } from '../platform/settings.service.js';
import { registerJob } from '../../jobs/registry.js';
import { paymentDriver, accountCredentials } from '../../adapters/payments/index.js';
import { emit } from '../../lib/events.js';
// Listens for payment.* events: email, dashboard alarm and owner call (D-087).
import { checkoutEmail } from '../../lib/checkoutEmail.js';
import './alerts.js';

const base = () => env.APP_URL.replace(/\/$/, '');
// Never on a live server (D-205): a demo checkout marks orders paid without any money.
export const demoPaymentsAllowed = () => demoMoneyAllowed();

const handlers = new Map();
/** Orders and bookings register what happens when their payment succeeds/fails. */
export function registerPaymentHandler(purpose, fn) {
  handlers.set(purpose, fn);
}

export const credentialSchemas = {
  paystack: z.object({
    secretKey: z
      .string()
      .trim()
      .regex(/^sk_(test|live)_\w{10,}$/, 'Paystack secret keys start with sk_test_ or sk_live_'),
  }),
  flutterwave: z.object({
    secretKey: z
      .string()
      .trim()
      .regex(/^FLWSECK(_TEST)?-[\w-]{10,}$/, 'Flutterwave secret keys start with FLWSECK'),
  }),
  stripe: z.object({
    secretKey: z
      .string()
      .trim()
      .regex(/^(sk|rk)_(test|live)_\w{10,}$/, 'Stripe secret keys start with sk_test_ or sk_live_'),
  }),
  // PayPal REST app (D-177): Client ID + Secret from developer.paypal.com → Apps & Credentials.
  paypal: z.object({
    clientId: z.string().trim().min(20, 'Paste the Client ID of your PayPal app').max(200),
    clientSecret: z.string().trim().min(20, 'Paste the Secret of your PayPal app').max(200),
    mode: z.enum(['live', 'sandbox']).default('live'),
  }),
};

/** Gateways with a currency list (PayPal has no NGN); the rest take what the business sells in. */
async function takesCurrency(account, currency) {
  if (!account || account.provider !== 'paypal') return true;
  const { paypalTakes } = await import('../../adapters/payments/paypal.js');
  return paypalTakes(currency);
}

export function webhookUrl(account) {
  return `${base()}/webhooks/payments/${account.provider}/${account.public_id}`;
}

export function serializeAccount(a) {
  return {
    id: a.public_id,
    provider: a.provider,
    status: a.status,
    testMode: Boolean(a.test_mode),
    isDefault: Boolean(a.is_default),
    lastError: a.last_error,
    webhook: {
      url: a.provider === 'demo' ? null : webhookUrl(a),
      // Flutterwave: the business pastes this as the "Secret hash".
      secretHash: a.provider === 'flutterwave' ? a.webhook_secret : null,
      automatic: ['stripe', 'paypal'].includes(a.provider) && Boolean(a.external_id),
    },
    createdAt: a.created_at,
  };
}

/** Connect (or replace) a gateway: check the key, set up the webhook where possible. */
export async function connectAccount(ws, provider, input) {
  const cfg = await getSetting('payments');
  if (!cfg.providers[provider])
    throw new AppError('PROVIDER_DISABLED', 'That payment provider isn’t available.', 422);
  const creds = credentialSchemas[provider].parse(input);
  const existing = await db('payment_accounts').where({ workspace_id: ws.id, provider }).first();
  const draft = {
    provider,
    credentials_enc: encrypt(JSON.stringify(creds)),
    webhook_secret: existing?.webhook_secret ?? crypto.randomBytes(24).toString('base64url'),
  };
  let info;
  try {
    info = await (await paymentDriver(draft)).check();
  } catch (err) {
    throw new AppError(
      'PAYMENT_CHECK_FAILED',
      `The provider rejected this key: ${err.message}`,
      422,
    );
  }
  const publicId = existing?.public_id ?? newPublicId();
  const row = {
    ...draft,
    test_mode: Boolean(info.testMode),
    status: 'active',
    last_error: null,
    is_default:
      existing?.is_default ??
      !(await db('payment_accounts')
        .where({ workspace_id: ws.id, is_default: true })
        .whereNot({ provider })
        .first('id')),
  };
  if (existing) await db('payment_accounts').where({ id: existing.id }).update(row);
  else await db('payment_accounts').insert({ ...row, public_id: publicId, workspace_id: ws.id });
  let account = await db('payment_accounts').where({ public_id: publicId }).first();
  // Stripe and PayPal: we create the webhook in the business's account (nothing to copy).
  if (provider === 'stripe' || provider === 'paypal') {
    try {
      const d = await paymentDriver(account);
      if (account.external_id) await d.deleteWebhook(account.external_id);
      const hook = await d.setupWebhook(webhookUrl(account));
      const extra = provider === 'stripe' ? { webhookSecret: hook.secret } : { webhookId: hook.id };
      await db('payment_accounts')
        .where({ id: account.id })
        .update({
          external_id: hook.id,
          credentials_enc: encrypt(JSON.stringify({ ...creds, ...extra })),
        });
    } catch (err) {
      const name = provider === 'stripe' ? 'Stripe' : 'PayPal';
      await db('payment_accounts')
        .where({ id: account.id })
        .update({
          last_error: `Couldn’t create the ${name} webhook: ${err.message}`.slice(0, 500),
        });
    }
    account = await db('payment_accounts').where({ id: account.id }).first();
  }
  return account;
}

export async function disconnectAccount(account) {
  if (['stripe', 'paypal'].includes(account.provider) && account.external_id) {
    const d = await paymentDriver(account);
    await d.deleteWebhook(account.external_id);
  }
  await db('payment_accounts').where({ id: account.id }).delete();
  const next = await db('payment_accounts')
    .where({ workspace_id: account.workspace_id, status: 'active' })
    .first();
  if (account.is_default && next)
    await db('payment_accounts').where({ id: next.id }).update({ is_default: true });
}

/**
 * The gateway a workspace charges with: its default account, any active one, or the demo gateway.
 * With a currency, skips gateways that can't take it (PayPal for NGN, D-177).
 */
export async function chargingAccount(workspaceId, currency = null) {
  const rows = await db('payment_accounts')
    .where({ workspace_id: workspaceId, status: 'active' })
    .orderBy([{ column: 'is_default', order: 'desc' }, 'id']);
  for (const a of rows) if (!currency || (await takesCurrency(a, currency))) return a;
  if (rows.length && currency)
    throw new AppError(
      'CURRENCY_NOT_SUPPORTED',
      `The connected payment provider doesn’t accept ${currency}. PayPal takes USD, GBP, EUR and other foreign currencies, not naira: connect Paystack or Flutterwave for ${currency}.`,
      409,
    );
  if (demoPaymentsAllowed()) return { id: null, provider: 'demo', workspace_id: workspaceId };
  return null;
}

/**
 * Create a pending payment and a hosted checkout link.
 * @param {{purpose:'order'|'booking_deposit', orderId?:number, bookingId?:number, amount:number,
 *   currency:string, email?:string|null, phone?:string|null, name?:string|null,
 *   description:string, returnUrl:string}} p
 */
export async function startPayment(ws, p) {
  // Bank transfer (D-114): when asked for, or when it's the only way this business takes money.
  const { startTransfer, transferAvailable } = await import('./transfer.js');
  if (p.method === 'transfer') return startTransfer(ws, p);
  const account = await chargingAccount(ws.id, p.currency);
  if (!account && transferAvailable(ws)) return startTransfer(ws, p);
  if (!account)
    throw new AppError(
      'NO_PAYMENTS',
      'Online payment isn’t set up yet. The business can connect Paystack, Flutterwave, Stripe or PayPal in Settings → Payments.',
      409,
    );
  const reference = `${{ order: 'ORD', document: 'INV' }[p.purpose] ?? 'DEP'}-${newPublicId()}`;
  const row = {
    public_id: newPublicId(),
    workspace_id: ws.id,
    account_id: account.id,
    provider: account.provider,
    reference,
    purpose: p.purpose,
    order_id: p.orderId ?? null,
    booking_id: p.bookingId ?? null,
    document_id: p.documentId ?? null,
    amount: p.amount,
    currency: p.currency,
    status: 'pending',
  };
  await db('payments').insert(row);
  const driver = await paymentDriver(account);
  // Paystack and Flutterwave require a valid email; use a stand-in on our own domain when we have none.
  const email = checkoutEmail(p.email, reference);
  let out;
  try {
    out = await driver.createCheckout({
      reference,
      amount: p.amount,
      currency: p.currency,
      email,
      phone: p.phone,
      name: p.name,
      description: p.description,
      businessName: ws.name,
      returnUrl: p.returnUrl,
      cancelUrl: p.returnUrl,
      metadata: { reference, purpose: p.purpose, workspace: ws.public_id },
    });
  } catch (err) {
    await db('payments')
      .where({ reference })
      .update({ status: 'failed', raw: JSON.stringify({ error: err.message }) });
    if (account.id)
      await db('payment_accounts')
        .where({ id: account.id })
        .update({ last_error: String(err.message).slice(0, 500) });
    throw new AppError(
      'PAYMENT_LINK_FAILED',
      `We couldn’t create a payment link: ${err.message}`,
      502,
    );
  }
  await db('payments')
    .where({ reference })
    .update({ checkout_url: out.url, provider_ref: out.providerRef });
  const started = await db('payments').where({ reference }).first();
  // Payment alerts (D-087): the business hears that a customer is paying.
  await emit('payment.started', { workspaceId: ws.id, paymentId: started.id });
  return started;
}

/**
 * Apply a gateway's verdict to a payment (idempotent). For real gateways the
 * transaction is verified again with the provider before money is trusted.
 */
export async function settlePayment(payment, ev, { verified = false } = {}) {
  if (!payment || payment.status === 'succeeded') return payment;
  let status = ev.status;
  let failure = null;
  let testMode = false;
  if (ev.providerRef && !payment.provider_ref) {
    await db('payments').where({ id: payment.id }).update({ provider_ref: ev.providerRef });
    payment = { ...payment, provider_ref: ev.providerRef };
  }
  // Demo payments only settle where fake money is allowed (never on a live server, D-205).
  if (payment.provider === 'demo' && !demoPaymentsAllowed()) return payment;
  if (status === 'succeeded' && !verified && payment.provider !== 'demo') {
    // Never trust the webhook body or the return URL: ask the gateway, with our own keys, what was
    // actually paid for OUR reference (D-205).
    const account = payment.account_id
      ? await db('payment_accounts').where({ id: payment.account_id }).first()
      : null;
    const check = await (await paymentDriver(account)).verify(payment);
    failure = paymentProblem(payment, check);
    testMode = Boolean(check.test);
    if (check.status !== 'succeeded') status = 'pending';
    else if (failure) {
      logger.error({ reference: payment.reference, check, failure }, 'payment refused by checks');
      status = 'failed';
    }
  }
  if (status === 'pending') return payment;
  // One transition only: a webhook, the return page and the reconcile job can arrive together, and
  // only the first one may mark it paid and fulfil the order (no double airtime, D-205).
  const changed = await db('payments')
    .where({ id: payment.id })
    .whereNot('status', 'succeeded')
    .modify((q) => (status === 'succeeded' ? q : q.whereNot('status', status)))
    .update({
      status,
      paid_at: status === 'succeeded' ? new Date() : null,
      test_mode: testMode,
      failure_reason: failure,
      // No new payload (reconcile): keep the stored one (undefined skips the column).
      raw: ev.raw ? JSON.stringify(ev.raw).slice(0, 60000) : undefined,
    });
  const fresh = await db('payments').where({ id: payment.id }).first();
  if (!changed) return fresh;
  if (failure) await suspiciousPayment(fresh, failure);
  const handler = handlers.get(payment.purpose);
  if (handler) await handler(fresh);
  if (status === 'succeeded' || status === 'failed')
    await emit(`payment.${status}`, { workspaceId: fresh.workspace_id, paymentId: fresh.id });
  return fresh;
}

/**
 * Why a gateway's answer can't settle this payment, or null. The amount must be a real number at
 * least what we asked for, in our currency, for our reference (a tampered or replayed reference from
 * a smaller payment fails here).
 */
export function paymentProblem(payment, check) {
  if (check.status !== 'succeeded') return null;
  const paid = Number(check.amount);
  if (!Number.isFinite(paid) || paid < Number(payment.amount))
    return `Amount paid (${Number.isFinite(paid) ? paid : 'unknown'}) is less than ${payment.amount}`;
  if (String(check.currency ?? '').toUpperCase() !== String(payment.currency).toUpperCase())
    return `Paid in ${check.currency || 'unknown currency'}, expected ${payment.currency}`;
  if (check.reference && String(check.reference) !== String(payment.reference))
    return 'The gateway returned a different payment reference';
  return null;
}

/** Tell the business (and log) when a payment was refused by the checks above. */
async function suspiciousPayment(payment, reason) {
  try {
    const { notifyWorkspace } = await import('../notifications/service.js');
    await notifyWorkspace(payment.workspace_id, ['owner', 'admin'], {
      type: 'order_paid',
      title: 'Payment refused: possible fraud',
      body: `${payment.reference}: ${reason}. The order was NOT marked paid. Don’t send anything until you see the money in your ${payment.provider} dashboard.`,
      link: null,
    });
  } catch (err) {
    logger.warn({ err: err.message }, 'suspicious payment alert failed');
  }
}

/**
 * Ask the gateway whether a pending payment went through, and settle it if so. Covers a missing or
 * late webhook: used when the customer lands back on the order/booking page, and by the
 * `payments.reconcile` job. Never throws (a gateway outage just leaves the payment pending).
 */
export async function reconcilePayment(payment) {
  // Manual bank transfers have no gateway to ask: the business confirms them (D-114).
  if (
    !payment ||
    payment.status !== 'pending' ||
    payment.provider === 'demo' ||
    payment.provider === 'transfer'
  )
    return payment;
  try {
    // settlePayment verifies "succeeded" with the gateway before trusting it.
    return await settlePayment(payment, { status: 'succeeded' });
  } catch (err) {
    logger.warn({ reference: payment.reference, err: err.message }, 'payment check failed');
    return payment;
  }
}

/** The newest pending payment for an order or booking, if it was started in the last 2 days. */
export async function pendingPaymentFor({ orderId, bookingId, documentId }) {
  return db('payments')
    .where(
      orderId
        ? { order_id: orderId }
        : documentId
          ? { document_id: documentId }
          : { booking_id: bookingId },
    )
    .where({ status: 'pending' })
    .whereNot({ provider: 'demo' })
    .where('created_at', '>=', new Date(Date.now() - 2 * 86400_000))
    .orderBy('id', 'desc')
    .first();
}

// Every 5 minutes: recheck payments started 2 minutes to 2 days ago that are still pending.
registerJob('payments.reconcile', async () => {
  const rows = await db('payments')
    .where({ status: 'pending' })
    .whereNotIn('provider', ['demo', 'transfer'])
    .whereNotNull('checkout_url')
    .whereBetween('created_at', [
      new Date(Date.now() - 2 * 86400_000),
      new Date(Date.now() - 2 * 60_000),
    ])
    .orderBy('id', 'desc')
    .limit(50);
  for (const p of rows) await reconcilePayment(p);
});

/** Store a verified webhook event once, then settle each payment it mentions. */
export async function handleWebhook(provider, account, body) {
  const driver = await paymentDriver(account);
  for (const ev of driver.parse(body)) {
    const [ins] = await db.raw(
      'INSERT IGNORE INTO payment_events (provider, event_id, account_id, payload) VALUES (?,?,?,?)',
      [
        provider,
        String(ev.eventId).slice(0, 191),
        account.id,
        JSON.stringify(body).slice(0, 60000),
      ],
    );
    if (!ins.affectedRows) continue;
    const payment = await db('payments')
      .where({ reference: ev.reference, workspace_id: account.workspace_id })
      .first();
    if (!payment) continue;
    await settlePayment(payment, { ...ev, raw: body });
    await db('payment_events')
      .where({ provider, event_id: String(ev.eventId).slice(0, 191) })
      .update({ processed_at: new Date() });
  }
}

export async function paymentByReference(reference) {
  const p = await db('payments')
    .where({ reference: String(reference) })
    .first();
  if (!p) throw notFound('Payment');
  return p;
}

export function serializePayment(p) {
  return {
    id: p.public_id,
    reference: p.reference,
    provider: p.provider,
    method: p.method ?? 'checkout',
    purpose: p.purpose,
    amount: Number(p.amount),
    currency: p.currency,
    amountLabel: formatMoney(p.amount, p.currency),
    status: p.status,
    checkoutUrl: p.status === 'pending' ? p.checkout_url : null,
    paidAt: p.paid_at,
    createdAt: p.created_at,
  };
}

export { accountCredentials };
