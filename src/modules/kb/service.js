/** Knowledge-base data access: sources, documents, chunks, Q&A pairs. */
import { db } from '../../db/knex.js';
import { sha256 } from '../../lib/crypto.js';
import { newPublicId } from '../../lib/ids.js';
import { estimateTokens, cleanText } from '../../lib/text.js';
import { notFound } from '../../lib/errors.js';
import { enqueue } from '../../jobs/queue.js';
import { emitToWorkspace } from '../../realtime/io.js';
import { chunkText } from './chunk.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

export const SOURCE_LABELS = {
  url: 'Web page',
  sitemap: 'Website (sitemap)',
  crawl: 'Website (crawl)',
  file: 'File',
  text: 'Text snippet',
  catalog: 'Product & service catalogue',
  youtube: 'YouTube video',
  gdrive: 'Google Drive',
  notion: 'Notion',
};

export function publicSource(s) {
  const options = json(s.options) ?? {};
  return {
    id: s.public_id,
    type: s.type,
    typeLabel: SOURCE_LABELS[s.type],
    title: s.title,
    uri: s.uri,
    status: s.status,
    error: s.error,
    documents: s.document_count,
    chunks: s.chunk_count,
    resync: s.resync,
    lastSyncedAt: s.last_synced_at,
    progress: s.status === 'processing' ? (json(s.state)?.progress ?? null) : null,
    options: {
      maxPages: options.maxPages,
      depth: options.depth,
      filename: options.filename,
      size: options.size,
    },
    createdAt: s.created_at,
  };
}

export async function getSource(sourceId) {
  return db('kb_sources').where({ id: sourceId }).whereNull('deleted_at').first();
}

export async function setSourceStatus(source, patch) {
  await db('kb_sources').where({ id: source.id }).update(patch);
  const fresh = await db('kb_sources').where({ id: source.id }).first();
  emitToWorkspace(source.workspace_id, 'kb:source', { botId: null, source: publicSource(fresh) });
  return fresh;
}

/**
 * Insert or update one document for a source and (re)chunk it when its text changed.
 * Returns the number of chunks written (0 when unchanged).
 */
export async function upsertDocument(source, { url = null, title, text, runId }) {
  const clean = cleanText(text);
  const hash = sha256(clean);
  const existing = url
    ? await db('kb_documents').where({ source_id: source.id, url }).first('id', 'content_hash')
    : await db('kb_documents')
        .where({ source_id: source.id, title: title ?? null })
        .first('id', 'content_hash');
  if (existing && existing.content_hash === hash) {
    await db('kb_documents').where({ id: existing.id }).update({ run_id: runId });
    return 0;
  }
  const chunks = chunkText(clean);
  return db.transaction(async (trx) => {
    let docId = existing?.id;
    if (docId) {
      await trx('kb_chunks').where({ document_id: docId }).delete();
      await trx('kb_documents')
        .where({ id: docId })
        .update({
          title: title ?? null,
          text: clean,
          content_hash: hash,
          tokens: estimateTokens(clean),
          run_id: runId,
        });
    } else {
      [docId] = await trx('kb_documents').insert({
        workspace_id: source.workspace_id,
        bot_id: source.bot_id,
        source_id: source.id,
        url,
        title: title ?? null,
        content_hash: hash,
        text: clean,
        tokens: estimateTokens(clean),
        run_id: runId,
      });
    }
    if (chunks.length) {
      await trx('kb_chunks').insert(
        chunks.map((c, i) => ({
          workspace_id: source.workspace_id,
          bot_id: source.bot_id,
          source_id: source.id,
          document_id: docId,
          ordinal: i,
          heading: c.heading?.slice(0, 500) ?? null,
          content: c.content,
          tokens: c.tokens,
        })),
      );
    }
    return chunks.length;
  });
}

/** Remove documents that were not seen in the latest sync run. */
export async function removeStaleDocuments(source, runId) {
  const stale = await db('kb_documents')
    .where({ source_id: source.id })
    .where((q) => q.whereNull('run_id').orWhereNot('run_id', runId))
    .pluck('id');
  if (!stale.length) return 0;
  await db('kb_chunks').whereIn('document_id', stale).delete();
  await db('kb_documents').whereIn('id', stale).delete();
  return stale.length;
}

export async function refreshCounts(source) {
  const [docs, chunks] = await Promise.all([
    db('kb_documents').where({ source_id: source.id }).count({ n: '*' }).first(),
    db('kb_chunks').where({ source_id: source.id }).count({ n: '*' }).first(),
  ]);
  return { document_count: Number(docs.n), chunk_count: Number(chunks.n) };
}

export async function createSource(
  ctx,
  bot,
  { type, title, uri = null, fileId = null, options = {}, resync = 'none' },
) {
  const publicId = newPublicId();
  await ctx.repo.insert('kb_sources', {
    public_id: publicId,
    bot_id: bot.id,
    type,
    title: title.slice(0, 255),
    uri,
    file_id: fileId,
    options: JSON.stringify(options),
    status: 'queued',
    resync,
    next_sync_at: nextSync(resync),
    created_by: ctx.user?.id ?? null,
  });
  const source = await ctx.repo.findByPublicId('kb_sources', publicId);
  await enqueue(
    'kb.ingest',
    { sourceId: source.id },
    { queue: 'crawl', workspaceId: source.workspace_id, maxAttempts: 3, timeoutS: 600 },
  );
  return source;
}

export function nextSync(resync, from = new Date()) {
  if (resync === 'daily') return new Date(from.getTime() + 86400_000);
  if (resync === 'weekly') return new Date(from.getTime() + 7 * 86400_000);
  return null;
}

export async function sourceByPublicId(repo, botId, publicId) {
  const s = await repo
    .table('kb_sources')
    .where({ public_id: publicId, bot_id: botId })
    .whereNull('deleted_at')
    .first();
  if (!s) throw notFound('Source');
  return s;
}

export async function deleteSource(source) {
  await db.transaction(async (trx) => {
    await trx('kb_chunks').where({ source_id: source.id }).delete();
    await trx('kb_documents').where({ source_id: source.id }).delete();
    await trx('kb_sources')
      .where({ id: source.id })
      .update({ deleted_at: new Date(), status: 'ready' });
  });
}

// ---- Q&A pairs ------------------------------------------------------------------

export function publicQa(q) {
  return {
    id: q.public_id,
    question: q.question,
    answer: q.answer,
    origin: q.origin,
    status: q.status,
    priority: q.priority,
    createdAt: q.created_at,
    updatedAt: q.updated_at,
  };
}

export async function addQa(
  repo,
  bot,
  { question, answer, origin = 'manual', status = 'active', priority = 1, userId = null },
) {
  const publicId = newPublicId();
  await repo.insert('kb_qa_pairs', {
    public_id: publicId,
    bot_id: bot.id,
    question,
    answer,
    origin,
    status,
    priority,
    created_by: userId,
  });
  if (status === 'active')
    await enqueue(
      'kb.embed',
      { botId: bot.id },
      {
        workspaceId: repo.workspaceId,
        uniqueKey: `kb.embed:bot:${bot.id}:${Math.floor(Date.now() / 5000)}`,
      },
    );
  return repo.findByPublicId('kb_qa_pairs', publicId);
}
