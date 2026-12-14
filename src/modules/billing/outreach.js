/**
 * Billing alerts on the owner's phone (D-079).
 *
 * - Messages: WhatsApp (approved templates) or SMS from the platform's own sender, for trial
 *   endings, renewal reminders, failed payments, confirmations, grace ending and downgrades.
 * - AI calls for urgent moments: the first failed payment, the day before the grace period ends and
 *   the trial's last day. The call can text the pay link, take a call-back request, answer simple
 *   billing questions, or stop future calls.
 *
 * Safeguards: only the owner's verified number; the owner's own switches (SMS, WhatsApp, calls); quiet
 * hours in the workspace's time zone; at most `maxPerIssue` calls per billing problem; Admin's global
 * switches. Every message and call is logged in `billing_outreach` with its cost.
 */
import crypto from 'node:crypto';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { newPublicId } from '../../lib/ids.js';
import { getSetting, getSecret, brandName } from '../platform/settings.service.js';
import { platformChannelDriver } from '../../adapters/channels/index.js';
import { voiceDriver } from '../../adapters/voice/index.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { addDays, zonedParts, zonedToUtc } from '../bookings/time.js';

const json = (v, d = null) => (typeof v === 'string' ? JSON.parse(v) : (v ?? d));
const base = () => env.APP_URL.replace(/\/$/, '');

/** Reasons that also get an AI call (when the owner allows calls). */
export const CALL_REASONS = new Set(['payment_failed', 'grace_ending', 'trial_last_day']);

// ---------------------------------------------------------------- owner and prefs

export function alertPrefs(user) {
  return {
    sms: true,
    whatsapp: true,
    calls: true,
    // Owner alert calls (D-131), each on its own switch.
    usageCalls: true,
    connectionCalls: true,
    waitingCalls: true,
    ...json(user?.billing_alerts, {}),
  };
}

/** Owner alert reasons (D-131) and the switch that turns their calls off. */
export const OWNER_CALL_PREF = {
  usage_warning: 'usageCalls',
  usage_exhausted: 'usageCalls',
  connection_broken: 'connectionCalls',
  customer_waiting: 'waitingCalls',
};

export async function ownerOf(ws) {
  return db('workspace_members')
    .join('users', 'users.id', 'workspace_members.user_id')
    .where({ 'workspace_members.workspace_id': ws.id, 'workspace_members.role': 'owner' })
    .orderBy('workspace_members.id')
    .first('users.*');
}

// ---------------------------------------------------------------- senders

/** The platform's SMS and WhatsApp senders (demo drivers while Demo Mode allows and nothing is set). */
export async function senders() {
  const cfg = await getSetting('billingOutreach');
  const demo = env.DEMO_MODE !== 'off';
  const out = { sms: null, whatsapp: null };
  if (cfg.sms.enabled) {
    const apiKey = await getSecret('billingOutreach.sms.apiKey');
    const p = cfg.sms.provider;
    const creds =
      p === 'termii'
        ? { apiKey, senderId: cfg.sms.senderId }
        : p === 'africastalking'
          ? { apiKey, username: cfg.sms.username, from: cfg.sms.senderId || undefined }
          : { accountSid: cfg.sms.username, authToken: apiKey, from: cfg.sms.senderId };
    const ready =
      apiKey &&
      (p === 'termii' ? cfg.sms.senderId : p === 'twilio' ? cfg.sms.senderId : true) &&
      (p === 'termii' || cfg.sms.username);
    if (ready && env.DEMO_MODE !== 'on') out.sms = await platformChannelDriver('sms', p, creds);
    else if (demo) out.sms = await platformChannelDriver('sms', 'demo', {});
  }
  if (cfg.whatsapp.enabled) {
    const accessToken = await getSecret('billingOutreach.whatsapp.accessToken');
    if (accessToken && cfg.whatsapp.phoneNumberId && env.DEMO_MODE !== 'on')
      out.whatsapp = await platformChannelDriver('whatsapp', 'meta', {
        accessToken,
        phoneNumberId: cfg.whatsapp.phoneNumberId,
      });
    else if (demo) out.whatsapp = await platformChannelDriver('whatsapp', 'demo', {});
  }
  return out;
}

/** What Admin and the owner's settings page show as available. */
export async function availability() {
  const cfg = await getSetting('billingOutreach');
  const s = await senders();
  const voice = cfg.calls.enabled ? await voiceDriver(cfg.calls.provider) : null;
  return {
    enabled: Boolean(cfg.enabled),
    sms: Boolean(s.sms),
    whatsapp: Boolean(s.whatsapp),
    calls: Boolean(voice && (cfg.calls.from || voice.isMock)),
    demo: Boolean(s.sms?.isMock || s.whatsapp?.isMock || voice?.isMock),
  };
}

// ---------------------------------------------------------------- quiet hours

/** When quiet hours end, or null when it's fine to contact the owner now. */
export function quietUntil(cfg, tz, now = new Date()) {
  const start = Number(cfg.calls.quietStart ?? 20);
  const end = Number(cfg.calls.quietEnd ?? 8);
  if (start === end) return null;
  const p = zonedParts(now, tz);
  const quiet = start > end ? p.hh >= start || p.hh < end : p.hh >= start && p.hh < end;
  if (!quiet) return null;
  const day = start > end && p.hh >= start ? addDays(p.date, 1) : p.date;
  return zonedToUtc(day, `${String(end).padStart(2, '0')}:05`, tz);
}

// ---------------------------------------------------------------- wording

const TEXT = {
  trial_ending: (v) =>
    `${v.brand}: your free trial of ${v.plan} for ${v.workspace} ends on ${v.date}. Choose a plan to keep its features: ${v.url}`,
  trial_last_day: (v) =>
    `${v.brand}: your ${v.plan} trial for ${v.workspace} ends tomorrow. Choose a plan to keep its features: ${v.url}`,
  renewal_reminder: (v) =>
    `${v.brand}: ${v.workspace}'s ${v.plan} plan renews on ${v.date} (${v.total}). ${v.method ?? ''} Manage billing: ${v.url}`,
  payment_failed: (v) =>
    `${v.brand}: we couldn't take ${v.total} for ${v.workspace}'s ${v.plan} plan. Pay here to keep it active until ${v.graceUntil}: ${v.url}`,
  action_required: (v) =>
    `${v.brand}: your bank needs you to confirm the ${v.total} payment for ${v.workspace}. Confirm here: ${v.url}`,
  grace_ending: (v) =>
    `${v.brand}: ${v.workspace}'s ${v.plan} plan moves to Free on ${v.graceUntil} unless ${v.total} is paid. Pay here: ${v.url}`,
  downgraded: (v) =>
    `${v.brand}: ${v.workspace} is now on the Free plan. ${v.reason ?? ''} Choose a plan any time: ${v.url}`,
  keys_trial_ending: (v) =>
    `${v.brand}: the free built-in AI for ${v.workspace} ends on ${v.date}. Add your own AI key or choose a plan to keep your assistant answering: ${v.url} Need help? ${v.contact}`,
  keys_trial_ended: (v) =>
    `${v.brand}: the free built-in AI for ${v.workspace} ended on ${v.date}, so AI replies are paused. Add your own AI key or choose a plan: ${v.url} Need help? ${v.contact}`,
  pay_link: (v) =>
    `${v.brand}: here's your payment link for ${v.workspace} (${v.total ?? v.plan}): ${v.url}`,
  usage_warning: (v) =>
    `${v.brand}: ${v.workspace} has used ${v.used} of its ${v.limit} ${v.what} this month. Top up or upgrade so nothing stops: ${v.url}`,
  usage_exhausted: (v) =>
    `${v.brand}: ${v.workspace} has used all ${v.limit} ${v.what} this month, so ${v.stopped}. Top up or upgrade to turn it back on: ${v.url}`,
  connection_broken: (v) =>
    `${v.brand}: ${v.problem} for ${v.workspace}, so ${v.effect}. Fix it here: ${v.url}`,
  customer_waiting: (v) =>
    `${v.workspace}: ${v.customer} has waited ${v.minutes} minutes for a reply${v.question ? `: "${v.question}"` : '.'} Reply here: ${v.url}`,
  fix_link: (v) => `${v.brand}: here's the link for ${v.workspace}: ${v.url}`,
  monthly_report: (v) =>
    `${v.brand}: ${v.workspace} in ${v.month}: ${v.summary}. Full report: ${v.url}`,
  payment_received: (v) =>
    `${v.workspace}: ${v.customer} just paid ${v.amount} for ${v.what}.${v.customerPhone ? ` Customer's number: ${v.customerPhone}.` : ''} Details: ${v.url}`,
};

/** WhatsApp template body variables, in order (Admin shows these next to each template name). */
export const TEMPLATE_PARAMS = {
  trial_ending: ['workspace', 'plan', 'date', 'url'],
  trial_last_day: ['workspace', 'plan', 'date', 'url'],
  renewal_reminder: ['workspace', 'plan', 'date', 'total', 'url'],
  payment_failed: ['workspace', 'plan', 'total', 'graceUntil', 'url'],
  action_required: ['workspace', 'total', 'url'],
  grace_ending: ['workspace', 'plan', 'total', 'graceUntil', 'url'],
  downgraded: ['workspace', 'url'],
  pay_link: ['workspace', 'total', 'url'],
  payment_received: ['workspace', 'customer', 'amount', 'what', 'url'],
  keys_trial_ending: ['workspace', 'date', 'url'],
  keys_trial_ended: ['workspace', 'date', 'url'],
  usage_warning: ['workspace', 'used', 'limit', 'what', 'url'],
  usage_exhausted: ['workspace', 'limit', 'what', 'stopped', 'url'],
  connection_broken: ['workspace', 'problem', 'effect', 'url'],
  customer_waiting: ['workspace', 'customer', 'minutes', 'question', 'url'],
  fix_link: ['workspace', 'url'],
  monthly_report: ['workspace', 'month', 'summary', 'url'],
};

export function smsText(reason, vars) {
  return TEXT[reason](vars).replace(/\s+/g, ' ').trim();
}

function waTemplate(cfg, reason, vars) {
  return {
    name: cfg.whatsapp.templates?.[reason] ?? `billing_${reason}`,
    language: cfg.whatsapp.language || 'en',
    components: [
      {
        type: 'body',
        parameters: TEMPLATE_PARAMS[reason].map((k) => ({
          type: 'text',
          text: String(vars[k] ?? '-').slice(0, 300),
        })),
      },
    ],
  };
}

// ---------------------------------------------------------------- messages

async function costFor(kind, ws, minutes = 1) {
  const cfg = await getSetting('billingOutreach');
  const cur = ws.currency === 'USD' ? 'USD' : 'NGN';
  const rate = kind === 'call' ? cfg.costs.callMinute : cfg.costs[kind];
  return { cost_minor: Number(rate?.[cur] ?? 0) * minutes, currency: cur };
}

async function insertRow(row) {
  const public_id = newPublicId();
  const [id] = await db('billing_outreach').insert({ public_id, ...row });
  return db('billing_outreach').where({ id }).first();
}

/**
 * Text the owner (WhatsApp first, then SMS). Each (problem, reason) is sent once; outside quiet hours
 * only. Returns the logged row, or { skipped | deferred }.
 */
export async function sendAlert(
  ws,
  reason,
  vars,
  { issueKey, invoiceId = null, now = new Date(), user = null },
) {
  const cfg = await getSetting('billingOutreach');
  if (!cfg.enabled) return { skipped: 'disabled' };
  // Billing alerts go to the owner; payment alerts can go to whoever is on the call (D-088).
  const owner = user ?? (await ownerOf(ws));
  if (!owner?.phone_e164 || !owner.phone_verified_at) return { skipped: 'no_verified_phone' };
  const prefs = alertPrefs(owner);
  // Sent during a call, or about a payment that just came in: never held back for quiet hours.
  const waitsForMorning = ![
    'pay_link',
    'fix_link',
    'payment_received',
    'customer_waiting',
  ].includes(reason);
  if (!['pay_link', 'fix_link'].includes(reason)) {
    const dup = await db('billing_outreach')
      .where({ issue_key: issueKey, reason, user_id: owner.id })
      .whereIn('kind', ['sms', 'whatsapp'])
      .whereIn('status', ['sent', 'queued'])
      .first('id');
    if (dup) return { skipped: 'duplicate' };
    const later = waitsForMorning ? quietUntil(cfg, ws.timezone || 'Africa/Lagos', now) : null;
    if (later) {
      await enqueue(
        'billing.outreach.send',
        { workspaceId: ws.id, reason, vars, issueKey, invoiceId },
        { runAt: later, uniqueKey: `bo:${issueKey}:${reason}`, workspaceId: ws.id },
      );
      return { deferred: later };
    }
  }
  const s = await senders();
  const order = [
    prefs.whatsapp && s.whatsapp ? ['whatsapp', s.whatsapp] : null,
    prefs.sms && s.sms ? ['sms', s.sms] : null,
  ].filter(Boolean);
  if (!order.length) return { skipped: 'no_sender' };
  const brand = await brandName();
  const v = { ...vars, brand };
  let last = null;
  for (const [kind, driver] of order) {
    const row = await insertRow({
      workspace_id: ws.id,
      user_id: owner.id,
      invoice_id: invoiceId,
      issue_key: issueKey,
      reason,
      kind,
      to_e164: owner.phone_e164,
      status: 'queued',
      provider: driver.isMock ? 'demo' : kind === 'whatsapp' ? 'meta' : cfg.sms.provider,
      context: JSON.stringify(vars),
      ...(await costFor(kind, ws)),
    });
    try {
      const msg =
        kind === 'whatsapp'
          ? { to: owner.phone_e164, template: waTemplate(cfg, reason, v), text: smsText(reason, v) }
          : { to: owner.phone_e164, text: smsText(reason, v) };
      const r = await driver.send(msg);
      await db('billing_outreach')
        .where({ id: row.id })
        .update({ status: 'sent', provider_ref: r?.externalId ?? null, summary: msg.text });
      return db('billing_outreach').where({ id: row.id }).first();
    } catch (err) {
      logger.warn({ err: err.message, kind, reason }, 'billing alert failed');
      await db('billing_outreach')
        .where({ id: row.id })
        .update({ status: 'failed', cost_minor: 0, detail: String(err.message).slice(0, 300) });
      last = row;
    }
  }
  return db('billing_outreach').where({ id: last.id }).first();
}

registerJob('billing.outreach.send', async ({ workspaceId, reason, vars, issueKey, invoiceId }) => {
  const ws = await db('workspaces').where({ id: workspaceId }).whereNull('deleted_at').first();
  if (!ws || !(await stillRelevant(ws, reason, invoiceId))) return;
  await sendAlert(ws, reason, vars, { issueKey, invoiceId });
});

/** A deferred alert or call is dropped when the problem was solved in the meantime. */
async function stillRelevant(ws, reason, invoiceId) {
  if (invoiceId) {
    const inv = await db('invoices').where({ id: invoiceId }).first('status');
    if (inv && inv.status !== 'open') return false;
  }
  if (reason === 'trial_last_day' || reason === 'trial_ending') {
    const sub = await db('subscriptions').where({ workspace_id: ws.id }).first('status');
    if (sub?.status !== 'trialing') return false;
  }
  return true;
}

// ---------------------------------------------------------------- calls

/** Ring the owner about an urgent billing problem (at most `maxPerIssue` calls per problem). */
export async function placeCall(
  ws,
  reason,
  vars,
  { issueKey, invoiceId = null, now = new Date() },
) {
  const cfg = await getSetting('billingOutreach');
  if (!cfg.enabled || !cfg.calls.enabled) return { skipped: 'disabled' };
  const owner = await ownerOf(ws);
  if (!owner?.phone_e164 || !owner.phone_verified_at) return { skipped: 'no_verified_phone' };
  if (!alertPrefs(owner).calls) return { skipped: 'owner_opted_out' };
  const made = await db('billing_outreach')
    .where({ issue_key: issueKey, kind: 'call' })
    .whereNot('status', 'skipped')
    .count({ n: '*' })
    .first();
  if (Number(made.n) >= Number(cfg.calls.maxPerIssue ?? 2)) return { skipped: 'max_calls' };
  const later = quietUntil(cfg, ws.timezone || 'Africa/Lagos', now);
  if (later) {
    await enqueue(
      'billing.outreach.call',
      { workspaceId: ws.id, reason, vars, issueKey, invoiceId },
      { runAt: later, uniqueKey: `bc:${issueKey}:${reason}`, workspaceId: ws.id },
    );
    return { deferred: later };
  }
  return dial(ws, owner, cfg, { reason, vars, issueKey, invoiceId });
}

/** Place the call and log it (shared by billing, payment and owner alert calls). */
export async function dial(ws, owner, cfg, { reason, vars, issueKey, invoiceId = null }) {
  const driver = await voiceDriver(cfg.calls.provider);
  const from = cfg.calls.from || (driver?.isMock ? '+15005550006' : '');
  if (!driver || !from) return { skipped: 'no_phone_line' };
  const row = await insertRow({
    workspace_id: ws.id,
    user_id: owner.id,
    invoice_id: invoiceId,
    issue_key: issueKey,
    reason,
    kind: 'call',
    to_e164: owner.phone_e164,
    status: 'calling',
    provider: driver.isMock ? 'demo' : driver.provider,
    context: JSON.stringify({ ...vars, ownerName: owner.name }),
    transcript: JSON.stringify([]),
    actions: JSON.stringify([]),
    currency: ws.currency === 'USD' ? 'USD' : 'NGN',
  });
  try {
    const { sid } = await driver.call({
      to: owner.phone_e164,
      from,
      url: `${base()}/voice/billing/${row.public_id}`,
      statusCallback: `${base()}/voice/billing/${row.public_id}/status`,
      timeout: 25,
      number: { provider_sid: cfg.calls.appId, provider_meta: { appId: cfg.calls.appId } },
    });
    await db('billing_outreach')
      .where({ id: row.id })
      .update({ provider_ref: sid ?? null });
  } catch (err) {
    logger.warn({ err: err.message, reason }, 'billing call failed');
    await db('billing_outreach')
      .where({ id: row.id })
      .update({ status: 'failed', detail: String(err.message).slice(0, 300) });
  }
  return db('billing_outreach').where({ id: row.id }).first();
}

/**
 * Ring one person on the team because a customer just paid (D-087, D-088). `escalation` is the
 * call chain ({ paymentId, steps: [userId…], i, quiet }) carried on the call so the next person can
 * be rung when this call ends without anyone confirming. With `quiet`, nothing rings during quiet
 * hours (a call about a payment is useless hours later; the email, push and dashboard alarm stay).
 */
export async function placePaymentCall(
  ws,
  vars,
  { issueKey, user = null, escalation = null, quiet = true, now = new Date() },
) {
  const cfg = await getSetting('billingOutreach');
  if (!cfg.enabled || !cfg.calls.enabled || cfg.calls.paymentCalls === false)
    return { skipped: 'disabled' };
  const target = user ?? (await ownerOf(ws));
  if (!target?.phone_e164 || !target.phone_verified_at) return { skipped: 'no_verified_phone' };
  // Step i of the chain follows exactly i earlier calls; more means this step already rang.
  const made = await db('billing_outreach')
    .where({ issue_key: issueKey, kind: 'call' })
    .count({ n: '*' })
    .first();
  if (Number(made.n) > (escalation?.i ?? 0)) return { skipped: 'duplicate' };
  if (quiet && quietUntil(cfg, ws.timezone || 'Africa/Lagos', now))
    return { skipped: 'quiet_hours' };
  return dial(ws, target, cfg, {
    reason: 'payment_received',
    vars: escalation ? { ...vars, escalation } : vars,
    issueKey,
  });
}

registerJob('billing.outreach.call', async ({ workspaceId, reason, vars, issueKey, invoiceId }) => {
  const ws = await db('workspaces').where({ id: workspaceId }).whereNull('deleted_at').first();
  if (!ws || !(await stillRelevant(ws, reason, invoiceId))) return;
  await placeCall(ws, reason, vars, { issueKey, invoiceId });
});

/** One entry point for billing events: a message, plus a call for urgent reasons. */
export async function billingAlert(ws, reason, vars, opts) {
  try {
    const message = await sendAlert(ws, reason, vars, opts);
    const call =
      CALL_REASONS.has(reason) && opts.call !== false
        ? await placeCall(ws, reason, vars, opts)
        : null;
    return { message, call };
  } catch (err) {
    logger.error({ err, reason }, 'billing alert error');
    return { error: err.message };
  }
}

// ---------------------------------------------------------------- the call itself

const STOP =
  /\b(stop calling|don'?t call|do not call|stop (these|the) calls|unsubscribe|remove (me|my number))\b/i;
const HUMAN =
  /\b(refund|person|human|agent|someone|speak to|talk to|call (me )?back|later|busy|not now|tomorrow|another time|driving|in a meeting)\b/i;
const BYE =
  /\b(bye|goodbye|that'?s (all|it)|nothing else|i'?m good|no,? thanks?|thank you|thanks)\b/i;
const NO = /^\s*(no|nope|not really|no need)\b/i;
const YES = /\b(yes|yeah|yep|sure|ok(ay)?|please|send|text|link|whatsapp|go ahead|do that)\b/i;
const Q = [
  [/\b(how much|amount|cost|price|charge|owe)\b/i, 'amount'],
  [/\b(why|declin|fail|what happened|wrong|didn'?t go)\b/i, 'why'],
  [/\b(card|change|update|another|different|transfer|bank|ussd)\b/i, 'card'],
  [/\b(when|deadline|how long|date|until|days?)\b/i, 'when'],
  [/\b(lose|data|happen|downgrad|free plan|delete|stop working)\b/i, 'what_happens'],
  [/\b(cancel)\b/i, 'cancel'],
  [/\b(who (is|are) (this|you)|what is this|is this real|scam)\b/i, 'who'],
];

export const ATTEND_PROMPT =
  'Press 1, or say I’m on it, to confirm you’re attending to this customer. Press 2 to hear it again.';

/** What the payment call says first (and again when the owner says "repeat"). */
function paymentNews(v) {
  const who = v.customer && v.customer !== 'A customer' ? v.customer : 'A customer';
  const phone = v.customerPhone
    ? ` Their number is ${String(v.customerPhone).replace(/\D/g, '').split('').join(' ')}.`
    : '';
  return `${who} just paid ${v.amountSpoken ?? v.amount} for ${v.whatSpoken ?? v.what}.${v.itemsSpoken ? ` ${v.itemsSpoken}.` : ''}${phone}`;
}

export const OWNER_PROMPT =
  'Press 1, or say text me, and I’ll text you the link. Press 2 to hear it again.';

/** What an owner alert call says (D-131): one short sentence about the problem. */
function ownerNews(v, reason, brand) {
  const hi = `Hello${v.ownerName ? ` ${String(v.ownerName).split(' ')[0]}` : ''}, this is your assistant from ${brand ?? v.brand}, calling about ${v.workspace}.`;
  const what = {
    usage_warning: `You’ve used ${v.used} of your ${v.limit} ${v.what} this month.`,
    usage_exhausted: `You’ve used all ${v.limit} ${v.what} included this month, so ${v.stopped}.`,
    connection_broken: `${v.problem}, so ${v.effect}.`,
    customer_waiting: `${v.customer} has been waiting ${v.minutes} minutes for someone to reply.${v.question ? ` They asked: ${v.question}` : ''}`,
  }[reason];
  return `${hi} ${what}`;
}

export function opening(row, brand) {
  const v = json(row.context, {});
  if (row.reason === 'payment_received')
    return `Hello${v.ownerName ? ` ${String(v.ownerName).split(' ')[0]}` : ''}, this is your AI assistant from ${brand}, with a payment alert for ${v.workspace}. ${paymentNews(v)} ${ATTEND_PROMPT}`;
  if (OWNER_CALL_PREF[row.reason]) return `${ownerNews(v, row.reason, brand)} ${OWNER_PROMPT}`;
  const hi = `Hello${v.ownerName ? ` ${String(v.ownerName).split(' ')[0]}` : ''}, this is the automated billing assistant from ${brand}, calling about ${v.workspace}.`;
  const offer =
    row.reason === 'trial_last_day'
      ? 'Would you like me to text you a link to choose a plan?'
      : 'Would you like me to text you the payment link now?';
  const what = {
    payment_failed: `Your ${v.plan} payment of ${v.total} didn’t go through. Your plan stays active until ${spokenDate(v.graceUntil)}.`,
    grace_ending: `Your ${v.plan} plan is still unpaid, and it moves to the free plan on ${spokenDate(v.graceUntil)}.`,
    trial_last_day: `Your free trial of ${v.plan} ends tomorrow.`,
  }[row.reason];
  return `${hi} ${what} ${offer} You can also ask me a question, or say stop calling.`;
}

function spokenDate(iso) {
  if (!iso) return 'soon';
  const d = new Date(`${String(iso).slice(0, 10)}T12:00:00Z`);
  return d.toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });
}

function answer(kind, row) {
  const v = json(row.context, {});
  const trial = row.reason === 'trial_last_day';
  switch (kind) {
    case 'amount':
      return trial
        ? `The ${v.plan} plan is ${v.total ?? 'shown on the plans page'}.`
        : `The amount due is ${v.total} for the ${v.plan} plan.`;
    case 'why':
      return trial
        ? 'Nothing is wrong: your free trial is simply ending.'
        : `Your bank or card provider declined it${v.failure ? `, with the message: ${v.failure}` : ''}. That usually means the card has expired, has a limit, or needs confirming. You can pay with another card from the link.`;
    case 'card':
      return 'The link lets you pay with a different card, and that card is saved for your next renewal. In Nigeria you can also pay by bank transfer on the same page.';
    case 'when':
      return trial
        ? 'Your trial ends tomorrow. You can choose a plan any time before or after that.'
        : `Your plan stays active until ${spokenDate(v.graceUntil)}.`;
    case 'what_happens':
      return 'Nothing is deleted. If it isn’t paid, the workspace moves to the free plan and paid features pause until you choose a plan again.';
    case 'cancel':
      return 'You can cancel any time from Billing in your dashboard, and your data is kept.';
    case 'who':
      return `I’m an automated assistant calling for ${v.brand ?? 'your software provider'} about your account for ${v.workspace}. I’ll never ask for your card details on the phone.`;
    default:
      return null;
  }
}

async function addTo(row, field, item) {
  const list = json(row[field], []);
  list.push(item);
  row[field] = JSON.stringify(list);
  await db('billing_outreach')
    .where({ id: row.id })
    .update({ [field]: row[field] });
}

/** Text the pay link during a call (WhatsApp or SMS). */
async function sendLink(ws, row) {
  const v = json(row.context, {});
  const r = await sendAlert(ws, 'pay_link', v, {
    issueKey: row.issue_key,
    invoiceId: row.invoice_id,
  });
  return r?.kind ?? null;
}

/**
 * One turn of the billing call. Returns { say, action: 'gather' | 'hangup' }.
 * `text` is null when the owner said nothing.
 */
export async function callTurn(row, text, digits = null) {
  row = await db('billing_outreach').where({ id: row.id }).first();
  if (row.reason === 'payment_received') return paymentCallTurn(row, text, digits);
  if (OWNER_CALL_PREF[row.reason]) return ownerCallTurn(row, text, digits);
  const ws = await db('workspaces').where({ id: row.workspace_id }).first();
  const v = json(row.context, {});
  const done = json(row.actions, []);
  const linkSent = done.includes('link_sent');
  if (text) await addTo(row, 'transcript', { role: 'owner', text: String(text).slice(0, 500) });
  const out = async (say, action = 'gather') => {
    await addTo(row, 'transcript', { role: 'ai', text: say });
    return { say, action };
  };
  const offer = linkSent ? ' Anything else?' : ' Would you like me to text you the link?';

  if (!text) {
    const silent = done.filter((a) => a === 'silence').length;
    await addTo(row, 'actions', 'silence');
    if (silent >= 1) {
      if (!linkSent && (await sendLink(ws, row))) await addTo(row, 'actions', 'link_sent');
      return out('I’ll text you the details instead. Goodbye!', 'hangup');
    }
    return out('Sorry, I didn’t catch that. Would you like me to text you the link?');
  }
  if (STOP.test(text)) {
    const owner = await db('users').where({ id: row.user_id }).first();
    if (owner)
      await db('users')
        .where({ id: owner.id })
        .update({ billing_alerts: JSON.stringify({ ...alertPrefs(owner), calls: false }) });
    await addTo(row, 'actions', 'calls_stopped');
    return out(
      'Okay, I won’t call you about billing again. You’ll still get emails and texts. Goodbye!',
      'hangup',
    );
  }
  if (HUMAN.test(text)) {
    await db('billing_outreach')
      .where({ id: row.id })
      .update({ callback_requested_at: new Date() });
    await addTo(row, 'actions', 'callback');
    if (!linkSent && (await sendLink(ws, row))) await addTo(row, 'actions', 'link_sent');
    return out(
      'No problem. I’ve noted that you’d like a call back from our team, and I’ve texted you the link so it’s there when you need it. Goodbye!',
      'hangup',
    );
  }
  const q = Q.find(([re]) => re.test(text));
  if (q) {
    await addTo(row, 'actions', `asked_${q[1]}`);
    return out(
      `${answer(q[1], { ...row, context: JSON.stringify({ ...v, brand: await brandName() }) })}${offer}`,
    );
  }
  if (NO.test(text) || (linkSent && BYE.test(text))) {
    await addTo(row, 'actions', linkSent ? 'ended' : 'declined');
    return out(
      linkSent
        ? 'Thanks, and have a good day. Goodbye!'
        : 'Okay. You can pay any time from Billing in your dashboard. Goodbye!',
      'hangup',
    );
  }
  if (YES.test(text)) {
    if (linkSent) return out('I’ve already sent it to this number. Anything else?');
    const kind = await sendLink(ws, row);
    if (!kind)
      return out(
        'Sorry, I couldn’t send a text just now. You’ll find the link in your email. Goodbye!',
        'hangup',
      );
    await addTo(row, 'actions', 'link_sent');
    return out(
      `Done. I’ve sent the link by ${kind === 'whatsapp' ? 'WhatsApp' : 'text message'} to this number. Is there anything else I can help with?`,
    );
  }
  if (BYE.test(text)) return out('Thanks, goodbye!', 'hangup');
  return out(
    `I can text you the payment link, or arrange a call back from our team.${linkSent ? ' Anything else?' : ' Which would you like?'}`,
  );
}

const REPEAT = /\b(repeat|again|say that|what did you say|pardon|sorry|come again|who|how much)\b/i;
const ATTEND =
  /\b(on it|attending|i'?ll (attend|handle|take|get|call|see)|i will (attend|handle|take|call)|i'?m (coming|here|handling|attending|available)|got it|yes|yeah|yep|sure|ok(ay)?|confirm(ed)?)\b/i;
const CANT = /\b(can'?t|cannot|not available|busy|someone else|driving|in a meeting|later)\b/i;
const TEXT_ME = /\b(text|sms|message|send|whatsapp|details|number)\b/i;

/**
 * One turn of a "a customer just paid" call. Press 1 / "I'm on it" confirms: the team is told and
 * no one else is rung. Press 2 / "repeat" repeats. "Text me" texts the details. "Can't" or silence
 * ends the call and the next person in the chain is rung. "Stop calling" opts this person out.
 */
async function paymentCallTurn(row, text, digits) {
  const ws = await db('workspaces').where({ id: row.workspace_id }).first();
  const v = json(row.context, {});
  const done = json(row.actions, []);
  const user = await db('users').where({ id: row.user_id }).first();
  const said = text || (digits ? `[pressed ${digits}]` : null);
  if (said) await addTo(row, 'transcript', { role: 'owner', text: String(said).slice(0, 500) });
  const out = async (say, action = 'gather') => {
    await addTo(row, 'transcript', { role: 'ai', text: say });
    return { say, action };
  };
  const textDetails = async () => {
    const r = await sendAlert(ws, 'payment_received', v, { issueKey: row.issue_key, user });
    if (r?.status === 'sent') {
      await addTo(row, 'actions', 'details_sent');
      return r.kind;
    }
    return r?.skipped === 'duplicate' ? 'already' : null;
  };
  const d = String(digits ?? '').trim();
  if (!text && !d) {
    if (done.includes('silence'))
      return out('I’ll try someone else on your team. Goodbye!', 'hangup');
    await addTo(row, 'actions', 'silence');
    return out(`${paymentNews(v)} ${ATTEND_PROMPT}`);
  }
  if (text && STOP.test(text)) {
    await db('workspace_members')
      .where({ workspace_id: ws.id, user_id: row.user_id })
      .update({ payment_calls: false });
    await addTo(row, 'actions', 'payment_calls_stopped');
    return out(
      'Okay, I won’t call you about payments again. You’ll still get the emails. Goodbye!',
      'hangup',
    );
  }
  if (d === '1' || (text && ATTEND.test(text) && !CANT.test(text))) {
    const { markAttending } = await import('../payments/alerts.js');
    const r = await markAttending(ws, v.escalation?.paymentId, user);
    await addTo(row, 'actions', 'attending');
    if (r?.already)
      return out(
        `${r.byName} is already attending to this customer. Thank you. Goodbye!`,
        'hangup',
      );
    const kind = await textDetails();
    return out(
      `Thank you${user?.name ? `, ${String(user.name).split(' ')[0]}` : ''}. I’ve told your team you’re attending to this customer${kind && kind !== 'already' ? `, and texted you their details` : ''}. Goodbye!`,
      'hangup',
    );
  }
  if (d === '2' || (text && REPEAT.test(text))) {
    await addTo(row, 'actions', 'repeated');
    return out(`${paymentNews(v)} ${ATTEND_PROMPT}`);
  }
  if (text && (CANT.test(text) || NO.test(text) || BYE.test(text))) {
    await addTo(row, 'actions', 'cant_attend');
    return out('No problem. I’ll ring someone else on your team. Goodbye!', 'hangup');
  }
  if (text && TEXT_ME.test(text)) {
    const kind = await textDetails();
    if (!kind) return out(`Sorry, I couldn’t send a text just now. ${ATTEND_PROMPT}`);
    return out(
      `${kind === 'already' ? 'I’ve already texted you the details.' : `Done. I’ve sent the details by ${kind === 'whatsapp' ? 'WhatsApp' : 'text message'}.`} ${ATTEND_PROMPT}`,
    );
  }
  return out(ATTEND_PROMPT);
}

/**
 * One turn of an owner alert call (D-131). Kept short on purpose (calls cost money): press 1 or
 * "text me" sends the fix link and ends the call; press 2 repeats; "stop calling" turns off this
 * kind of call; silence twice texts the link anyway.
 */
async function ownerCallTurn(row, text, digits) {
  const ws = await db('workspaces').where({ id: row.workspace_id }).first();
  const v = json(row.context, {});
  const done = json(row.actions, []);
  const said = text || (digits ? `[pressed ${digits}]` : null);
  if (said) await addTo(row, 'transcript', { role: 'owner', text: String(said).slice(0, 500) });
  const out = async (say, action = 'gather') => {
    await addTo(row, 'transcript', { role: 'ai', text: say });
    return { say, action };
  };
  const sendFix = async () => {
    const r = await sendAlert(ws, 'fix_link', v, { issueKey: row.issue_key });
    if (r?.status !== 'sent') return null;
    await addTo(row, 'actions', 'link_sent');
    return r.kind;
  };
  const d = String(digits ?? '').trim();
  if (!text && !d) {
    if (done.includes('silence')) {
      await sendFix();
      return out('I’ll text you the details instead. Goodbye!', 'hangup');
    }
    await addTo(row, 'actions', 'silence');
    return out(`Sorry, I didn’t catch that. ${OWNER_PROMPT}`);
  }
  if (text && STOP.test(text)) {
    const user = await db('users').where({ id: row.user_id }).first();
    const key = OWNER_CALL_PREF[row.reason];
    if (user)
      await db('users')
        .where({ id: user.id })
        .update({ billing_alerts: JSON.stringify({ ...alertPrefs(user), [key]: false }) });
    await addTo(row, 'actions', 'calls_stopped');
    return out(
      'Okay, I won’t call you about this again. You’ll still get texts. Goodbye!',
      'hangup',
    );
  }
  if (d === '2' || (text && REPEAT.test(text) && !YES.test(text))) {
    await addTo(row, 'actions', 'repeated');
    return out(`${ownerNews(v, row.reason, await brandName())} ${OWNER_PROMPT}`);
  }
  if (d === '1' || (text && (YES.test(text) || TEXT_ME.test(text)) && !NO.test(text))) {
    const kind = await sendFix();
    return out(
      kind
        ? `Done. I’ve sent the link by ${kind === 'whatsapp' ? 'WhatsApp' : 'text message'}. Goodbye!`
        : 'Sorry, I couldn’t send a text just now. You’ll find it in your dashboard. Goodbye!',
      'hangup',
    );
  }
  if (text && (NO.test(text) || BYE.test(text) || CANT.test(text))) {
    await addTo(row, 'actions', 'declined');
    return out('Okay. You’ll find it in your dashboard. Goodbye!', 'hangup');
  }
  return out(OWNER_PROMPT);
}

const SUMMARY = {
  details_sent: 'texted the customer’s details',
  repeated: 'asked to hear it again',
  payment_calls_stopped: 'turned off payment calls',
  attending: 'confirmed they’re attending to the customer',
  cant_attend: 'couldn’t attend',
  link_sent: 'sent the payment link',
  callback: 'asked for a call back',
  calls_stopped: 'asked us to stop calling',
  declined: 'didn’t want the link',
  asked_amount: 'asked about the amount',
  asked_why: 'asked why it failed',
  asked_card: 'asked about changing card',
  asked_when: 'asked about the deadline',
  asked_what_happens: 'asked what happens next',
  asked_cancel: 'asked about cancelling',
  asked_who: 'asked who was calling',
};

export function summarize(row, answered) {
  const acts = [...new Set(json(row.actions, []))].map((a) => SUMMARY[a]).filter(Boolean);
  if (!answered) return 'Not answered.';
  if (!acts.length) return 'Answered; no action taken.';
  return `Answered; ${acts.join(', ')}.`.replace(/^./, (c) => c.toUpperCase());
}

/** Call ended (status callback): duration, cost, summary; a text instead when nobody answered. */
export async function finishOutreachCall(row, { durationS = 0, providerStatus = 'completed' }) {
  row = await db('billing_outreach').where({ id: row.id }).first();
  if (row.ended_at) return row;
  const ws = await db('workspaces').where({ id: row.workspace_id }).first();
  const answered = Boolean(row.answered_at) && !json(row.actions, []).includes('voicemail');
  const minutes = answered ? Math.max(1, Math.ceil(Number(durationS) / 60)) : 0;
  await db('billing_outreach')
    .where({ id: row.id })
    .update({
      status: answered ? 'completed' : providerStatus === 'failed' ? 'failed' : 'no_answer',
      duration_s: Number(durationS) || 0,
      ended_at: new Date(),
      summary: summarize(row, answered),
      ...(await costFor('call', ws, minutes)),
    });
  const fresh = await db('billing_outreach').where({ id: row.id }).first();
  if (row.reason === 'payment_received') {
    // Payment calls: ring the next person unless someone confirmed (texts come at the end).
    const { onPaymentCallEnded } = await import('../payments/alerts.js');
    await onPaymentCallEnded(fresh);
  } else if (!answered && ws) {
    const v = json(row.context, {});
    await sendAlert(ws, row.reason, v, { issueKey: row.issue_key, invoiceId: row.invoice_id });
  }
  return fresh;
}

// ---------------------------------------------------------------- phone verification

const hash = (code) => crypto.createHash('sha256').update(String(code)).digest('hex');

/** Text a 6-digit code to verify the owner's phone. Returns { sent, demoCode? }. */
export async function startVerification(user, phone) {
  const recent = await db('phone_verifications')
    .where({ user_id: user.id })
    .where('created_at', '>', new Date(Date.now() - 3600_000))
    .count({ n: '*' })
    .first();
  if (Number(recent.n) >= 5) return { limited: true };
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await db('phone_verifications').insert({
    user_id: user.id,
    phone_e164: phone,
    code_hash: hash(code),
    expires_at: new Date(Date.now() + 10 * 60_000),
  });
  const s = await senders();
  const driver = s.sms ?? s.whatsapp;
  if (!driver) return { sent: false };
  const brand = await brandName();
  await driver.send({
    to: phone,
    text: `${brand}: your verification code is ${code}. It expires in 10 minutes.`,
  });
  return { sent: true, ...(driver.isMock ? { demoCode: code } : {}) };
}

export async function confirmVerification(user, code) {
  const v = await db('phone_verifications')
    .where({ user_id: user.id })
    .where('expires_at', '>', new Date())
    .orderBy('id', 'desc')
    .first();
  if (!v || v.attempts >= 5) return false;
  await db('phone_verifications').where({ id: v.id }).increment('attempts', 1);
  const ok = crypto.timingSafeEqual(Buffer.from(hash(code)), Buffer.from(v.code_hash));
  if (!ok) return false;
  await db('users')
    .where({ id: user.id })
    .update({ phone_e164: v.phone_e164, phone_verified_at: new Date() });
  await db('phone_verifications').where({ user_id: user.id }).delete();
  return true;
}
