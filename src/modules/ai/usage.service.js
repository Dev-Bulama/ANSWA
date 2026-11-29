/** Usage reporting for the workspace (Settings → AI) and the admin (Admin → AI usage). */
import { db } from '../../db/knex.js';
import { getSetting } from '../platform/settings.service.js';
import { counter, dayKey, globalKeyStatus } from './metering.js';

function daySeries(days) {
  const out = [];
  for (let i = days - 1; i >= 0; i--)
    out.push(new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10));
  return out;
}

const dateOf = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));

export async function workspaceUsage(workspace, days = 30) {
  const since = new Date(Date.now() - (days - 1) * 86400_000);
  since.setUTCHours(0, 0, 0, 0);
  const [rows, byModel, status] = await Promise.all([
    db('usage_events')
      .where('workspace_id', workspace.id)
      .where('created_at', '>=', since)
      .select(db.raw('DATE(created_at) as d'), 'key_source')
      .sum({ cost: 'cost_micros', tin: 'input_tokens', tout: 'output_tokens' })
      .count({ calls: '*' })
      .select(db.raw("SUM(kind = 'chat') as messages"))
      .groupByRaw('DATE(created_at), key_source'),
    db('usage_events')
      .where('workspace_id', workspace.id)
      .where('created_at', '>=', since)
      .select('provider', 'model', 'kind')
      .sum({ cost: 'cost_micros', tin: 'input_tokens', tout: 'output_tokens' })
      .count({ calls: '*' })
      .groupBy('provider', 'model', 'kind')
      .orderBy('cost', 'desc'),
    globalKeyStatus(workspace),
  ]);
  const series = daySeries(days).map((d) => {
    const dayRows = rows.filter((r) => dateOf(r.d) === d);
    const pick = (src) =>
      dayRows.filter((r) => (src === 'own' ? r.key_source === 'own' : r.key_source !== 'own'));
    const sum = (list, k) => list.reduce((a, r) => a + Number(r[k] ?? 0), 0);
    return {
      date: d,
      messagesOwn: sum(pick('own'), 'messages'),
      messagesPlatform: sum(pick('platform'), 'messages'),
      tokens: sum(dayRows, 'tin') + sum(dayRows, 'tout'),
      costMicros: sum(dayRows, 'cost'),
    };
  });
  return {
    series,
    totals: {
      messages: series.reduce((a, s) => a + s.messagesOwn + s.messagesPlatform, 0),
      tokens: series.reduce((a, s) => a + s.tokens, 0),
      costMicros: series.reduce((a, s) => a + s.costMicros, 0),
    },
    byModel: byModel.map((m) => ({
      provider: m.provider,
      model: m.model,
      kind: m.kind,
      calls: Number(m.calls),
      tokens: Number(m.tin) + Number(m.tout),
      costMicros: Number(m.cost),
    })),
    platformKey: { allowed: status.allowed, reason: status.reason ?? null, quota: status.quota },
  };
}

export async function adminUsage(days = 30) {
  const since = new Date(Date.now() - (days - 1) * 86400_000);
  since.setUTCHours(0, 0, 0, 0);
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  const ai = await getSetting('ai');
  const [daily, byProvider, top, month, today] = await Promise.all([
    db('usage_events')
      .where('created_at', '>=', since)
      .select(db.raw('DATE(created_at) as d'), 'key_source')
      .sum({ cost: 'cost_micros' })
      .count({ calls: '*' })
      .groupByRaw('DATE(created_at), key_source'),
    db('usage_events')
      .where('created_at', '>=', monthStart)
      .select('provider', 'model', 'key_source')
      .sum({ cost: 'cost_micros', tin: 'input_tokens', tout: 'output_tokens' })
      .count({ calls: '*' })
      .groupBy('provider', 'model', 'key_source')
      .orderBy('cost', 'desc'),
    db('usage_events as u')
      .join('workspaces as w', 'w.id', 'u.workspace_id')
      .where('u.created_at', '>=', monthStart)
      .whereNot('u.key_source', 'own')
      .select('w.public_id as id', 'w.name')
      .sum({ cost: 'u.cost_micros' })
      .count({ calls: '*' })
      .groupBy('w.id', 'w.public_id', 'w.name')
      .orderBy('cost', 'desc')
      .limit(10),
    db('usage_events')
      .where('created_at', '>=', monthStart)
      .whereNot('key_source', 'own')
      .sum({ cost: 'cost_micros' })
      .first(),
    counter(0, dayKey(), 'global_cost_micros'),
  ]);
  return {
    series: daySeries(days).map((d) => {
      const r = daily.filter((x) => dateOf(x.d) === d);
      const get = (src) =>
        r.filter((x) => (src === 'own' ? x.key_source === 'own' : x.key_source !== 'own'));
      return {
        date: d,
        platformCostMicros: get('platform').reduce((a, x) => a + Number(x.cost), 0),
        ownCalls: get('own').reduce((a, x) => a + Number(x.calls), 0),
        platformCalls: get('platform').reduce((a, x) => a + Number(x.calls), 0),
      };
    }),
    byModel: byProvider.map((m) => ({
      provider: m.provider,
      model: m.model,
      keySource: m.key_source,
      calls: Number(m.calls),
      tokens: Number(m.tin) + Number(m.tout),
      costMicros: Number(m.cost),
    })),
    topWorkspaces: top.map((t) => ({
      id: t.id,
      name: t.name,
      calls: Number(t.calls),
      costMicros: Number(t.cost),
    })),
    platformMonthMicros: Number(month?.cost ?? 0),
    platformTodayMicros: today,
    dailyCapMicros: (ai.globalKey?.dailyCapUsd ?? 0) * 1e6,
    disabledUntil: ai.globalKey?.disabledUntil ?? null,
  };
}
