/**
 * Usage metering, quotas and spend caps (ARCHITECTURE.md §6.1).
 * Every AI call writes a usage_events row and bumps usage_counters, so quota
 * checks are a single primary-key lookup.
 */
import { db } from '../../db/knex.js';
import { getSetting, setSetting } from '../platform/settings.service.js';
import { logger } from '../../lib/logger.js';

export const monthKey = (d = new Date()) => d.toISOString().slice(0, 7);
export const dayKey = (d = new Date()) => d.toISOString().slice(0, 10);

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));

export async function bump(workspaceId, period, metric, by) {
  if (!by) return;
  await db.raw(
    'INSERT INTO usage_counters (workspace_id, period, metric, value) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE value = value + VALUES(value)',
    [workspaceId, period, metric, Math.round(by)],
  );
}

export async function counter(workspaceId, period, metric) {
  const row = await db('usage_counters')
    .where({ workspace_id: workspaceId, period, metric })
    .first('value');
  return Number(row?.value ?? 0);
}

/** USD micro-dollars for a chat call, from Admin → AI → model prices. */
export function chatCostMicros(ai, model, input, output) {
  const m = (ai.models ?? []).find((x) => x.id === model);
  if (!m) return 0;
  return Math.round(input * (m.input ?? 0) + output * (m.output ?? 0));
}

export function embedCostMicros(ai, model, tokens) {
  return Math.round(tokens * (ai.embeddingPrices?.[model] ?? 0));
}

/**
 * Plan rules + workspace overrides for the platform (global) key.
 * @returns {Promise<{allowed: boolean, reason?: string, cta?: string[], quota: object}>}
 */
export async function globalKeyStatus(workspace) {
  const ai = await getSetting('ai');
  const { effectiveLimits } = await import('../billing/limits.js');
  const eff = await effectiveLimits(workspace);
  const plan = { code: eff.code };
  const limits = eff.limits;
  const rule = ai.plans?.[plan?.code] ?? { allowGlobal: false, spendCapUsd: 0 };
  const override = await db('feature_overrides')
    .where({ workspace_id: workspace.id, feature_key: 'ai_global_key' })
    .first('mode');
  const wsSettings = json(workspace.settings);
  const capUsd = wsSettings.ai?.spendCapUsd ?? rule.spendCapUsd ?? 0;
  const month = monthKey();
  const [messages, spent] = await Promise.all([
    counter(workspace.id, month, 'global_messages'),
    counter(workspace.id, month, 'global_cost_micros'),
  ]);
  const quota = {
    messages: { used: messages, limit: limits.ai_messages ?? 0 },
    spend: { usedMicros: spent, capMicros: capUsd > 0 ? capUsd * 1e6 : null },
    plan: plan?.code,
    override: override?.mode ?? null,
  };
  const deny = (reason, cta) => ({ allowed: false, reason, cta, quota });
  if (!ai.globalKey?.enabled) return deny('The platform AI key is turned off.', ['add_key']);
  if (ai.globalKey.disabledUntil && new Date(ai.globalKey.disabledUntil) > new Date()) {
    return deny('The platform AI key is paused for today. Add your own key to keep going.', [
      'add_key',
    ]);
  }
  if (override?.mode === 'force_off')
    return deny('The platform AI key is not available for this workspace.', ['add_key']);
  // Free trial of the platform keys for businesses that don't pay for a plan (D-084).
  if (override?.mode !== 'force_on') {
    const { keyTrialFor, endedReason } = await import('./keyTrial.js');
    const trial = await keyTrialFor(workspace);
    if (trial) {
      quota.trial = { endsAt: trial.endsAt, daysLeft: trial.daysLeft, ended: trial.ended };
      if (trial.ended) return deny(await endedReason(trial), ['add_key', 'upgrade', 'contact']);
    }
  }
  if (override?.mode !== 'force_on' && !rule.allowGlobal) {
    return deny(
      'Your plan needs its own AI key. Add an OpenAI or Anthropic key in Settings → AI keys.',
      ['add_key', 'buy_credits'],
    );
  }
  if (quota.messages.limit && messages >= quota.messages.limit) {
    return deny(
      `You’ve used all ${quota.messages.limit.toLocaleString('en')} AI messages included this month.`,
      ['add_key', 'upgrade', 'buy_credits'],
    );
  }
  if (quota.spend.capMicros && spent >= quota.spend.capMicros) {
    return deny('This workspace reached its monthly AI spend cap on the platform key.', [
      'add_key',
      'upgrade',
      'buy_credits',
    ]);
  }
  return { allowed: true, quota };
}

/** Record one AI call. Trips the platform daily cap when exceeded. */
export async function recordUsage({
  workspaceId,
  botId = null,
  kind,
  provider,
  model,
  input = 0,
  output = 0,
  units = 0,
  costMicros = 0,
  keySource,
  failover = false,
  latencyMs = null,
}) {
  await db('usage_events').insert({
    workspace_id: workspaceId,
    bot_id: botId,
    kind,
    provider,
    model,
    input_tokens: input,
    output_tokens: output,
    units,
    cost_micros: costMicros,
    key_source: keySource,
    failover,
    latency_ms: latencyMs,
  });
  const month = monthKey();
  const onPlatform = keySource !== 'own';
  await Promise.all([
    kind === 'chat' && bump(workspaceId, month, 'messages', 1),
    bump(workspaceId, month, 'tokens', input + output),
    bump(workspaceId, month, 'cost_micros', costMicros),
    onPlatform && kind === 'chat' && bump(workspaceId, month, 'global_messages', 1),
    onPlatform && bump(workspaceId, month, 'global_cost_micros', costMicros),
    onPlatform && keySource === 'global' && bump(0, dayKey(), 'global_cost_micros', costMicros),
  ]);
  if (onPlatform && keySource === 'global') await checkDailyCap();
  // Allowance nearly or fully used: tell the owner (D-131).
  if (onPlatform && kind === 'chat' && workspaceId) {
    const { noteUsage } = await import('../billing/owner-alerts.js');
    await noteUsage(workspaceId);
  }
}

let lastCapCheck = 0;
export async function checkDailyCap(force = false) {
  if (!force && Date.now() - lastCapCheck < 5_000) return false;
  lastCapCheck = Date.now();
  const ai = await getSetting('ai');
  const capMicros = (ai.globalKey?.dailyCapUsd ?? 0) * 1e6;
  if (!capMicros) return false;
  const spent = await counter(0, dayKey(), 'global_cost_micros');
  if (spent < capMicros) return false;
  if (ai.globalKey.disabledUntil && new Date(ai.globalKey.disabledUntil) > new Date()) return true;
  const midnight = new Date();
  midnight.setUTCHours(24, 0, 0, 0);
  await setSetting('ai', { globalKey: { disabledUntil: midnight.toISOString() } });
  logger.warn(
    { spentMicros: spent, capMicros },
    'platform daily AI cap reached: global keys paused',
  );
  const { notifyStaff } = await import('../notifications/service.js');
  await notifyStaff({
    type: 'ai.daily_cap',
    title: 'Daily AI spend cap reached',
    body: `Platform-key spend hit $${(spent / 1e6).toFixed(2)} today (cap $${(capMicros / 1e6).toFixed(2)}). Platform keys are paused until midnight UTC.`,
    link: '/app/admin/ai',
  });
  return true;
}
