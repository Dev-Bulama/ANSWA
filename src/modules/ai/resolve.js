/**
 * Which provider, model and key answers a request (ARCHITECTURE.md §6.1):
 *   1. the workspace's own key for that provider
 *   2. the platform key, if allowed for the plan and under quota/caps
 *   3. Demo Mode mock, when no platform key is configured and DEMO_MODE != off
 *   4. otherwise a friendly AI_KEY_UNAVAILABLE error with CTAs
 */
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { decrypt } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import { getSetting, getSecret } from '../platform/settings.service.js';
import { buildDriver } from './drivers.js';
import { globalKeyStatus } from './metering.js';
import { MOCK_DIMS, MOCK_EMBED_MODEL } from '../../adapters/ai/mock.js';

export async function workspaceKey(workspaceId, provider) {
  const row = await db('ai_keys')
    .where({ workspace_id: workspaceId, provider })
    .whereNot({ status: 'invalid' })
    .first('key_enc');
  if (!row) return null;
  try {
    return decrypt(row.key_enc);
  } catch {
    return null;
  }
}

export const platformKey = (provider) => getSecret(`ai.${provider}.apiKey`);

function demoAllowed(hasPlatformKey) {
  if (env.DEMO_MODE === 'on') return true;
  return env.DEMO_MODE === 'auto' && !hasPlatformKey;
}

/** The platform is "live" for chat once any platform chat key exists: no more mock answers. */
async function anyPlatformChatKey() {
  for (const p of ['anthropic', 'openai']) if (await platformKey(p)) return true;
  return false;
}

/**
 * @returns {Promise<{driver: import('../../adapters/ai/interface.js').AIProvider, provider: string, model: string, keySource: 'own'|'global'|'mock'}>}
 */
export async function resolveChat(workspace, { provider, model }) {
  const ai = await getSetting('ai');
  if (env.DEMO_MODE !== 'on') {
    const own = await workspaceKey(workspace.id, provider);
    if (own) return { driver: buildDriver(provider, own, ai), provider, model, keySource: 'own' };
  }
  const platform = env.DEMO_MODE === 'on' ? '' : await platformKey(provider);
  if (platform) {
    const status = await globalKeyStatus(workspace);
    if (status.allowed)
      return { driver: buildDriver(provider, platform, ai), provider, model, keySource: 'global' };
    throw new AppError('AI_KEY_UNAVAILABLE', status.reason, 402, {
      cta: status.cta,
      details: { quota: status.quota },
    });
  }
  if (demoAllowed(await anyPlatformChatKey())) {
    // Demo still respects the plan's message quota so the limits UI behaves like production.
    const status = await globalKeyStatus(workspace);
    if (
      !status.allowed &&
      status.quota.messages.limit &&
      status.quota.messages.used >= status.quota.messages.limit
    ) {
      throw new AppError('AI_KEY_UNAVAILABLE', status.reason, 402, {
        cta: status.cta,
        details: { quota: status.quota },
      });
    }
    return { driver: buildDriver('mock', null, ai), provider, model, keySource: 'mock' };
  }
  throw new AppError(
    'AI_KEY_UNAVAILABLE',
    `No ${provider === 'anthropic' ? 'Anthropic' : 'OpenAI'} key is available. Add your own key in Settings → AI keys.`,
    402,
    { cta: ['add_key', 'upgrade'] },
  );
}

/**
 * Embedding backend for a bot, or null for keyword-only (FULLTEXT) retrieval.
 * @returns {Promise<null | {driver, provider: string, model: string, dims: number, keySource: string, label: string}>}
 */
export async function resolveEmbedding(workspace, bot) {
  const ai = await getSetting('ai');
  const mode = bot?.embed_mode ?? 'auto';
  if (mode === 'fulltext') return null;
  const order =
    mode === 'openai' ? ['openai'] : mode === 'voyage' ? ['voyage'] : ['openai', 'voyage'];
  const cfg = (p) => ({
    model: ai.providers[p].embeddingModel,
    dims: ai.providers[p].embeddingDims,
  });

  if (env.DEMO_MODE !== 'on') {
    for (const p of order) {
      const own = await workspaceKey(workspace.id, p);
      if (own)
        return {
          driver: buildDriver(p, own, ai),
          provider: p,
          ...cfg(p),
          keySource: 'own',
          label: `${p === 'openai' ? 'OpenAI' : 'Voyage AI'} embeddings (your key)`,
        };
    }
  }
  const globalOn =
    ai.globalKey?.enabled &&
    !(ai.globalKey.disabledUntil && new Date(ai.globalKey.disabledUntil) > new Date());
  let anyPlatform = false;
  for (const p of order) {
    const key = env.DEMO_MODE === 'on' ? '' : await platformKey(p);
    if (key) anyPlatform = true;
    if (key && globalOn)
      return {
        driver: buildDriver(p, key, ai),
        provider: p,
        ...cfg(p),
        keySource: 'global',
        label: `${p === 'openai' ? 'OpenAI' : 'Voyage AI'} embeddings (platform key)`,
      };
  }
  if (demoAllowed(anyPlatform)) {
    return {
      driver: buildDriver('mock', null, ai),
      provider: 'mock',
      model: MOCK_EMBED_MODEL,
      dims: MOCK_DIMS,
      keySource: 'mock',
      label: 'Demo embeddings (Demo Mode)',
    };
  }
  return null;
}

/** Human description of the active retrieval mode (shown in bot settings). */
export async function embeddingModeLabel(workspace, bot) {
  const e = await resolveEmbedding(workspace, bot);
  return e
    ? { mode: e.provider, label: e.label, model: e.model }
    : { mode: 'fulltext', label: 'Keyword search only (no embeddings key)', model: null };
}

/** Text to speech for voice-note replies: same key order as transcription (D-219). */
export async function resolveSpeech(workspace) {
  const stt = await resolveTranscription(workspace);
  if (!stt) return null;
  const ai = await getSetting('ai');
  const o = ai.providers.openai ?? {};
  return {
    ...stt,
    model: stt.keySource === 'mock' ? 'mock' : o.speechModel,
    voice: o.speechVoice || 'coral',
  };
}

/**
 * Which key transcribes widget voice notes: the workspace's own OpenAI key, the
 * platform OpenAI key (when the global key is on), Demo Mode, or null.
 */
export async function resolveTranscription(workspace) {
  const ai = await getSetting('ai');
  const model = ai.providers.openai?.transcribeModel;
  if (env.DEMO_MODE !== 'on') {
    const own = await workspaceKey(workspace.id, 'openai');
    if (own) return { driver: buildDriver('openai', own, ai), model, keySource: 'own' };
  }
  const key = env.DEMO_MODE === 'on' ? '' : await platformKey('openai');
  if (key) {
    const status = await globalKeyStatus(workspace);
    if (status.allowed)
      return { driver: buildDriver('openai', key, ai), model, keySource: 'global' };
  }
  if (demoAllowed(Boolean(key)))
    return { driver: buildDriver('mock', null, ai), model: 'mock', keySource: 'mock' };
  return null;
}
