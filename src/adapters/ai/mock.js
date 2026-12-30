/**
 * Mock AI provider for Demo Mode. No network calls.
 * - embed(): feature-hashed bag of stemmed words + bigrams, L2-normalised.
 *   Deterministic, so lexically related texts get high cosine similarity and
 *   hybrid retrieval genuinely works in demos and tests.
 * - chat(): extractive, grounded answers built from the retrieved context with
 *   [n] citations; says it doesn't know when nothing relevant was retrieved.
 * - moderate(): small local word list.
 */
import crypto from 'node:crypto';
import { terms, sentences, words } from '../../lib/text.js';

export const MOCK_DIMS = 256;
export const MOCK_EMBED_MODEL = 'mock-embed-256';
export const NO_ANSWER = '[[NO_ANSWER]]';

function hashIndex(token) {
  const h = crypto.createHash('md5').update(token).digest();
  return { idx: h.readUInt16LE(0) % MOCK_DIMS, sign: h[2] & 1 ? 1 : -1 };
}

export function mockEmbedding(text) {
  const v = new Float32Array(MOCK_DIMS);
  const t = terms(text);
  for (let i = 0; i < t.length; i++) {
    const a = hashIndex(t[i]);
    v[a.idx] += a.sign;
    if (i + 1 < t.length) {
      const b = hashIndex(`${t[i]}_${t[i + 1]}`);
      v[b.idx] += 0.5 * b.sign;
    }
  }
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= norm;
  return v;
}

const ABUSE = [
  'fuck',
  'shit',
  'bitch',
  'bastard',
  'idiot',
  'stupid',
  'mumu',
  'ode',
  'ewu',
  'olodo',
  'werey',
  'kill you',
];
export function localAbuseCheck(text) {
  const lower = String(text).toLowerCase();
  const hits = ABUSE.filter((w) => new RegExp(`\\b${w}\\b`).test(lower));
  return { flagged: hits.length > 0, categories: hits.length ? ['harassment'] : [] };
}

const GREETING =
  /^\s*(hi|hello|hey|good (morning|afternoon|evening)|howdy|hiya|bawo|sannu|ndewo|how far)\b[\s!.?]*$/i;

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Build a grounded answer from the context chunks most related to the question. */
export function extractiveAnswer(
  question,
  context,
  { greeting = 'Hello! How can I help you today?' } = {},
) {
  if (GREETING.test(question)) return greeting;
  const q = new Set(terms(question));
  if (!q.size || !context?.length) return NO_ANSWER;
  const scored = [];
  for (const c of context) {
    const units = String(c.text)
      .split('\n')
      .map((l) => l.replace(/^\s*[-*•]\s+/, '').trim())
      .filter((l) => l && !/^#{1,6}\s/.test(l))
      .flatMap((l) => sentences(l));
    for (const raw of units) {
      // Q&A pairs: answer with the A part, never echo the question back.
      if (/^Q:/.test(raw) || /\?$/.test(raw)) continue;
      const s = raw.replace(/^A:\s*/, '');
      const st = terms(s);
      // Skip titles and fragments ("Comfort Club"): answers need a real sentence.
      if (st.length < 3) continue;
      const overlap = st.filter((t) => q.has(t)).length;
      if (overlap)
        scored.push({ s, n: c.n, score: overlap / Math.sqrt(st.length) + (c.n === 1 ? 0.05 : 0) });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  // Require a meaningful share of the question's terms to be covered.
  const covered = new Set(scored.slice(0, 3).flatMap((x) => terms(x.s).filter((t) => q.has(t))));
  if (!best || covered.size / q.size < 0.34) return NO_ANSWER;
  const picked = [];
  for (const x of scored) {
    if (picked.length >= 2 || (picked.length && x.score < best.score * 0.75)) break;
    if (picked.some((p) => p.s === x.s)) continue;
    picked.push(x);
  }
  return picked.map((p) => `${p.s.replace(/\s*$/, '')} [${p.n}]`).join(' ');
}

/**
 * Demo tool use (D-144): pick a tool whose name/description shares words with the question and
 * fill each parameter with the first code-like token (order numbers, emails, phones).
 */
export function mockToolCall(question, tools = []) {
  const q = new Set(terms(question));
  const value =
    String(question).match(/[\w.+-]+@[\w-]+\.[\w.]+/)?.[0] ??
    (String(question).match(/\+?\b[A-Za-z]{0,6}-?\d[\w-]*/g) ?? []).find((t) => t.length >= 3) ??
    null;
  let best = null;
  for (const t of tools) {
    const overlap = terms(`${t.name.replace(/_/g, ' ')} ${t.description}`).filter((w) =>
      q.has(w),
    ).length;
    if (overlap >= 2 && (!best || overlap > best.overlap)) best = { t, overlap };
  }
  if (!best) return null;
  const props = best.t.parameters?.properties ?? {};
  const required = best.t.parameters?.required ?? [];
  const input = {};
  for (const k of Object.keys(props)) if (value) input[k] = value;
  if (required.some((k) => !input[k])) return null;
  return { id: `mock_${crypto.randomBytes(4).toString('hex')}`, name: best.t.name, input };
}

/** A readable sentence from a tool result (JSON or text). */
function describeResult(raw) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return String(raw).slice(0, 300);
  }
  if (data?.error) return `I couldn’t check that just now (${String(data.error).slice(0, 120)}).`;
  const flat = data?.result ?? data;
  if (flat && typeof flat === 'object' && !Array.isArray(flat)) {
    const parts = Object.entries(flat)
      .filter(([, v]) => v != null && typeof v !== 'object')
      .slice(0, 5)
      .map(([k, v]) => `${k.replace(/[_-]/g, ' ')}: ${v}`);
    if (parts.length) return `Here’s what I found. ${parts.join('; ')}.`;
  }
  return `Here’s what I found: ${JSON.stringify(flat).slice(0, 300)}`;
}

export function mockDriver() {
  return {
    name: 'mock',
    isMock: true,

    async chat({ messages, context = [], onDelta, greeting, tools }) {
      const last = messages[messages.length - 1];
      if (last?.role === 'tool') {
        const text = describeResult(last.content);
        onDelta?.(text);
        return {
          text,
          usage: { input: 200, output: words(text).length },
          stopReason: 'end',
          servedModel: 'mock',
          toolCalls: [],
        };
      }
      const question = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
      const call = tools?.length ? mockToolCall(question, tools) : null;
      if (call)
        return {
          text: '',
          usage: { input: 300, output: 20 },
          stopReason: 'tool_use',
          servedModel: 'mock',
          toolCalls: [call],
        };
      const text = extractiveAnswer(question, context, { greeting });
      if (onDelta) {
        // Stream word by word like a real model.
        const parts = text.match(/\S+\s*/g) ?? [text];
        for (const p of parts) {
          onDelta(p);
          await delay(12);
        }
      }
      const input =
        words(JSON.stringify(messages)).length +
        context.reduce((a, c) => a + words(c.text).length, 0);
      return {
        text,
        usage: {
          input: Math.round(input * 1.3) + 400,
          output: Math.round(words(text).length * 1.3) + 1,
        },
        stopReason: 'end',
        servedModel: 'mock',
      };
    },

    toolFollowUp(result, outputs) {
      return [
        { role: 'assistant', content: '', toolCalls: result.toolCalls },
        ...result.toolCalls.map((c, i) => ({ role: 'tool', name: c.name, content: outputs[i] })),
      ];
    },

    async embed(texts) {
      return {
        vectors: texts.map(mockEmbedding),
        tokens: texts.reduce((a, t) => a + Math.ceil(t.length / 4), 0),
      };
    },

    /** Demo Mode can't speak: a short soft tone (WAV) roughly as long as the text would take to say. */
    async speak(input) {
      const rate = 8000;
      const seconds = Math.min(20, Math.max(1, Math.round(String(input).length / 15)));
      const n = rate * seconds;
      const buf = Buffer.alloc(44 + n * 2);
      buf.write('RIFF', 0);
      buf.writeUInt32LE(36 + n * 2, 4);
      buf.write('WAVEfmt ', 8);
      buf.writeUInt32LE(16, 16);
      buf.writeUInt16LE(1, 20);
      buf.writeUInt16LE(1, 22);
      buf.writeUInt32LE(rate, 24);
      buf.writeUInt32LE(rate * 2, 28);
      buf.writeUInt16LE(2, 32);
      buf.writeUInt16LE(16, 34);
      buf.write('data', 36);
      buf.writeUInt32LE(n * 2, 40);
      for (let i = 0; i < n; i++)
        buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 1500), 44 + i * 2);
      return { audio: buf, mime: 'audio/wav' };
    },

    /** Demo Mode can't hear audio: return a fixed phrase so the flow can be tried end to end. */
    async transcribe() {
      return { text: 'What are your opening hours?' };
    },

    async moderate(text) {
      return localAbuseCheck(text);
    },

    async validateKey() {
      return { ok: true, detail: 'Demo Mode: no real key needed' };
    },
  };
}
