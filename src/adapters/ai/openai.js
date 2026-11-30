/**
 * OpenAI driver: Chat Completions (streaming, with usage), Embeddings and
 * Moderations over HTTPS. The base URL is configurable, so OpenAI-compatible
 * gateways work too. Model IDs are never hardcoded here; they come from
 * Admin → AI settings.
 */
import { providerFetch, getProviderFetch, sseData } from '../http.js';

export function openaiDriver({
  apiKey,
  baseUrl = 'https://api.openai.com/v1',
  moderationModel = 'omni-moderation-latest',
}) {
  const headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' };
  const base = baseUrl.replace(/\/+$/, '');

  return {
    name: 'openai',
    isMock: false,

    async chat({ model, system, messages, maxTokens = 4000, onDelta, signal }) {
      const body = {
        model,
        messages: [{ role: 'system', content: system }, ...messages],
        max_completion_tokens: maxTokens,
        stream: true,
        stream_options: { include_usage: true },
      };
      const timeout = AbortSignal.timeout(120_000);
      const res = await getProviderFetch()(`${base}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!res.ok) {
        const text = await res.text();
        let msg = text.slice(0, 300);
        try {
          msg = JSON.parse(text).error?.message ?? msg;
        } catch {
          /* keep raw */
        }
        throw Object.assign(new Error(`OpenAI ${res.status}: ${msg}`), {
          status: res.status,
          permanent: res.status < 500 && res.status !== 429,
        });
      }
      let text = '';
      let usage = { input: 0, output: 0 };
      let stopReason = 'end';
      let servedModel = model;
      for await (const data of sseData(res)) {
        if (data === '[DONE]') break;
        const evt = JSON.parse(data);
        if (evt.model) servedModel = evt.model;
        const choice = evt.choices?.[0];
        const delta = choice?.delta?.content;
        if (delta) {
          text += delta;
          onDelta?.(delta);
        }
        if (choice?.finish_reason === 'length') stopReason = 'max_tokens';
        if (choice?.finish_reason === 'content_filter') stopReason = 'refusal';
        if (evt.usage)
          usage = { input: evt.usage.prompt_tokens ?? 0, output: evt.usage.completion_tokens ?? 0 };
      }
      return { text, usage, stopReason, servedModel };
    },

    /** Speech to text (POST /audio/transcriptions, multipart). Used for widget voice notes. */
    async transcribe(audio, { model, mime = 'audio/webm', filename = 'voice.webm', signal } = {}) {
      const form = new FormData();
      form.append('file', new Blob([audio], { type: mime }), filename);
      form.append('model', model);
      form.append('response_format', 'json');
      const timeout = AbortSignal.timeout(60_000);
      const res = await getProviderFetch()(`${base}/audio/transcriptions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}` },
        body: form,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      const text = await res.text();
      if (!res.ok) {
        let msg = text.slice(0, 300);
        try {
          msg = JSON.parse(text).error?.message ?? msg;
        } catch {
          /* keep raw */
        }
        throw Object.assign(new Error(`OpenAI ${res.status}: ${msg}`), { status: res.status });
      }
      return { text: (JSON.parse(text).text ?? '').trim() };
    },

    async embed(texts, { model, dims }) {
      const { json } = await providerFetch(`${base}/embeddings`, {
        method: 'POST',
        headers,
        timeoutMs: 60_000,
        body: JSON.stringify({
          model,
          input: texts,
          ...(dims ? { dimensions: dims } : {}),
          encoding_format: 'float',
        }),
      });
      const rows = [...json.data].sort((a, b) => a.index - b.index);
      return {
        vectors: rows.map((r) => Float32Array.from(r.embedding)),
        tokens: json.usage?.prompt_tokens ?? json.usage?.total_tokens ?? 0,
      };
    },

    async moderate(text) {
      const { json } = await providerFetch(`${base}/moderations`, {
        method: 'POST',
        headers,
        timeoutMs: 10_000,
        body: JSON.stringify({ model: moderationModel, input: text }),
      });
      const r = json.results?.[0] ?? {};
      return {
        flagged: Boolean(r.flagged),
        categories: Object.entries(r.categories ?? {})
          .filter(([, v]) => v)
          .map(([k]) => k),
      };
    },

    async validateKey() {
      const { json } = await providerFetch(`${base}/models`, { headers, timeoutMs: 15_000 });
      return { ok: true, detail: `Key accepted (${json?.data?.length ?? 0} models available)` };
    },
  };
}
