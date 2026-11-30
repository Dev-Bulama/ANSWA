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

export function mockDriver() {
  return {
    name: 'mock',
    isMock: true,

    async chat({ messages, context = [], onDelta, greeting }) {
      const question = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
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

    async embed(texts) {
      return {
        vectors: texts.map(mockEmbedding),
        tokens: texts.reduce((a, t) => a + Math.ceil(t.length / 4), 0),
      };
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
