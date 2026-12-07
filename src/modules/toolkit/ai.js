/** Small AI helper for the toolkit: one completion, metered; null in Demo Mode (callers fall back). */
import { getSetting } from '../platform/settings.service.js';
import { resolveChat } from '../ai/resolve.js';
import { recordUsage, chatCostMicros } from '../ai/metering.js';
import { db } from '../../db/knex.js';

export async function aiText(ws, { system, prompt, maxTokens = 500 }) {
  const ai = await getSetting('ai');
  const bot = await db('bots')
    .where({ workspace_id: ws.id })
    .whereNull('deleted_at')
    .orderBy('id')
    .first();
  let resolved;
  try {
    resolved = await resolveChat(ws, {
      provider: bot?.provider ?? ai.defaults.provider,
      model: bot?.model ?? ai.defaults.model,
    });
  } catch {
    return null;
  }
  if (resolved.keySource === 'mock') return null;
  const out = await resolved.driver.chat({
    model: resolved.model,
    system,
    messages: [{ role: 'user', content: String(prompt).slice(0, 6000) }],
    maxTokens,
  });
  const u = out.usage ?? {};
  await recordUsage({
    workspaceId: ws.id,
    botId: bot?.id ?? null,
    kind: 'chat',
    provider: resolved.provider,
    model: resolved.model,
    input: u.input ?? 0,
    output: u.output ?? 0,
    costMicros: chatCostMicros(ai, resolved.model, u.input ?? 0, u.output ?? 0),
    keySource: resolved.keySource,
  });
  return String(out.text ?? '').trim() || null;
}
