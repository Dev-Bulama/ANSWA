/** Build a provider driver from settings + a decrypted key. */
import { openaiDriver } from '../../adapters/ai/openai.js';
import { anthropicDriver } from '../../adapters/ai/anthropic.js';
import { voyageDriver } from '../../adapters/ai/voyage.js';
import { mockDriver } from '../../adapters/ai/mock.js';

export const PROVIDERS = ['openai', 'anthropic', 'voyage'];

export function buildDriver(provider, apiKey, ai) {
  const cfg = ai.providers?.[provider] ?? {};
  switch (provider) {
    case 'openai':
      return openaiDriver({ apiKey, baseUrl: cfg.baseUrl, moderationModel: cfg.moderationModel });
    case 'anthropic':
      return anthropicDriver({
        apiKey,
        baseUrl: cfg.baseUrl,
        effort: cfg.effort,
        serverFallbackModels: cfg.serverFallbackModels ?? [],
        serverFallbackBeta: cfg.serverFallbackBeta,
      });
    case 'voyage':
      return voyageDriver({ apiKey, baseUrl: cfg.baseUrl });
    case 'mock':
      return mockDriver();
    default:
      throw new Error(`Unknown AI provider ${provider}`);
  }
}
