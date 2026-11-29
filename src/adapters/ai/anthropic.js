/**
 * Anthropic (Claude) driver using the official @anthropic-ai/sdk.
 * - Streaming Messages API; only text deltas are forwarded (thinking blocks,
 *   when present, are omitted by default on current models).
 * - `effort` and `max_tokens` come from Admin → AI settings.
 * - Server-side refusal fallback (beta) is enabled for models that support it,
 *   so a declined request is re-run on a fallback model inside the same call.
 * - No `temperature` (rejected on current models) and no assistant prefill.
 * Anthropic has no embeddings API: embeddings use OpenAI, Voyage or keyword search.
 */
import Anthropic from '@anthropic-ai/sdk';
import { getProviderFetch } from '../http.js';

export function anthropicDriver({
  apiKey,
  baseUrl = 'https://api.anthropic.com',
  effort = 'medium',
  serverFallbackModels = [],
  serverFallbackBeta = 'server-side-fallback-2026-07-01',
}) {
  const client = new Anthropic({
    apiKey,
    baseURL: baseUrl,
    maxRetries: 1,
    timeout: 120_000,
    fetch: (...args) => getProviderFetch()(...args),
  });

  return {
    name: 'anthropic',
    isMock: false,

    async chat({ model, system, messages, maxTokens = 8000, onDelta, signal }) {
      const useFallback = serverFallbackModels.includes(model);
      const params = {
        model,
        max_tokens: maxTokens,
        system,
        messages,
        ...(effort ? { output_config: { effort } } : {}),
      };
      const stream = useFallback
        ? client.beta.messages.stream(
            { ...params, betas: [serverFallbackBeta], fallbacks: 'default' },
            { signal },
          )
        : client.messages.stream(params, { signal });

      let text = '';
      for await (const event of stream) {
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          text += event.delta.text;
          onDelta?.(event.delta.text);
        }
      }
      const final = await stream.finalMessage();
      const stopReason =
        final.stop_reason === 'refusal'
          ? 'refusal'
          : final.stop_reason === 'max_tokens'
            ? 'max_tokens'
            : 'end';
      return {
        text,
        usage: { input: final.usage?.input_tokens ?? 0, output: final.usage?.output_tokens ?? 0 },
        stopReason,
        servedModel: final.model ?? model,
      };
    },

    async validateKey() {
      const page = await client.models.list({ limit: 5 });
      return { ok: true, detail: `Key accepted (${page.data?.length ?? 0}+ models available)` };
    },
  };
}

/** Map SDK errors to the transient/permanent shape the failover logic understands. */
export function normalizeAnthropicError(err) {
  if (err instanceof Anthropic.APIError) {
    err.permanent = err.status != null && err.status < 500 && err.status !== 429;
  }
  return err;
}
