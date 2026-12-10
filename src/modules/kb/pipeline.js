/**
 * Knowledge-base jobs:
 *   kb.ingest   extract → clean → chunk for one source (website crawls run in
 *               batches that re-enqueue themselves, so each job stays short)
 *   kb.embed    embed chunks and Q&A pairs that lack an embedding for the
 *               bot's current embedding model
 *   kb.resync   (scheduled) re-run sources whose daily/weekly resync is due
 */
import { db } from '../../db/knex.js';
import { registerJob } from '../../jobs/registry.js';
import { enqueue } from '../../jobs/queue.js';
import { newPublicId } from '../../lib/ids.js';
import { AppError } from '../../lib/errors.js';
import { isTransient } from '../../adapters/http.js';
import { logger } from '../../lib/logger.js';
import { readStored } from '../../adapters/storage/index.js';
import { resolveEmbedding } from '../ai/resolve.js';
import { recordUsage, embedCostMicros } from '../ai/metering.js';
import { markKeyInvalid } from '../ai/keys.service.js';
import { getSetting } from '../platform/settings.service.js';
import { planLimits } from '../../lib/planLimits.js';
import {
  htmlToDocument,
  extractFile,
  detectFileType,
  csvToRows,
  xlsxToRows,
  youtubeId,
  youtubeTranscript,
} from './extract.js';
import { getFetcher, fetchRobots, robotsAllows, sitemapUrls, normalizeUrl } from './crawler.js';
import {
  getSource,
  setSourceStatus,
  upsertDocument,
  removeStaleDocuments,
  refreshCounts,
  nextSync,
} from './service.js';
import { toBlob } from './vectors.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));
const PAGES_PER_JOB = 8;
const JOB_BUDGET_MS = 45_000;

async function finish(source, runId) {
  await removeStaleDocuments(source, runId);
  const counts = await refreshCounts(source);
  await setSourceStatus(source, {
    ...counts,
    status: 'processing',
    error: counts.chunk_count ? null : 'No readable text was found.',
    state: JSON.stringify({ runId, inProgress: false, progress: { step: 'embedding' } }),
    last_synced_at: new Date(),
    next_sync_at: nextSync(source.resync),
  });
  await enqueue(
    'kb.embed',
    { sourceId: source.id },
    { queue: 'ai', workspaceId: source.workspace_id, maxAttempts: 4 },
  );
}

async function websitePageBudget(source, wanted) {
  const ws = await db('workspaces').where({ id: source.workspace_id }).first();
  const { limits } = await planLimits(ws);
  const used = await db('kb_documents as d')
    .join('kb_sources as s', 's.id', 'd.source_id')
    .where('d.workspace_id', source.workspace_id)
    .whereIn('s.type', ['url', 'sitemap', 'crawl'])
    .whereNot('d.source_id', source.id)
    .whereNull('s.deleted_at')
    .count({ n: '*' })
    .first();
  const remaining = Math.max(0, (limits.kb_pages ?? 50) - Number(used.n));
  return Math.min(wanted, remaining);
}

async function fetchPage(url) {
  const res = await getFetcher()(url);
  if (res.status >= 400)
    throw new AppError('FETCH_FAILED', `The page returned HTTP ${res.status}`, 422);
  const type = String(res.headers['content-type'] ?? 'text/html');
  if (!/html|xml/.test(type)) return null;
  return htmlToDocument(res.text(), res.url ?? url);
}

async function ingestWebsite(source, state) {
  const options = json(source.options);
  const start = source.uri;
  const origin = new URL(start).origin;
  if (!state.discovered) {
    const robots = await fetchRobots(origin);
    let urls = [];
    if (source.type === 'sitemap' || source.type === 'crawl') {
      const sitemaps = robots.sitemaps.length
        ? robots.sitemaps
        : [`${origin}/sitemap.xml`, `${origin}/sitemap_index.xml`];
      urls = (
        await sitemapUrls(source.type === 'sitemap' && /\.xml/i.test(start) ? [start] : sitemaps)
      )
        .map((u) => normalizeUrl(u, origin))
        .filter(Boolean);
    }
    const limit = await websitePageBudget(source, options.maxPages ?? 50);
    if (limit <= 0)
      throw new AppError(
        'PLAN_LIMIT',
        'Your plan’s knowledge page limit is used up. Remove pages or upgrade to add more.',
        402,
      );
    const startNorm = normalizeUrl(start, origin) ?? start;
    state.queue = urls.length
      ? [...new Set([startNorm, ...urls])].map((u) => ({ u, d: 0 }))
      : [{ u: startNorm, d: 0 }];
    state.seen = [];
    state.done = 0;
    state.limit = limit;
    state.useLinks = source.type === 'crawl' || !urls.length;
    state.robots = robots;
    state.discovered = true;
  }
  const maxDepth = options.depth ?? 3;
  const started = Date.now();
  let processed = 0;
  while (
    state.queue.length &&
    state.done < state.limit &&
    processed < PAGES_PER_JOB &&
    Date.now() - started < JOB_BUDGET_MS
  ) {
    const { u, d } = state.queue.shift();
    if (state.seen.includes(u)) continue;
    state.seen.push(u);
    if (!robotsAllows(state.robots, u)) continue;
    processed++;
    let doc;
    try {
      doc = await fetchPage(u);
    } catch (err) {
      if (state.done === 0 && state.queue.length === 0) throw err; // the only page failed
      logger.debug({ url: u, err: err.message }, 'crawl page skipped');
      continue;
    }
    if (!doc) continue;
    if (doc.text.length > 30) {
      await upsertDocument(source, {
        url: u,
        title: doc.title || u,
        text:
          doc.description && !doc.text.includes(doc.description)
            ? `${doc.description}\n\n${doc.text}`
            : doc.text,
        runId: state.runId,
      });
      state.done++;
    }
    if (state.useLinks && d < maxDepth) {
      for (const link of doc.links) {
        const n = normalizeUrl(link, origin);
        if (n && !state.seen.includes(n) && !state.queue.some((q) => q.u === n))
          state.queue.push({ u: n, d: d + 1 });
      }
    }
  }
  state.progress = {
    step: 'reading',
    done: state.done,
    total: Math.min(state.limit, state.done + state.queue.length),
  };
  const more = state.queue.length > 0 && state.done < state.limit;
  if (!more && state.done === 0)
    throw new AppError(
      'NO_PAGES',
      'We couldn’t read any pages from this website. Check the address, or that it isn’t blocking robots.',
      422,
    );
  return more;
}

export function catalogText(rows) {
  if (!rows.length) return '';
  const [header, ...body] = rows;
  const h = header.map((x) => String(x).trim().toLowerCase());
  const col = (names) => h.findIndex((x) => names.some((n) => x.includes(n)));
  const name = col(['name', 'product', 'service', 'item', 'title']);
  const price = col(['price', 'cost', 'amount', 'rate']);
  const desc = col(['description', 'details', 'desc']);
  const cat = col(['category', 'type', 'section']);
  const stock = col(['stock', 'available', 'quantity', 'qty']);
  const lines = body
    .filter((r) => r[name >= 0 ? name : 0])
    .map((r) => {
      const parts = [`${r[name >= 0 ? name : 0]}`];
      if (cat >= 0 && r[cat]) parts.push(`(${r[cat]})`);
      if (price >= 0 && r[price]) parts.push(`costs ${r[price]}`);
      if (stock >= 0 && r[stock] !== undefined && r[stock] !== '')
        parts.push(`· in stock: ${r[stock]}`);
      let line = `- ${parts.join(' ')}.`;
      if (desc >= 0 && r[desc]) line += ` ${r[desc]}`;
      return line;
    });
  return `## Products and services\n\n${lines.join('\n')}`;
}

async function loadFile(source) {
  const file = await db('files').where({ id: source.file_id }).first();
  if (!file)
    throw new AppError('FILE_MISSING', 'The uploaded file is missing. Upload it again.', 422);
  const buf = await readStored(file.storage_key, file.driver);
  if (!buf)
    throw new AppError('FILE_MISSING', 'The uploaded file is missing. Upload it again.', 422);
  return { buf, file };
}

async function ingestOnce(source, runId) {
  const options = json(source.options);
  switch (source.type) {
    case 'text':
      await upsertDocument(source, {
        url: options.url ?? null,
        title: source.title,
        text: options.text ?? '',
        runId,
      });
      return;
    case 'file': {
      const { buf, file } = await loadFile(source);
      const type = await detectFileType(buf, file.filename);
      const docs = await extractFile(buf, type, file.filename);
      for (const d of docs) await upsertDocument(source, { title: d.title, text: d.text, runId });
      return;
    }
    case 'catalog': {
      // The workspace's own product catalogue, kept in sync (D-061).
      if (options.fromShop) {
        const { catalogKbText } = await import('../commerce/catalog.js');
        const shopText = await catalogKbText(source.workspace_id);
        await upsertDocument(source, {
          title: source.title,
          text: shopText || 'No products are listed yet.',
          runId,
        });
        return;
      }
      let rows = options.rows ?? [];
      if (source.file_id) {
        const { buf, file } = await loadFile(source);
        const type = await detectFileType(buf, file.filename);
        rows =
          type === 'xlsx'
            ? ((await xlsxToRows(buf))[0]?.rows ?? [])
            : csvToRows(buf.toString('utf8'));
      }
      const text = catalogText(rows);
      if (!text)
        throw new AppError(
          'EMPTY_DOCUMENT',
          'The catalogue has no rows. The first row should be column names like Name, Price, Description.',
          422,
        );
      await upsertDocument(source, { title: source.title, text, runId });
      return;
    }
    case 'url': {
      const doc = await fetchPage(source.uri);
      if (!doc || doc.text.length < 20)
        throw new AppError('EMPTY_DOCUMENT', 'That page has no readable text.', 422);
      await upsertDocument(source, {
        url: source.uri,
        title: doc.title || source.uri,
        text:
          doc.description && !doc.text.includes(doc.description)
            ? `${doc.description}\n\n${doc.text}`
            : doc.text,
        runId,
      });
      return;
    }
    case 'youtube': {
      const id = youtubeId(source.uri);
      const t = id ? await youtubeTranscript(id, getFetcher()) : null;
      if (!t?.text)
        throw new AppError(
          'NO_TRANSCRIPT',
          'This video has no public captions we can read. Add a transcript as a text snippet instead.',
          422,
        );
      await upsertDocument(source, { url: source.uri, title: t.title, text: t.text, runId });
      await db('kb_sources')
        .where({ id: source.id })
        .update({ title: t.title.slice(0, 255) });
      return;
    }
    default:
      throw new AppError(
        'COMING_SOON',
        `${source.type === 'gdrive' ? 'Google Drive' : 'Notion'} sync is coming soon.`,
        422,
      );
  }
}

registerJob('kb.ingest', async ({ sourceId }) => {
  let source = await getSource(sourceId);
  if (!source) return;
  const state = json(source.state);
  if (!state.inProgress) {
    Object.assign(state, {
      runId: newPublicId(),
      inProgress: true,
      discovered: false,
      progress: { step: 'reading' },
    });
  }
  source = await setSourceStatus(source, {
    status: 'processing',
    error: null,
    state: JSON.stringify(state),
  });
  try {
    if (['url', 'text', 'file', 'catalog', 'youtube', 'gdrive', 'notion'].includes(source.type)) {
      await ingestOnce(source, state.runId);
      await finish(source, state.runId);
      return;
    }
    const more = await ingestWebsite(source, state);
    if (more) {
      await setSourceStatus(source, { state: JSON.stringify(state) });
      await enqueue(
        'kb.ingest',
        { sourceId },
        {
          queue: 'crawl',
          workspaceId: source.workspace_id,
          delayMs: 500,
          maxAttempts: 3,
          timeoutS: 600,
        },
      );
      return;
    }
    await finish(source, state.runId);
  } catch (err) {
    if (!(err instanceof AppError) && isTransient(err)) throw err; // retried with backoff
    await setSourceStatus(source, {
      status: 'failed',
      error:
        err instanceof AppError
          ? err.message
          : `Processing failed: ${String(err.message).slice(0, 300)}`,
      state: JSON.stringify({ ...state, inProgress: false }),
    });
  }
});

registerJob('kb.embed', async ({ sourceId, botId }) => {
  const source = sourceId ? await getSource(sourceId) : null;
  const bot = await db('bots')
    .where({ id: botId ?? source?.bot_id })
    .whereNull('deleted_at')
    .first();
  if (!bot) return;
  const workspace = await db('workspaces').where({ id: bot.workspace_id }).first();
  const done = async (error = null) =>
    source &&
    setSourceStatus(source, {
      status: 'ready',
      error: error ?? (source.chunk_count ? null : source.error),
    });
  const emb = await resolveEmbedding(workspace, bot);
  if (!emb) return done();
  const ai = await getSetting('ai');
  const started = Date.now();
  try {
    for (const table of ['kb_chunks', 'kb_qa_pairs']) {
      for (;;) {
        if (Date.now() - started > JOB_BUDGET_MS) {
          await enqueue(
            'kb.embed',
            { sourceId, botId: bot.id },
            { queue: 'ai', workspaceId: bot.workspace_id, delayMs: 200 },
          );
          return;
        }
        const q = db(table)
          .where(`${table}.bot_id`, bot.id)
          .where((w) =>
            w.whereNull(`${table}.embed_model`).orWhereNot(`${table}.embed_model`, emb.model),
          )
          .limit(64);
        if (table === 'kb_chunks') {
          q.leftJoin('kb_documents as d', 'd.id', 'kb_chunks.document_id').select(
            'kb_chunks.id',
            'kb_chunks.content',
            'kb_chunks.heading',
            'd.title',
          );
          if (sourceId) q.where('kb_chunks.source_id', sourceId);
        } else q.where(`${table}.status`, 'active').select('id', 'question', 'answer');
        const rows = await q;
        if (!rows.length) break;
        const texts = rows.map((r) =>
          (table === 'kb_chunks'
            ? [r.title, r.heading, r.content].filter(Boolean).join('\n')
            : `Q: ${r.question}\nA: ${r.answer}`
          ).slice(0, 8000),
        );
        const t0 = Date.now();
        const { vectors, tokens } = await emb.driver.embed(texts, {
          model: emb.model,
          dims: emb.dims,
          inputType: 'document',
        });
        await recordUsage({
          workspaceId: bot.workspace_id,
          botId: bot.id,
          kind: 'embed',
          provider: emb.provider,
          model: emb.model,
          input: tokens,
          costMicros: embedCostMicros(ai, emb.model, tokens),
          keySource: emb.keySource,
          latencyMs: Date.now() - t0,
        });
        for (const [i, r] of rows.entries()) {
          await db(table)
            .where({ id: r.id })
            .update({
              embedding: toBlob(vectors[i]),
              dims: vectors[i].length,
              embed_model: emb.model,
            });
        }
      }
    }
    await done();
  } catch (err) {
    if (emb.keySource === 'own' && (err.status === 401 || err.status === 403))
      await markKeyInvalid(bot.workspace_id, emb.provider, err.message);
    if (isTransient(err)) throw err;
    logger.warn(
      { err: err.message, botId: bot.id },
      'embedding failed; keyword search still works',
    );
    await done(
      `Embeddings failed (${String(err.message).slice(0, 200)}). Keyword search still works.`,
    );
  }
});

registerJob('kb.resync', async () => {
  const due = await db('kb_sources')
    .whereNot('resync', 'none')
    .whereNull('deleted_at')
    .whereIn('status', ['ready', 'failed'])
    .where('next_sync_at', '<=', new Date())
    .limit(50);
  for (const s of due) {
    await db('kb_sources')
      .where({ id: s.id })
      .update({ next_sync_at: nextSync(s.resync), status: 'queued' });
    await enqueue(
      'kb.ingest',
      { sourceId: s.id },
      { queue: 'crawl', workspaceId: s.workspace_id, maxAttempts: 3, timeoutS: 600 },
    );
  }
});
