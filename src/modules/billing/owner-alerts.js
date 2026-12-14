/**
 * Owner alerts (D-131): tell the owner, on their phone, about problems that quietly cost them
 * customers. A text (WhatsApp, else SMS) comes first; a short AI call only when it's still not fixed.
 *
 *   allowance at 90%            text only
 *   allowance used up           text, then a call after `callAfterMinutes` if still used up
 *   connection broken           text, then a call after `callAfterMinutes` if still broken
 *     (own AI key rejected or out of credit, WhatsApp/SMS connection rejected, own Voicebip key
 *     rejected or balance low)
 *   customer waiting for a person   the team gets the usual push; a call after `waitingMinutes`
 *     if nobody replied and the business is open
 *
 * Every call: re-checks the problem first, one call per problem, never in quiet hours, at most
 * `maxCallsPerDay` per business, and only when the owner left that kind of call switched on. Calls
 * go through the billing outreach line (`billingOutreach.calls`) and are logged in billing_outreach.
 */
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { on } from '../../lib/events.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { getSetting } from '../platform/settings.service.js';
import { counter, monthKey, dayKey } from '../ai/metering.js';
import { OWNER_CALL_PREF, alertPrefs, dial, ownerOf, quietUntil, sendAlert } from './outreach.js';

const base = () => env.APP_URL.replace(/\/$/, '');
const link = (ws, path) => `${base()}/app/w/${ws.public_id}${path}`;
const OWNER_REASONS = Object.keys(OWNER_CALL_PREF);

export async function ownerAlertSettings() {
  const cfg = await getSetting('billingOutreach');
  return {
    enabled: true,
    usage: true,
    connections: true,
    waiting: true,
    warnAt: 90,
    callAfterMinutes: 120,
    waitingMinutes: 10,
    maxCallsPerDay: 3,
    voicebipLowBalance: 1000,
    ...(cfg.ownerAlerts ?? {}),
  };
}

const loadWs = (id) => db('workspaces').where({ id }).whereNull('deleted_at').first();

// ---------------------------------------------------------------- calls

/**
 * Ring the owner about an owner alert. `deferQuiet`: during quiet hours, try again when they end
 * (re-checking the problem then); otherwise skip.
 */
export async function placeOwnerCall(
  ws,
  reason,
  vars,
  { issueKey, check = null, deferQuiet = true, now = new Date() },
) {
  const cfg = await getSetting('billingOutreach');
  const oa = await ownerAlertSettings();
  if (!cfg.enabled || !cfg.calls.enabled || !oa.enabled) return { skipped: 'disabled' };
  const owner = await ownerOf(ws);
  if (!owner?.phone_e164 || !owner.phone_verified_at) return { skipped: 'no_verified_phone' };
  const prefs = alertPrefs(owner);
  if (!prefs.calls || prefs[OWNER_CALL_PREF[reason]] === false)
    return { skipped: 'owner_opted_out' };
  const made = await db('billing_outreach')
    .where({ issue_key: issueKey, kind: 'call' })
    .first('id');
  if (made) return { skipped: 'already_called' };
  const today = await db('billing_outreach')
    .where({ workspace_id: ws.id, kind: 'call' })
    .whereIn('reason', OWNER_REASONS)
    .where('created_at', '>', new Date(now.getTime() - 86_400_000))
    .count({ n: '*' })
    .first();
  if (Number(today.n) >= Number(oa.maxCallsPerDay)) return { skipped: 'daily_cap' };
  const later = quietUntil(cfg, ws.timezone || 'Africa/Lagos', now);
  if (later) {
    if (!deferQuiet) return { skipped: 'quiet_hours' };
    await enqueue(
      'owner.alerts.call',
      { workspaceId: ws.id, reason, vars, issueKey, check },
      { runAt: later, uniqueKey: `ocq:${issueKey}`, workspaceId: ws.id },
    );
    return { deferred: later };
  }
  return dial(ws, owner, cfg, { reason, vars, issueKey });
}

/** Text now; for `withCall`, ring later if the problem is still there. */
async function raise(ws, reason, vars, { issueKey, check = null, withCall = false }) {
  const message = await sendAlert(ws, reason, vars, { issueKey });
  if (['disabled', 'no_verified_phone'].includes(message?.skipped)) return { message };
  if (!withCall) return { message };
  const oa = await ownerAlertSettings();
  await enqueue(
    'owner.alerts.call',
    { workspaceId: ws.id, reason, vars, issueKey, check },
    {
      delayMs: Number(oa.callAfterMinutes) * 60_000,
      uniqueKey: `oc:${issueKey}`,
      workspaceId: ws.id,
    },
  );
  return { message, callQueued: true };
}

registerJob('owner.alerts.call', async ({ workspaceId, reason, vars, issueKey, check }) => {
  const ws = await loadWs(workspaceId);
  if (!ws || !(await stillBroken(ws, check))) return;
  await placeOwnerCall(ws, reason, vars, { issueKey, check });
});

/** Is the problem still there? (Checked again right before ringing.) */
export async function stillBroken(ws, check) {
  if (!check) return true;
  switch (check.type) {
    case 'usage': {
      const a = (await allowances(ws)).find((x) => x.key === check.key);
      return Boolean(a && a.used >= a.limit);
    }
    case 'channel': {
      const ch = await db('channels').where({ id: check.id, workspace_id: ws.id }).first();
      return Boolean(ch && ch.status !== 'disconnected' && ch.last_error);
    }
    case 'ai_key': {
      const key = await db('ai_keys')
        .where({ workspace_id: ws.id, provider: check.provider })
        .first();
      if (!key) return false;
      if (key.status === 'invalid') return true;
      if (!check.credit) return false;
      // Out of credit: fixed once the key is saved again or answers again.
      const since = new Date(check.since);
      if (key.updated_at && new Date(key.updated_at) > since) return false;
      const ok = await db('usage_events')
        .where({ workspace_id: ws.id, provider: check.provider, key_source: 'own' })
        .where('created_at', '>', since)
        .first('id');
      return !ok;
    }
    case 'voicebip':
      return Boolean(await voicebipProblem(ws, check.problem));
    default:
      return true;
  }
}

// ---------------------------------------------------------------- allowances

const WHAT = {
  ai_messages: 'AI messages',
  voice_minutes: 'voice minutes',
  voice_minutes_ng: 'Nigerian line minutes',
  sms_messages: 'texts through us',
};
const STOPPED = {
  ai_messages: 'your AI assistant has stopped replying',
  voice_minutes: 'your AI receptionist has stopped answering calls',
  voice_minutes_ng: 'your AI receptionist has stopped answering your Nigerian line',
  sms_messages: 'texts to customers have stopped',
};

/** The monthly allowances that stop something when used up, for this business right now. */
export async function allowances(ws) {
  const { effectiveLimits, voiceSplit } = await import('./limits.js');
  const { limits } = await effectiveLimits(ws);
  const period = monthKey();
  const out = [];
  const add = (key, used) => {
    const limit = Number(limits[key] ?? 0);
    if (limit > 0) out.push({ key, used: Number(used), limit });
  };
  // AI messages count only while the business answers on the platform's key.
  if (Number(limits.ai_messages) > 0) {
    const own = await db('ai_keys')
      .where({ workspace_id: ws.id })
      .whereNot({ status: 'invalid' })
      .first('id');
    if (!own) add('ai_messages', await counter(ws.id, period, 'global_messages'));
  }
  const sub = await db('subscriptions').where({ workspace_id: ws.id }).first('allow_overage');
  const lines = await db('phone_numbers')
    .where({ workspace_id: ws.id, own_account: false })
    .whereNot({ status: 'released' })
    .first('id');
  // Pay-as-you-go voice never stops, so there's nothing to warn about.
  if (lines && !sub?.allow_overage) {
    const v = await voiceSplit(ws, period);
    add('voice_minutes', v.voice_minutes);
    if (limits.voice_minutes_ng != null) add('voice_minutes_ng', v.voice_minutes_ng);
  }
  const sms = await db('channels')
    .where({ workspace_id: ws.id, provider: 'platform_sms' })
    .whereNot({ status: 'disconnected' })
    .first('id');
  if (sms) add('sms_messages', await counter(ws.id, period, 'sms_messages'));
  return out;
}

/** Compare usage with the allowances; text at `warnAt`%, text + later call at 100%. */
export async function checkUsage(ws) {
  const oa = await ownerAlertSettings();
  if (!oa.enabled || !oa.usage) return [];
  const raised = [];
  const month = monthKey();
  for (const a of await allowances(ws)) {
    const pct = (a.used / a.limit) * 100;
    if (pct < Number(oa.warnAt)) continue;
    const full = a.used >= a.limit;
    const reason = full ? 'usage_exhausted' : 'usage_warning';
    const vars = {
      workspace: ws.name,
      what: WHAT[a.key],
      used: a.used.toLocaleString('en'),
      limit: a.limit.toLocaleString('en'),
      stopped: STOPPED[a.key],
      url: link(ws, '/billing'),
    };
    await raise(ws, reason, vars, {
      issueKey: `usage:${ws.id}:${month}:${a.key}:${full ? 100 : 'warn'}`,
      check: { type: 'usage', key: a.key },
      withCall: full,
    });
    raised.push({ key: a.key, reason });
  }
  return raised;
}

const lastNoted = new Map();
/**
 * Something used part of an allowance (a platform AI reply, a call, a text): check usage soon.
 * Throttled to one check per business every 10 minutes (in memory, then a unique job key).
 */
export async function noteUsage(workspaceId) {
  const now = Date.now();
  if (!workspaceId || now - (lastNoted.get(workspaceId) ?? 0) < 600_000) return;
  lastNoted.set(workspaceId, now);
  if (lastNoted.size > 5000) lastNoted.clear();
  await enqueue(
    'owner.alerts.usage',
    { workspaceId },
    {
      delayMs: 30_000,
      uniqueKey: `oau:${workspaceId}:${Math.floor(now / 600_000)}`,
      workspaceId,
    },
  ).catch((err) => logger.warn({ err: err.message }, 'usage check not queued'));
}

/** Tests: forget the in-memory throttle. */
export function resetUsageThrottle() {
  lastNoted.clear();
}

registerJob('owner.alerts.usage', async ({ workspaceId }) => {
  const ws = await loadWs(workspaceId);
  if (ws) await checkUsage(ws);
});

// ---------------------------------------------------------------- connections

/**
 * A connection the business relies on stopped working. One text per problem per day, then a call
 * after `callAfterMinutes` if `check` says it's still broken.
 */
export async function connectionBroken(ws, { key, problem, effect, path, check }) {
  try {
    const oa = await ownerAlertSettings();
    if (!oa.enabled || !oa.connections) return { skipped: 'disabled' };
    if (typeof ws === 'number') ws = await loadWs(ws);
    if (!ws) return { skipped: 'no_workspace' };
    return await raise(
      ws,
      'connection_broken',
      { workspace: ws.name, problem, effect, url: link(ws, path) },
      { issueKey: `conn:${ws.id}:${key}:${dayKey()}`, check, withCall: true },
    );
  } catch (err) {
    logger.warn({ err: err.message, key }, 'connection alert failed');
    return { error: err.message };
  }
}

const PROVIDER_NAME = { openai: 'OpenAI', anthropic: 'Anthropic', voyage: 'Voyage' };

/** The business's own AI key was rejected (called from markKeyInvalid). */
export function aiKeyRejected(workspaceId, provider) {
  return connectionBroken(workspaceId, {
    key: `ai_key:${provider}`,
    problem: `Your ${PROVIDER_NAME[provider] ?? provider} key was rejected`,
    effect: 'your AI assistant may stop replying',
    path: '/settings/ai',
    check: { type: 'ai_key', provider },
  });
}

/** Provider messages that mean "your own account has no credit left". */
export const isCreditError = (err) =>
  /insufficient_quota|credit balance|exceeded your current quota|billing.*(hard )?limit|payment required/i.test(
    String(err?.message ?? ''),
  ) || err?.status === 402;

/** The business's own AI account is out of credit. */
export function aiKeyOutOfCredit(workspaceId, provider) {
  return connectionBroken(workspaceId, {
    key: `ai_credit:${provider}`,
    problem: `Your ${PROVIDER_NAME[provider] ?? provider} account is out of credit`,
    effect: 'your AI assistant may stop replying',
    path: '/settings/ai',
    check: { type: 'ai_key', provider, credit: true, since: new Date().toISOString() },
  });
}

const CHANNEL_NAME = {
  whatsapp: 'WhatsApp',
  sms: 'SMS',
  messenger: 'Messenger',
  instagram: 'Instagram',
  telegram: 'Telegram',
};

/** Errors that mean the connection itself is broken (not one bad message). */
export const isConnectionError = (err) =>
  [401, 403].includes(err?.status) ||
  /\b(401|403)\b|access token|session has expired|token.*expired|unauthori[sz]ed|invalid api ?key|OAuthException|authenticat/i.test(
    String(err?.message ?? ''),
  );

/** A channel's provider rejected our credentials (called from the outbound send job). */
export function channelBroken(channel) {
  const name = CHANNEL_NAME[channel.type] ?? 'channel';
  return connectionBroken(channel.workspace_id, {
    key: `channel:${channel.id}`,
    problem: `Your ${name} connection stopped working`,
    effect: `replies on ${name} aren’t reaching customers`,
    path: `/channels/m/${channel.public_id}`,
    check: { type: 'channel', id: channel.id },
  });
}

/** The business's own Voicebip account: 'key' (rejected), 'balance' (low) or null. */
async function voicebipProblem(ws, only = null) {
  const { ownDriver } = await import('../receptionist/voicebip.js');
  const driver = await ownDriver(ws.id);
  if (!driver) return null;
  const oa = await ownerAlertSettings();
  try {
    const { balance } = await driver.testConnection();
    await db('integrations')
      .where({ workspace_id: ws.id, provider: 'voicebip', status: 'error' })
      .update({ status: 'connected', last_error: null });
    const low = balance?.amount != null && Number(balance.amount) < Number(oa.voicebipLowBalance);
    if (low && (!only || only === 'balance')) return { problem: 'balance', balance };
    return null;
  } catch (err) {
    if (![401, 403].includes(err.status)) return null; // Voicebip down: not the business's problem
    await db('integrations')
      .where({ workspace_id: ws.id, provider: 'voicebip' })
      .update({ status: 'error', last_error: String(err.message).slice(0, 500) });
    return !only || only === 'key' ? { problem: 'key' } : null;
  }
}

/** Every few hours: own Voicebip accounts with a rejected key or a low balance. */
export async function checkVoicebipAccounts() {
  const oa = await ownerAlertSettings();
  if (!oa.enabled || !oa.connections) return { checked: 0 };
  const rows = await db('integrations')
    .where({ provider: 'voicebip' })
    .whereNot('status', 'disconnected')
    .select('workspace_id');
  let raised = 0;
  for (const { workspace_id: id } of rows) {
    const ws = await loadWs(id);
    if (!ws) continue;
    try {
      const p = await voicebipProblem(ws);
      if (!p) continue;
      const amount =
        p.balance && `${p.balance.currency === 'NGN' ? '₦' : ''}${p.balance.amount}`.trim();
      await connectionBroken(ws, {
        key: `voicebip_${p.problem}`,
        problem:
          p.problem === 'key'
            ? 'Your Voicebip account rejected our key'
            : `Your Voicebip balance is low (${amount})`,
        effect:
          p.problem === 'key'
            ? 'your phone line can’t take calls'
            : 'your phone line stops taking calls when it runs out',
        path: '/receptionist/numbers',
        check: { type: 'voicebip', problem: p.problem },
      });
      raised++;
    } catch (err) {
      logger.warn({ err: err.message, workspaceId: id }, 'voicebip account check failed');
    }
  }
  return { checked: rows.length, raised };
}

registerJob('owner.alerts.voicebip', async () => {
  await checkVoicebipAccounts();
});

// ---------------------------------------------------------------- customer waiting

on('conversation.handoff', async ({ workspaceId, conversationId, reason }) => {
  // A message left while closed isn't urgent: the team sees it when they open.
  if (reason === 'offline') return;
  const oa = await ownerAlertSettings();
  if (!oa.enabled || !oa.waiting) return;
  const h = await db('handoffs')
    .where({ workspace_id: workspaceId, conversation_id: conversationId })
    .whereNull('resolved_at')
    .orderBy('id', 'desc')
    .first('id');
  if (!h) return;
  await enqueue(
    'owner.alerts.waiting',
    { workspaceId, conversationId, handoffId: h.id },
    {
      delayMs: Number(oa.waitingMinutes) * 60_000,
      uniqueKey: `ocw:${h.id}`,
      workspaceId,
    },
  );
});

/** Still nobody replied since the customer asked for a person? Returns the call's details or null. */
export async function waitingDetails(ws, { conversationId, handoffId }) {
  const h = await db('handoffs').where({ id: handoffId, workspace_id: ws.id }).first();
  const conv = await db('conversations').where({ id: conversationId, workspace_id: ws.id }).first();
  if (!h || h.resolved_at || !conv || !conv.handoff_reason || conv.status === 'closed') return null;
  const replied = await db('messages')
    .where({ conversation_id: conv.id, sender: 'agent' })
    .where('created_at', '>', h.created_at)
    .first('id');
  if (replied) return null;
  const [contact, last] = await Promise.all([
    db('contacts').where({ id: conv.contact_id }).first('name', 'phone_e164', 'email'),
    db('messages')
      .where({ conversation_id: conv.id, sender: 'contact' })
      .whereNotNull('body')
      .orderBy('id', 'desc')
      .first('body'),
  ]);
  const minutes = Math.max(1, Math.round((Date.now() - new Date(h.created_at).getTime()) / 60_000));
  return {
    conv,
    vars: {
      workspace: ws.name,
      customer: contact?.name || 'A customer',
      question: last?.body ? String(last.body).replace(/\s+/g, ' ').slice(0, 160) : '',
      minutes: String(minutes),
      url: link(ws, `/inbox/${conv.public_id}`),
    },
  };
}

/** Within the business's opening hours (the assistant's business hours when it has them set). */
async function isOpenNow(ws, conv) {
  if (!conv.bot_id) return true;
  const bot = await db('bots').where({ id: conv.bot_id }).first();
  if (!bot) return true;
  const { widgetConfig, isOpen } = await import('../widget/config.js');
  const w = widgetConfig(bot);
  return !w.businessHours?.enabled || isOpen(w.businessHours, ws.timezone);
}

registerJob('owner.alerts.waiting', async ({ workspaceId, conversationId, handoffId }) => {
  const ws = await loadWs(workspaceId);
  if (!ws) return;
  const d = await waitingDetails(ws, { conversationId, handoffId });
  if (!d || !(await isOpenNow(ws, d.conv))) return;
  // A call about a waiting customer is useless hours later: never deferred to the morning.
  await placeOwnerCall(ws, 'customer_waiting', d.vars, {
    issueKey: `wait:${handoffId}`,
    deferQuiet: false,
  });
});
