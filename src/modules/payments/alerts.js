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
  // "Payment received" pop-up (Dismiss / I'll attend) on every payment; shown again on the next
  // visit if the dashboard was closed when the money came in (D-175).
  popup: true,
  // Loud alarm in the dashboard (every open tab of the team).
  sound: true,
  // AI calls when money comes in: the team members who opted in, in turn, until one confirms.
  call: false,
  // How many times to go round the team (1–3) before giving up and texting the owner.
  callRounds: 2,
  // Only call for payments of at least this much (minor units; 0 = every payment).
  callMinAmount: 0,
  // No calls during quiet hours (Admin's billing-alert hours, the business's time zone).
  callQuietHours: true,
};

export const paymentAlertsSchema = z
  .object({
    email: z.boolean(),
    emailAttempts: z.boolean(),
    popup: z.boolean(),
    sound: z.boolean(),
    call: z.boolean(),
    callMinAmount: z.number().int().min(0).max(1e13),
    callQuietHours: z.boolean(),
    callRounds: z.number().int().min(1).max(3),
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

/**
 * Who payment calls ring, in order: owners first (unless they opted out), then admins and agents
 * who opted in. Only verified phone numbers. `payment_calls` null = default (owners yes).
 */
export async function callChain(ws) {
  const rows = await db('workspace_members')
    .join('users', 'users.id', 'workspace_members.user_id')
    .where({ 'workspace_members.workspace_id': ws.id })
    .whereIn('workspace_members.role', ['owner', 'admin', 'agent'])
    .whereNotNull('users.phone_e164')
    .whereNotNull('users.phone_verified_at')
    .orderBy('workspace_members.id')
    .select('users.*', 'workspace_members.role as member_role', 'workspace_members.payment_calls');
  return rows
    .filter((r) => (r.payment_calls == null ? r.member_role === 'owner' : Boolean(r.payment_calls)))
    .sort((a, b) => (a.member_role === 'owner' ? 0 : 1) - (b.member_role === 'owner' ? 0 : 1));
}

const maskPhone = (p) => (p ? `${p.slice(0, 4)} ••• ••• ${p.slice(-4)}` : null);

/** Settings plus the call chain, the platform line and the signed-in person's own setup. */
export async function alertsView(ws, user = null) {
  const { availability } = await import('../billing/outreach.js');
  const { getSetting } = await import('../platform/settings.service.js');
  const [avail, chain, cfg] = await Promise.all([
    availability(),
    callChain(ws),
    getSetting('billingOutreach'),
  ]);
  let me = null;
  if (user) {
    const [u, m] = await Promise.all([
      db('users').where({ id: user.id }).first(),
      db('workspace_members').where({ workspace_id: ws.id, user_id: user.id }).first(),
    ]);
    me = {
      phone: u?.phone_e164 ?? null,
      verified: Boolean(u?.phone_e164 && u.phone_verified_at),
      calls: m?.payment_calls == null ? m?.role === 'owner' : Boolean(m.payment_calls),
      canBeCalled: ['owner', 'admin', 'agent'].includes(m?.role),
      isOwner: m?.role === 'owner',
    };
  }
  const owner = chain.find((c) => c.member_role === 'owner');
  return {
    settings: paymentAlertSettings(ws),
    currency: ws.currency || 'NGN',
    calls: {
      // The platform has a voice line and allows payment calls.
      available: Boolean(avail.enabled && avail.calls && cfg.calls?.paymentCalls !== false),
      demo: Boolean(avail.demo),
      ownerPhone: owner?.phone_e164 ?? null,
      chain: chain.map((c) => ({
        name: c.name,
        role: c.member_role,
        phone: maskPhone(c.phone_e164),
        me: c.id === user?.id,
      })),
      retryMinutes: cfg.calls?.paymentRetryMinutes ?? 2,
      maxCalls: cfg.calls?.paymentMaxCalls ?? 6,
      quietStart: cfg.calls?.quietStart ?? 20,
      quietEnd: cfg.calls?.quietEnd ?? 8,
    },
    me,
  };
}

/** The signed-in member's own choice: ring me when a customer pays. */
export async function setMyPaymentCalls(ws, user, calls) {
  await db('workspace_members')
    .where({ workspace_id: ws.id, user_id: user.id })
    .update({ payment_calls: Boolean(calls) });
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
  } else if (payment.document_id) {
    const d = await db('sales_documents').where({ id: payment.document_id }).first();
    if (d) {
      const { docNumber } = await import('../invoicing/service.js');
      Object.assign(out, {
        customer: d.customer_name || 'A customer',
        customerPhone: d.customer_phone,
        customerEmail: d.customer_email,
        what: `invoice ${docNumber(d)}`,
        whatSpoken: `invoice number ${d.number}`,
        items: [d.title || `Invoice ${docNumber(d)}`],
        itemsSpoken: null,
        link: `/app/w/${ws.public_id}/orders/documents/${d.public_id}`,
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
    ...popupView(c, kind),
    id: test ? `test-${Date.now()}` : payment.public_id,
    test,
    sound: Boolean(s.sound),
    // Money received: the pop-up (unless switched off, then a toast).
    loud: kind === 'succeeded' && s.popup !== false,
  });
  out.realtime = true;

  // In-app + urgent push (stays on the phone's screen until tapped), dashboard open or not.
  if (kind === 'succeeded') {
    const { notifyWorkspace } = await import('../notifications/service.js');
    await notifyWorkspace(ws.id, ['owner', 'admin'], {
      type: 'order_paid',
      title: `${test ? '[Test] ' : ''}${HEADLINE.succeeded(c)}`,
      body: `For ${c.what}. Tap to attend to the customer.`,
      link: c.link,
      urgent: true,
    });
  }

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
      // A test rings only the first person in the chain, once.
      out.call = await startPaymentCalls(ws, {
        paymentId: null,
        vars,
        issueKey,
        quiet: false,
        rounds: 1,
        max: 1,
      });
    } else {
      await enqueue(
        'payments.alert.call',
        {
          workspaceId: ws.id,
          paymentId: payment.id,
          vars,
          issueKey,
          quiet: Boolean(s.callQuietHours),
        },
        { workspaceId: ws.id, uniqueKey: issueKey, maxAttempts: 2 },
      );
      out.call = { queued: true };
    }
  }
  return out;
}

// ---------------------------------------------------------------- call chain (D-088)

/**
 * Start ringing the team: the chain goes round `rounds` times (at most `max` calls, Admin's cap),
 * one call at a time, until someone presses 1 / says they're on it, or clicks "Attend to customer"
 * in the dashboard. If nobody confirms, the owner gets a text with the details at the end.
 */
export async function startPaymentCalls(
  ws,
  { paymentId, vars, issueKey, quiet = true, rounds = null, max = null },
) {
  const { getSetting } = await import('../platform/settings.service.js');
  const cfg = await getSetting('billingOutreach');
  const chain = await callChain(ws);
  if (!chain.length) return { skipped: 'no_one_to_call' };
  const r = rounds ?? paymentAlertSettings(ws).callRounds ?? 2;
  const steps = [];
  for (let k = 0; k < r; k++) for (const u of chain) steps.push(u.id);
  const escalation = {
    paymentId,
    steps: steps.slice(0, max ?? cfg.calls?.paymentMaxCalls ?? 6),
    i: 0,
    quiet,
  };
  return paymentCallStep(ws, { vars, issueKey, escalation });
}

async function attendedBy(paymentId) {
  if (!paymentId) return null;
  const p = await db('payments').where({ id: paymentId }).first('attended_by', 'attended_at');
  return p?.attended_at ? p : null;
}

/** Ring step `escalation.i` (skipping people who opted out or lost their number since). */
export async function paymentCallStep(ws, { vars, issueKey, escalation }) {
  const { placePaymentCall, sendAlert, ownerOf } = await import('../billing/outreach.js');
  if (await attendedBy(escalation.paymentId)) return { skipped: 'attended' };
  const chainIds = new Set((await callChain(ws)).map((u) => u.id));
  let { i } = escalation;
  while (i < escalation.steps.length && !chainIds.has(escalation.steps[i])) i += 1;
  if (i >= escalation.steps.length) {
    // Nobody confirmed: the owner gets the details by text (once).
    if (escalation.paymentId) {
      const owner = await ownerOf(ws);
      await sendAlert(ws, 'payment_received', vars, { issueKey, user: owner });
    }
    return { skipped: 'exhausted' };
  }
  const user = await db('users').where({ id: escalation.steps[i] }).first();
  const esc = { ...escalation, i };
  const r = await placePaymentCall(ws, vars, {
    issueKey,
    user,
    escalation: esc,
    quiet: escalation.quiet,
  });
  // The provider refused the call: move straight on to the next person.
  if (r?.status === 'failed') await onPaymentCallEnded(r);
  // If the provider never reports the end of the call, carry on anyway after 8 minutes.
  else if (r?.status === 'calling')
    await enqueue(
      'payments.alert.call.watchdog',
      { rowId: r.id },
      { workspaceId: ws.id, runAt: new Date(Date.now() + 8 * 60_000), maxAttempts: 1 },
    );
  return r;
}

/** A payment call ended: stop if someone is attending, otherwise ring the next step. */
export async function onPaymentCallEnded(row) {
  const v = json(row.context, {});
  const esc = v.escalation;
  if (!esc) return;
  if (json(row.actions, []).includes('attending') || (await attendedBy(esc.paymentId))) return;
  const next = esc.i + 1;
  const { getSetting } = await import('../platform/settings.service.js');
  const cfg = await getSetting('billingOutreach');
  // Within a round the next person is rung straight away; a new round waits a little first.
  const again = next < esc.steps.length && esc.steps[next] === esc.steps[0];
  const delayMs = again ? Number(cfg.calls?.paymentRetryMinutes ?? 2) * 60_000 : 0;
  const { escalation: _drop, ...vars } = v;
  await enqueue(
    'payments.alert.call.next',
    {
      workspaceId: row.workspace_id,
      vars,
      issueKey: row.issue_key,
      escalation: { ...esc, i: next },
    },
    {
      workspaceId: row.workspace_id,
      uniqueKey: `${row.issue_key}:${next}`.slice(0, 191),
      runAt: new Date(Date.now() + delayMs),
      maxAttempts: 2,
    },
  );
}

/**
 * Someone is attending to the paying customer (pressed 1 on the call, or "Attend to customer" in
 * the dashboard). The first one wins; everyone's alarm stops and no one else is rung.
 */
export async function markAttending(ws, paymentId, user) {
  if (!paymentId || !user) return null;
  const n = await db('payments')
    .where({ id: paymentId, workspace_id: ws.id })
    .whereNull('attended_at')
    .update({ attended_by: user.id, attended_at: new Date() });
  const p = await db('payments').where({ id: paymentId }).first();
  if (!p) return null;
  if (!n) {
    const by = p.attended_by ? await db('users').where({ id: p.attended_by }).first('name') : null;
    return { already: p.attended_by !== user.id, byName: by?.name ?? 'Someone' };
  }
  emitter(ws.id, 'payment.attended', {
    id: p.public_id,
    by: user.name ?? 'A teammate',
    byId: user.public_id ?? null,
  });
  return { already: false, byName: user.name };
}

function popupView(c, kind) {
  return {
    kind,
    title: HEADLINE[kind](c),
    body: kind === 'succeeded' ? `For ${c.what}` : INTRO[kind](c),
    amount: c.amount,
    customer: c.customer,
    customerPhone: c.customerPhone,
    what: c.what,
    link: c.link,
  };
}

/** How long a missed payment keeps popping up on the next visit. */
export const POPUP_WINDOW_HOURS = 48;

/**
 * Payments received in the last two days that nobody attended to and this person hasn't dismissed:
 * the dashboard shows their pop-ups when it opens, so a payment that came in while it was closed
 * isn't missed (D-175).
 */
export async function missedPayments(ws, user) {
  if (paymentAlertSettings(ws).popup === false) return [];
  const rows = await db('payments')
    .where({ workspace_id: ws.id, status: 'succeeded' })
    .whereNull('attended_at')
    .where('created_at', '>=', new Date(Date.now() - POPUP_WINDOW_HOURS * 3600_000))
    .whereRaw("JSON_EXTRACT(COALESCE(alerts, '{}'), '$.succeeded') IS NOT NULL")
    .orderBy('id')
    .limit(30);
  const out = [];
  for (const p of rows) {
    const dismissed = json(p.alerts, {}).dismissed ?? [];
    if (dismissed.includes(user.id)) continue;
    out.push({
      ...popupView(await paymentContext(p, ws), 'succeeded'),
      id: p.public_id,
      test: false,
      sound: false,
      loud: true,
      missed: true,
    });
    if (out.length >= 10) break;
  }
  return out;
}

/** "Dismiss" on the pop-up: hidden for this person only; teammates still see it. */
export async function dismissPayment(ws, paymentPublicId, user) {
  const p = await db('payments').where({ public_id: paymentPublicId, workspace_id: ws.id }).first();
  if (!p) return null;
  const alerts = json(p.alerts, {});
  alerts.dismissed = [...new Set([...(alerts.dismissed ?? []), user.id])].slice(-50);
  await db('payments')
    .where({ id: p.id })
    .update({ alerts: JSON.stringify(alerts) });
  return { ok: true };
}

/** Dashboard "Attend to customer". */
export async function attendPayment(ws, paymentPublicId, user) {
  const p = await db('payments').where({ public_id: paymentPublicId, workspace_id: ws.id }).first();
  if (!p) return null;
  const r = await markAttending(ws, p.id, user);
  const fresh = await db('payments').where({ id: p.id }).first();
  const by = fresh.attended_by
    ? await db('users').where({ id: fresh.attended_by }).first('name')
    : null;
  return {
    attended: true,
    by: by?.name ?? null,
    mine: fresh.attended_by === user.id,
    already: Boolean(r?.already),
  };
}

registerJob('payments.alert.call', async ({ workspaceId, paymentId, vars, issueKey, quiet }) => {
  const ws = await db('workspaces').where({ id: workspaceId }).whereNull('deleted_at').first();
  if (!ws) return;
  await startPaymentCalls(ws, { paymentId: paymentId ?? null, vars, issueKey, quiet });
});

registerJob('payments.alert.call.watchdog', async ({ rowId }) => {
  const row = await db('billing_outreach').where({ id: rowId }).first();
  if (!row || row.ended_at) return;
  const { finishOutreachCall } = await import('../billing/outreach.js');
  await finishOutreachCall(row, { providerStatus: 'no-answer' });
});

registerJob('payments.alert.call.next', async ({ workspaceId, vars, issueKey, escalation }) => {
  const ws = await db('workspaces').where({ id: workspaceId }).whereNull('deleted_at').first();
  if (!ws) return;
  await paymentCallStep(ws, { vars, issueKey, escalation });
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
