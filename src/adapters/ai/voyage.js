/**
 * Voyage AI embeddings (recommended by Anthropic for Claude-only workspaces).
 * POST {baseUrl}/embeddings { input, model, input_type: query|document, output_dimension? }
 */
import { providerFetch } from '../http.js';

export function voyageDriver({ apiKey, baseUrl = 'https://api.voyageai.com/v1' }) {
  const headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' };
  const base = baseUrl.replace(/\/+$/, '');
  return {
    name: 'voyage',
    isMock: false,
    async chat() {
      throw Object.assign(new Error('Voyage AI only provides embeddings'), { permanent: true });
    },
    async embed(texts, { model, dims, inputType = 'document' }) {
      const { json } = await providerFetch(`${base}/embeddings`, {
        method: 'POST',
        headers,
        timeoutMs: 60_000,
        body: JSON.stringify({
          input: texts,
          model,
          input_type: inputType,
          ...(dims ? { output_dimension: dims } : {}),
        }),
      });
      const rows = [...json.data].sort((a, b) => a.index - b.index);
      return {
        vectors: rows.map((r) => Float32Array.from(r.embedding)),
        tokens: json.usage?.total_tokens ?? 0,
      };
    },
    async validateKey() {
      await providerFetch(`${base}/embeddings`, {
        method: 'POST',
        headers,
        timeoutMs: 15_000,
        body: JSON.stringify({ input: ['ping'], model: 'voyage-3.5-lite' }),
      });
      return { ok: true, detail: 'Key accepted' };
    },
  };
}
