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

    /**
     * `tools` (D-144): [{ name, description, parameters }] (JSON Schema). When the model asks for
     * tools the result carries `toolCalls: [{ id, name, input }]`; append `toolFollowUp(...)` to
     * the messages and call again.
     */
    async chat({ model, system, messages, maxTokens = 4000, onDelta, signal, tools }) {
      const body = {
        model,
        messages: [{ role: 'system', content: system }, ...messages],
        max_completion_tokens: maxTokens,
        stream: true,
        stream_options: { include_usage: true },
        ...(tools?.length
          ? {
              tools: tools.map((t) => ({
                type: 'function',
                function: { name: t.name, description: t.description, parameters: t.parameters },
              })),
            }
          : {}),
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
      const calls = [];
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
        for (const tc of choice?.delta?.tool_calls ?? []) {
          const c = (calls[tc.index ?? 0] ??= { id: '', name: '', args: '' });
          if (tc.id) c.id = tc.id;
          if (tc.function?.name) c.name += tc.function.name;
          if (tc.function?.arguments) c.args += tc.function.arguments;
        }
        if (choice?.finish_reason === 'length') stopReason = 'max_tokens';
        if (choice?.finish_reason === 'content_filter') stopReason = 'refusal';
        if (evt.usage)
          usage = { input: evt.usage.prompt_tokens ?? 0, output: evt.usage.completion_tokens ?? 0 };
      }
      const toolCalls = calls.filter(Boolean).map((c) => {
        let input;
        try {
          input = c.args ? JSON.parse(c.args) : {};
        } catch {
          input = null; // invalid JSON: the caller reports it back to the model
        }
        return { id: c.id, name: c.name, input };
      });
      return { text, usage, stopReason, servedModel, toolCalls };
    },

    /** Messages that carry tool results back: the assistant's tool calls, then one per result. */
    toolFollowUp(result, outputs) {
      return [
        {
          role: 'assistant',
          content: result.text || null,
          tool_calls: result.toolCalls.map((c) => ({
            id: c.id,
            type: 'function',
            function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) },
          })),
        },
        ...result.toolCalls.map((c, i) => ({
          role: 'tool',
          tool_call_id: c.id,
          content: outputs[i],
        })),
      ];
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

    /** Text to speech (voice-note replies): MP3, or Ogg Opus for WhatsApp voice notes. */
    async speak(input, { model, voice, format = 'mp3', signal } = {}) {
      const timeout = AbortSignal.timeout(60_000);
      const res = await getProviderFetch()(`${base}/audio/speech`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model, voice, input, response_format: format }),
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
        throw Object.assign(new Error(`OpenAI ${res.status}: ${msg}`), { status: res.status });
      }
      return {
        audio: Buffer.from(await res.arrayBuffer()),
        mime: format === 'opus' ? 'audio/ogg' : 'audio/mpeg',
      };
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
