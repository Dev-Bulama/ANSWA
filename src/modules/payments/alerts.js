/**
 * Payment alerts for the business (D-087). Whenever a customer starts paying, pays, or a payment
 * fails, the owner and admins get:
 *   - an email with the transaction (amount, what for, customer, reference, gateway);
 *   - a dashboard alert over Socket.IO (`payment.alert`): a loud repeating alarm for money received,
 *     a short chime for attempts and failures, until someone acknowledges it;
 *   - optionally an AI phone call to the owner's verified number when money comes in (platform
 *     voice line from billing alerts; once per payment; optional minimum amount and quiet hours).
 * Settings live in `workspaces.settings.paymentAlerts`; each payment records the alerts it raised in
 * `payments.alerts`, so repeated webhooks and reconcile runs never alert twice.
 */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { on } from '../../lib/events.js';
import { logger } from '../../lib/logger.js';
import { formatMoney } from '../../lib/money.js';
import { emitToWorkspace } from '../../realtime/io.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';

export const DEFAULT_PAYMENT_ALERTS = {
  // Email the owner and admins when money comes in.
  email: true,
  // ...and when a customer opens a payment page or a payment fails.
  emailAttempts: true,
  // Loud alarm in the dashboard (every open tab of the team).
  sound: true,
  // AI call to the owner's verified phone when money comes in.
  call: false,
  // Only call for payments of at least this much (minor units; 0 = every payment).
  callMinAmount: 0,
  // No calls during quiet hours (Admin's billing-alert hours, the business's time zone).
  callQuietHours: true,
};

export const paymentAlertsSchema = z
  .object({
    email: z.boolean(),
    emailAttempts: z.boolean(),
    sound: z.boolean(),
    call: z.boolean(),
    callMinAmount: z.number().int().min(0).max(1e13),
    callQuietHours: z.boolean(),
  })
  .partial();

// Tests swap this to see what the dashboard would receive.
let emitter = emitToWorkspace;
export function setAlertEmitter(fn) {
  emitter = fn ?? emitToWorkspace;
}

const parse = (ws) =>
  typeof ws?.settings === 'string' ? JSON.parse(ws.settings) : (ws?.settings ?? {});
const json = (v, d) => (typeof v === 'string' ? JSON.parse(v) : (v ?? d));
const base = () => env.APP_URL.replace(/\/$/, '');

export const paymentAlertSettings = (ws) => ({
  ...DEFAULT_PAYMENT_ALERTS,
  ...(parse(ws).paymentAlerts ?? {}),
});

export async function savePaymentAlertSettings(ws, patch) {
  const fresh = await db('workspaces').where({ id: ws.id }).first('settings');
  const all = parse(fresh);
  all.paymentAlerts = { ...(all.paymentAlerts ?? {}), ...patch };
  await db('workspaces')
    .where({ id: ws.id })
    .update({ settings: JSON.stringify(all) });
  return { ...DEFAULT_PAYMENT_ALERTS, ...all.paymentAlerts };
}

/** Settings plus what the page needs to explain the call option (owner's phone, platform line). */
export async function alertsView(ws) {
  const { availability, ownerOf } = await import('../billing/outreach.js');
  const { getSetting } = await import('../platform/settings.service.js');
  const [avail, owner, cfg] = await Promise.all([
    availability(),
    ownerOf(ws),
    getSetting('billingOutreach'),
  ]);
  const verified = Boolean(owner?.phone_e164 && owner.phone_verified_at);
  return {
    settings: paymentAlertSettings(ws),
    currency: ws.currency || 'NGN',
    calls: {
      // The platform has a voice line and allows payment calls.
      available: Boolean(avail.enabled && avail.calls && cfg.calls?.paymentCalls !== false),
      demo: Boolean(avail.demo),
      ownerPhone: verified ? owner.phone_e164 : null,
      quietStart: cfg.calls?.quietStart ?? 20,
      quietEnd: cfg.calls?.quietEnd ?? 8,
    },
  };
}

const CURRENCY_WORDS = {
  NGN: 'naira',
  USD: 'dollars',
  GHS: 'cedis',
  KES: 'shillings',
  ZAR: 'rand',
  GBP: 'pounds',
  EUR: 'euros',
};
/** "25,000 naira" for the phone call (text-to-speech reads currency symbols badly). */
export function spokenMoney(minor, currency) {
  const n = Number(minor ?? 0) / 100;
  const num = n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return `${num} ${CURRENCY_WORDS[currency] ?? currency}`;
}

/** What a payment was for, who paid, and where to see it. */
export async function paymentContext(payment, ws) {
  const amount = formatMoney(payment.amount, payment.currency);
  const out = {
    workspace: ws.name,
    amount,
    amountSpoken: spokenMoney(payment.amount, payment.currency),
    reference: payment.reference,
    gateway: payment.provider === 'demo' ? 'Demo checkout' : cap(payment.provider),
    customer: 'A customer',
    customerPhone: null,
    customerEmail: null,
    what: 'a payment',
    whatSpoken: 'a payment',
    items: [],
    itemsSpoken: null,
    link: `/app/w/${ws.public_id}/orders`,
  };
  if (payment.order_id) {
    const o = await db('orders').where({ id: payment.order_id }).first();
    if (o) {
      const items = await db('order_items').where({ order_id: o.id }).orderBy('id');
      Object.assign(out, {
        customer: o.customer_name || 'A customer',
        customerPhone: o.customer_phone,
        customerEmail: o.customer_email,
        what: `order #${o.number}`,
        whatSpoken: `order number ${o.number}`,
        items: items.map((i) => `${i.qty} × ${i.name}`),
        itemsSpoken: items.length
          ? `The order is ${items
              .slice(0, 3)
              .map((i) => `${i.qty} ${i.name}`)
              .join(', ')}${items.length > 3 ? `, and ${items.length - 3} more` : ''}`
          : null,
        link: `/app/w/${ws.public_id}/orders/${o.public_id}`,
      });
    }
  } else if (payment.booking_id) {
    const b = await db('bookings').where({ id: payment.booking_id }).first();
    if (b) {
      const svc = await db('services').where({ id: b.service_id }).first('name');
      const { formatWhen } = await import('../bookings/time.js');
      const when = formatWhen(b.starts_at, ws.timezone || 'Africa/Lagos');
      Object.assign(out, {
        customer: b.customer_name || 'A customer',
        customerPhone: b.customer_phone,
        customerEmail: b.customer_email,
        what: `the deposit for ${svc?.name ?? 'a booking'}`,
        whatSpoken: `the deposit for ${svc?.name ?? 'a booking'}`,
        items: [`${svc?.name ?? 'Booking'}, ${when}`],
        itemsSpoken: `The booking is on ${when}`,
        link: `/app/w/${ws.public_id}/bookings/${b.public_id}`,
      });
    }
  }
  return out;
}

const cap = (s) => String(s).replace(/^./, (c) => c.toUpperCase());

const HEADLINE = {
  succeeded: (c) => `${c.customer} paid ${c.amount}`,
  started: (c) => `${c.customer} is paying ${c.amount}`,
  failed: (c) => `A ${c.amount} payment didn’t go through`,
};
const INTRO = {
  succeeded: (c) =>
    `Good news: ${c.amount} for ${c.what} has been paid and confirmed with ${c.gateway}. Reach out to the customer while they’re still with you.`,
  started: (c) =>
    `${c.customer} opened the payment page for ${c.what}. We’ll email you again the moment the money comes in.`,
  failed: (c) =>
    `The payment for ${c.what} failed or was declined. Your assistant can send the customer a new payment link, or you can follow up with them directly.`,
};
const SUBJECT = {
  succeeded: (c) => `Payment received: ${c.amount} for ${c.what}`,
  started: (c) => `Payment started: ${c.amount} for ${c.what}`,
  failed: (c) => `Payment failed: ${c.amount} for ${c.what}`,
};

const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch],
  );

function detailRows(c, kind) {
  const rows = [
    ['Status', { succeeded: 'Paid', started: 'Payment started', failed: 'Failed' }[kind]],
    ['Amount', c.amount],
    ['For', cap(c.what)],
    ...(c.items.length ? [['Items', null]] : []),
    ['Customer', c.customer],
    ...(c.customerPhone ? [['Phone', c.customerPhone]] : []),
    ...(c.customerEmail ? [['Email', c.customerEmail]] : []),
    ['Paid with', c.gateway],
    ['Reference', c.reference],
  ];
  return `<table style="width:100%;border-collapse:collapse;margin:12px 0">${rows
    .map(
      ([k, v]) =>
        `<tr><td style="padding:6px 0;color:#6b7280;width:110px;vertical-align:top">${esc(k)}</td><td style="padding:6px 0;font-weight:500">${k === 'Items' ? c.items.map(esc).join('<br>') : esc(v)}</td></tr>`,
    )
    .join('')}</table>`;
}

async function recipients(ws) {
  return db('workspace_members')
    .join('users', 'users.id', 'workspace_members.user_id')
    .where({ 'workspace_members.workspace_id': ws.id })
    .whereIn('workspace_members.role', ['owner', 'admin'])
    .whereNotNull('users.email')
    .select('users.id', 'users.email', 'users.name');
}

/**
 * Raise the alerts for one payment event (`started` | `succeeded` | `failed`). Idempotent per
 * payment and kind. `test` sends a sample without touching a real payment.
 */
export async function paymentAlert(payment, kind, { test = false } = {}) {
  const ws = await db('workspaces')
    .where({ id: payment.workspace_id })
    .whereNull('deleted_at')
    .first();
  if (!ws) return { skipped: 'no_workspace' };
  const done = json(payment.alerts, {});
  if (!test && done[kind]) return { skipped: 'duplicate' };
  if (!test) {
    // Claim the alert atomically so a parallel webhook + reconcile run can't both send it.
    const path = `$.${kind}`;
    const n = await db('payments')
      .where({ id: payment.id })
      .whereRaw("JSON_EXTRACT(COALESCE(alerts, '{}'), ?) IS NULL", [path])
      .update({
        alerts: db.raw("JSON_SET(COALESCE(alerts, '{}'), ?, ?)", [path, new Date().toISOString()]),
      });
    if (!n) return { skipped: 'duplicate' };
  }
  const s = paymentAlertSettings(ws);
  const c = test ? payment.context : await paymentContext(payment, ws);
  const out = { email: 0, realtime: false, call: null };

  // A customer who reopens the payment page a few times only needs one "started" email.
  let quietStart = false;
  if (kind === 'started' && !test && (payment.order_id || payment.booking_id)) {
    const recent = await db('payments')
      .where({ workspace_id: ws.id })
      .whereNot({ id: payment.id })
      .where(payment.order_id ? { order_id: payment.order_id } : { booking_id: payment.booking_id })
      .where('created_at', '>=', new Date(Date.now() - 30 * 60_000))
      .first('id');
    quietStart = Boolean(recent);
  }

  const wantsEmail = kind === 'succeeded' ? s.email : s.emailAttempts && !quietStart;
  if (wantsEmail) {
    const { sendTemplate } = await import('../mail/mailer.js');
    for (const u of await recipients(ws)) {
      await sendTemplate(
        'payment_alert',
        u.email,
        {
          name: u.name ? String(u.name).split(' ')[0] : 'there',
          subject: `${test ? '[Test] ' : ''}${SUBJECT[kind](c)}`,
          headline: HEADLINE[kind](c),
          intro: INTRO[kind](c),
          details: detailRows(c, kind),
          business: ws.name,
          buttonUrl: `${base()}${c.link}`,
          buttonLabel: kind === 'succeeded' ? 'Open and attend to the customer' : 'View details',
        },
        { workspaceId: ws.id },
      );
      out.email += 1;
    }
  }

  emitter(ws.id, 'payment.alert', {
    id: test ? `test-${Date.now()}` : payment.public_id,
    kind,
    test,
    title: HEADLINE[kind](c),
    body: kind === 'succeeded' ? `For ${c.what}` : INTRO[kind](c),
    amount: c.amount,
    customer: c.customer,
    customerPhone: c.customerPhone,
    what: c.what,
    link: c.link,
    sound: Boolean(s.sound),
    loud: kind === 'succeeded',
  });
  out.realtime = true;

  if (
    kind === 'succeeded' &&
    s.call &&
    (test || Number(payment.amount) >= Number(s.callMinAmount || 0))
  ) {
    const issueKey = test ? `paytest:${ws.id}:${Date.now()}` : `pay:${payment.public_id}`;
    const vars = {
      workspace: c.workspace,
      customer: c.customer,
      customerPhone: c.customerPhone,
      amount: c.amount,
      amountSpoken: c.amountSpoken,
      what: c.what,
      whatSpoken: c.whatSpoken,
      itemsSpoken: c.itemsSpoken,
      url: `${base()}${c.link}`,
    };
    if (test) {
      const { placePaymentCall } = await import('../billing/outreach.js');
      out.call = await placePaymentCall(ws, vars, { issueKey, quiet: false });
    } else {
      await enqueue(
        'payments.alert.call',
        { workspaceId: ws.id, vars, issueKey, quiet: Boolean(s.callQuietHours) },
        { workspaceId: ws.id, uniqueKey: issueKey, maxAttempts: 2 },
      );
      out.call = { queued: true };
    }
  }
  return out;
}

registerJob('payments.alert.call', async ({ workspaceId, vars, issueKey, quiet }) => {
  const ws = await db('workspaces').where({ id: workspaceId }).whereNull('deleted_at').first();
  if (!ws) return;
  const { placePaymentCall } = await import('../billing/outreach.js');
  await placePaymentCall(ws, vars, { issueKey, quiet });
});

/** A sample alert so the business can check the sound, the email and the call. */
export async function testPaymentAlert(ws) {
  const currency = ws.currency || 'NGN';
  const amount = currency === 'NGN' ? 2_500_000 : 4_900;
  const context = {
    workspace: ws.name,
    amount: formatMoney(amount, currency),
    amountSpoken: spokenMoney(amount, currency),
    reference: 'TEST-PAYMENT',
    gateway: 'Test',
    customer: 'Test Customer',
    customerPhone: '+2348000000000',
    customerEmail: null,
    what: 'a test order',
    whatSpoken: 'a test order',
    items: ['1 × Sample product'],
    itemsSpoken: 'This is only a test',
    link: `/app/w/${ws.public_id}/orders`,
  };
  return paymentAlert(
    { workspace_id: ws.id, amount, currency, public_id: 'test', context },
    'succeeded',
    { test: true },
  );
}

// Raised from payments/service.js (startPayment / settlePayment).
const handle = (kind) => async (p) => {
  try {
    const payment = await db('payments').where({ id: p.paymentId }).first();
    if (payment) await paymentAlert(payment, kind);
  } catch (err) {
    logger.error({ err, kind }, 'payment alert failed');
  }
};
on('payment.started', handle('started'));
on('payment.succeeded', handle('succeeded'));
on('payment.failed', handle('failed'));
