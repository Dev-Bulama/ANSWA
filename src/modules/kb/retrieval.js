/**
 * Hybrid retrieval without a vector database (ARCHITECTURE.md §6.2):
 *   1. MySQL FULLTEXT over chunks and Q&A pairs (top candidates)
 *   2. cosine similarity in Node over candidate embeddings (or all of them for
 *      small bots, so meaning-only matches are found too)
 *   3. Reciprocal Rank Fusion; Q&A corrections get a priority boost
 *   4. confidence from query-term coverage + best cosine
 */
import { db } from '../../db/knex.js';
import { terms } from '../../lib/text.js';
import { enqueue } from '../../jobs/queue.js';
import { getSetting } from '../platform/settings.service.js';
import { resolveEmbedding } from '../ai/resolve.js';
import { recordUsage, embedCostMicros } from '../ai/metering.js';
import { cosine, fromBlob, rrf } from './vectors.js';

/** FULLTEXT natural-language query text (strip operators so user input can't break the query). */
export function fulltextQuery(q) {
  return String(q)
    .replace(/[+\-<>()~*"@]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}

function coverage(queryTerms, texts) {
  if (!queryTerms.size) return 0;
  const found = new Set();
  for (const t of texts) for (const w of terms(t)) if (queryTerms.has(w)) found.add(w);
  return found.size / queryTerms.size;
}

/**
 * @returns {Promise<{items: Array<{key: string, kind: 'chunk'|'qa', id: number, title: string, url: string|null, text: string, score: number, cos: number|null}>, confidence: number, mode: string, embedded: boolean}>}
 */
export async function retrieve(workspace, bot, query, { topK } = {}) {
  const ai = await getSetting('ai');
  const cfg = ai.retrieval ?? {};
  const k = topK ?? cfg.topK ?? 6;
  const ft = fulltextQuery(query);
  const candidates = cfg.candidates ?? 200;

  const [chunkHits, qaHits] = ft
    ? await Promise.all([
        db('kb_chunks')
          .where({ bot_id: bot.id })
          .whereRaw('MATCH(content, heading) AGAINST (? IN NATURAL LANGUAGE MODE)', [ft])
          .select(
            'id',
            db.raw('MATCH(content, heading) AGAINST (? IN NATURAL LANGUAGE MODE) AS score', [ft]),
          )
          .orderBy('score', 'desc')
          .limit(candidates),
        db('kb_qa_pairs')
          .where({ bot_id: bot.id, status: 'active' })
          .whereRaw('MATCH(question, answer) AGAINST (? IN NATURAL LANGUAGE MODE)', [ft])
          .select(
            'id',
            'priority',
            db.raw('MATCH(question, answer) AGAINST (? IN NATURAL LANGUAGE MODE) AS score', [ft]),
          )
          .orderBy('score', 'desc')
          .limit(50),
      ])
    : [[], []];

  const keywordRank = [
    ...chunkHits.map((r) => ({ key: `c${r.id}`, score: r.score })),
    ...qaHits.map((r) => ({ key: `q${r.id}`, score: r.score * 1.2 })),
  ]
    .sort((a, b) => b.score - a.score)
    .map((r) => r.key);

  // ---- vector side ----
  let vectorRank = [];
  const cosByKey = new Map();
  let mode = 'fulltext';
  let embedded = false;
  const emb = await resolveEmbedding(workspace, bot);
  if (emb) {
    mode = emb.provider;
    const t0 = Date.now();
    const { vectors, tokens } = await emb.driver.embed([query], {
      model: emb.model,
      dims: emb.dims,
      inputType: 'query',
    });
    await recordUsage({
      workspaceId: workspace.id,
      botId: bot.id,
      kind: 'embed',
      provider: emb.provider,
      model: emb.model,
      input: tokens,
      costMicros: embedCostMicros(ai, emb.model, tokens),
      keySource: emb.keySource,
      latencyMs: Date.now() - t0,
    });
    const qv = vectors[0];
    const total = await db('kb_chunks')
      .where({ bot_id: bot.id, embed_model: emb.model })
      .count({ n: '*' })
      .first();
    const fullScan = Number(total.n) <= (cfg.fullScanMaxChunks ?? 3000);
    const chunkQ = db('kb_chunks')
      .where({ bot_id: bot.id, embed_model: emb.model })
      .select('id', 'embedding');
    if (!fullScan) chunkQ.whereIn('id', chunkHits.map((r) => r.id).concat([0]));
    const [chunkVecs, qaVecs, missing] = await Promise.all([
      chunkQ,
      db('kb_qa_pairs')
        .where({ bot_id: bot.id, status: 'active', embed_model: emb.model })
        .select('id', 'embedding'),
      db('kb_chunks')
        .where({ bot_id: bot.id })
        .where((w) => w.whereNull('embed_model').orWhereNot('embed_model', emb.model))
        .count({ n: '*' })
        .first(),
    ]);
    embedded = chunkVecs.length + qaVecs.length > 0;
    const scored = [];
    for (const r of chunkVecs) {
      const c = cosine(qv, fromBlob(r.embedding));
      cosByKey.set(`c${r.id}`, c);
      scored.push({ key: `c${r.id}`, c });
    }
    for (const r of qaVecs) {
      const c = cosine(qv, fromBlob(r.embedding));
      cosByKey.set(`q${r.id}`, c);
      scored.push({ key: `q${r.id}`, c: c + 0.02 });
    }
    vectorRank = scored
      .filter((s) => s.c > 0.05)
      .sort((a, b) => b.c - a.c)
      .slice(0, candidates)
      .map((s) => s.key);
    // Model changed or new chunks: (re)embed in the background.
    if (Number(missing.n) > 0) {
      await enqueue(
        'kb.embed',
        { botId: bot.id },
        {
          queue: 'ai',
          workspaceId: workspace.id,
          uniqueKey: `kb.embed:bot:${bot.id}:${Math.floor(Date.now() / 600_000)}`,
        },
      );
    }
  }

  // ---- fuse ----
  const fused = rrf([keywordRank, vectorRank], { weights: [1, emb ? 1.2 : 0] });
  const qaPriority = new Map(qaHits.map((r) => [`q${r.id}`, r.priority]));
  const qaIdsAll = [...fused.keys()]
    .filter((key) => key.startsWith('q'))
    .map((key) => Number(key.slice(1)));
  if (qaIdsAll.length) {
    for (const r of await db('kb_qa_pairs').whereIn('id', qaIdsAll).select('id', 'priority'))
      qaPriority.set(`q${r.id}`, r.priority);
  }
  for (const [key, s] of fused) {
    const p = qaPriority.get(key);
    if (p) fused.set(key, s * (1 + 0.15 * p));
  }
  const top = [...fused.entries()].sort((a, b) => b[1] - a[1]).slice(0, k);

  const chunkIds = top.filter(([key]) => key.startsWith('c')).map(([key]) => Number(key.slice(1)));
  const qaIds = top.filter(([key]) => key.startsWith('q')).map(([key]) => Number(key.slice(1)));
  const [chunkRows, qaRows] = await Promise.all([
    chunkIds.length
      ? db('kb_chunks as c')
          .join('kb_documents as d', 'd.id', 'c.document_id')
          .join('kb_sources as s', 's.id', 'c.source_id')
          .whereIn('c.id', chunkIds)
          .select(
            'c.id',
            'c.content',
            'c.heading',
            'd.title',
            'd.url',
            's.title as source_title',
            's.type as source_type',
          )
      : [],
    qaIds.length
      ? db('kb_qa_pairs').whereIn('id', qaIds).select('id', 'question', 'answer', 'origin')
      : [],
  ]);
  const byKey = new Map([
    ...chunkRows.map((r) => [
      `c${r.id}`,
      {
        kind: 'chunk',
        id: r.id,
        title: r.title || r.source_title,
        url: r.url,
        text:
          r.heading && !r.content.startsWith(r.heading) ? `${r.heading}\n${r.content}` : r.content,
        sourceType: r.source_type,
      },
    ]),
    ...qaRows.map((r) => [
      `q${r.id}`,
      {
        kind: 'qa',
        id: r.id,
        title: `Q&A: ${r.question.slice(0, 80)}`,
        url: null,
        text: `Q: ${r.question}\nA: ${r.answer}`,
        sourceType: r.origin === 'correction' ? 'correction' : 'qa',
      },
    ]),
  ]);
  const items = top
    .map(([key, score]) => ({ key, ...byKey.get(key), score, cos: cosByKey.get(key) ?? null }))
    .filter((x) => x.text);

  // ---- confidence ----
  const qTerms = new Set(terms(query));
  const cov = coverage(
    qTerms,
    items.slice(0, 3).map((i) => i.text),
  );
  const bestCos = Math.max(0, ...items.slice(0, 3).map((i) => i.cos ?? 0));
  const cosNorm = emb ? Math.min(1, Math.max(0, (bestCos - 0.15) / 0.45)) : 0;
  const confidence = items.length
    ? Math.round((emb && embedded ? 0.6 * cov + 0.4 * cosNorm : cov) * 100) / 100
    : 0;
  return { items, confidence, mode, embedded };
}
