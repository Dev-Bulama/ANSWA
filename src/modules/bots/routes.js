/**
 * Bots & Training API, registered on the tenant router (/api/w/:ws/...).
 */
import express from 'express';
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { audit } from '../../lib/audit.js';
import { AppError, notFound } from '../../lib/errors.js';
import { assertSafeUrl } from '../../lib/ssrf.js';
import { assertWithinLimit, planLimits } from '../../lib/planLimits.js';
import { enqueue } from '../../jobs/queue.js';
import { storeUpload } from '../system/files.service.js';
import { FILE_TYPES, detectFileType, youtubeId } from '../kb/extract.js';
import * as kb from '../kb/service.js';
import * as bots from './service.js';
import { respond } from '../ai/chat.service.js';
import { registerOverviewContributor } from '../workspaces/overview.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const P = (extra = {}) => z.object({ ws: ULID, botId: ULID, ...extra });
const MAX_FILE = 20 * 1024 * 1024;

const personaSchema = z
  .object({
    greeting: z.string().trim().max(300),
    tone: z.enum(['friendly', 'professional', 'playful', 'formal']),
    instructions: z.string().max(4000),
    fallbackMessage: z.string().trim().max(500),
    handoffMessage: z.string().trim().max(500),
  })
  .partial();
const guardrailSchema = z
  .object({
    stayOnTopic: z.boolean(),
    piiRedaction: z.boolean(),
    profanityFilter: z.boolean(),
    handoffOnLowConfidence: z.boolean(),
    confidenceThreshold: z.number().min(0).max(1).nullable(),
    healthcare: z.boolean(),
  })
  .partial();
const provider = z.enum(['openai', 'anthropic']);

const sourceSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('url'),
    url: z.url({ protocol: /^https?$/ }),
    resync: z.enum(['none', 'daily', 'weekly']).default('none'),
  }),
  z.object({
    type: z.enum(['sitemap', 'crawl']),
    url: z.url({ protocol: /^https?$/ }),
    maxPages: z.number().int().min(1).max(1000).default(50),
    depth: z.number().int().min(0).max(5).default(3),
    resync: z.enum(['none', 'daily', 'weekly']).default('weekly'),
  }),
  z.object({
    type: z.literal('text'),
    title: z.string().trim().min(2).max(200),
    text: z.string().trim().min(10, 'Add a bit more text').max(100_000),
  }),
  z.object({ type: z.literal('youtube'), url: z.url() }),
  z.object({
    type: z.literal('catalog'),
    title: z.string().trim().min(2).max(200),
    rows: z
      .array(z.array(z.string().max(2000)).max(30))
      .min(2)
      .max(5000),
  }),
  z.object({ type: z.enum(['gdrive', 'notion']) }),
]);

async function loadBot(req) {
  req.bot = await bots.getBot(req.ctx.repo, req.valid.params.botId);
}

function sse(res) {
  res.status(200);
  res.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  return (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

// Home checklist + metrics: the bot item is done once any assistant has learned something.
registerOverviewContributor(async (ctx, result) => {
  const since = new Date(Date.now() - 30 * 86400_000);
  const [chunk, qa, replies, unanswered] = await Promise.all([
    ctx.repo.table('kb_chunks').first('id'),
    ctx.repo.table('kb_qa_pairs').where({ status: 'active' }).first('id'),
    ctx.repo
      .table('usage_events')
      .where({ kind: 'chat' })
      .where('created_at', '>=', since)
      .count({ n: '*' })
      .first(),
    ctx.repo
      .table('unanswered_questions')
      .where('last_asked_at', '>=', since)
      .sum({ n: 'times_asked' })
      .first(),
  ]);
  const item = result.checklist.find((c) => c.key === 'bot');
  if (item && (chunk || qa)) item.done = true;
  const asked = Number(replies.n);
  result.metrics.aiReplies = asked;
  if (asked >= 10)
    result.metrics.aiResolutionRate = Math.max(
      0,
      Math.min(100, Math.round(100 * (1 - Number(unanswered.n ?? 0) / asked))),
    );
});

export function registerBotRoutes(r) {
  // ---- bots ----
  r.get('/bots', requirePermission('bots.read'), async (req, res) => {
    const rows = await req.ctx.repo.table('bots').whereNull('deleted_at').orderBy('created_at');
    const stats = await bots.botStats(rows.map((b) => b.id));
    const { limits } = await planLimits(req.ctx.workspace);
    res.json({
      bots: rows.map((b) => bots.publicBot(b, stats.get(Number(b.id)))),
      limit: limits.bots ?? null,
    });
  });

  r.post(
    '/bots',
    requirePermission('bots.manage'),
    validate({
      body: z.object({
        name: z.string().trim().min(2, 'Give your assistant a name').max(120),
        provider: provider.optional(),
        model: z.string().max(120).optional(),
      }),
    }),
    async (req, res) => {
      const count = await req.ctx.repo
        .table('bots')
        .whereNull('deleted_at')
        .count({ n: '*' })
        .first();
      await assertWithinLimit(req.ctx.workspace, 'bots', Number(count.n));
      const bot = await bots.createBot(req.ctx, req.valid.body);
      await audit(req, 'bot.created', { targetType: 'bot', targetId: bot.public_id });
      res.status(201).json(await bots.botDetail(req.ctx, bot));
    },
  );

  r.get(
    '/bots/:botId',
    requirePermission('bots.read'),
    validate({ params: P() }),
    async (req, res) => {
      await loadBot(req);
      res.json(await bots.botDetail(req.ctx, req.bot));
    },
  );

  r.patch(
    '/bots/:botId',
    requirePermission('bots.manage'),
    validate({
      params: P(),
      body: z.object({
        name: z.string().trim().min(2).max(120).optional(),
        status: z.enum(['active', 'paused']).optional(),
        provider: provider.optional(),
        model: z.string().max(120).optional(),
        fallbackProvider: provider.nullable().optional(),
        fallbackModel: z.string().max(120).nullable().optional(),
        embedMode: z.enum(['auto', 'openai', 'voyage', 'fulltext']).optional(),
        language: z.string().max(16).optional(),
        persona: personaSchema.optional(),
        guardrails: guardrailSchema.optional(),
      }),
    }),
    async (req, res) => {
      await loadBot(req);
      const updated = await bots.updateBot(req.ctx, req.bot, req.valid.body);
      if (req.valid.body.embedMode && req.valid.body.embedMode !== req.bot.embed_mode) {
        await enqueue(
          'kb.embed',
          { botId: updated.id },
          { queue: 'ai', workspaceId: updated.workspace_id },
        );
      }
      await audit(req, 'bot.updated', {
        targetType: 'bot',
        targetId: updated.public_id,
        meta: { fields: Object.keys(req.valid.body) },
      });
      res.json(await bots.botDetail(req.ctx, updated));
    },
  );

  r.delete(
    '/bots/:botId',
    requirePermission('bots.manage'),
    validate({ params: P() }),
    async (req, res) => {
      await loadBot(req);
      await req.ctx.repo
        .table('bots')
        .where({ id: req.bot.id })
        .update({ deleted_at: new Date(), status: 'paused' });
      await audit(req, 'bot.deleted', { targetType: 'bot', targetId: req.bot.public_id });
      res.json({ ok: true });
    },
  );

  // ---- knowledge sources ----
  r.get(
    '/bots/:botId/sources',
    requirePermission('bots.read'),
    validate({ params: P() }),
    async (req, res) => {
      await loadBot(req);
      const rows = await req.ctx.repo
        .table('kb_sources')
        .where({ bot_id: req.bot.id })
        .whereNull('deleted_at')
        .orderBy('created_at', 'desc');
      res.json({ sources: rows.map(kb.publicSource) });
    },
  );

  r.post(
    '/bots/:botId/sources',
    requirePermission('bots.manage'),
    rateLimit({ name: 'kb-source', limit: 60, windowSec: 3600, key: (req) => req.params.ws }),
    validate({ params: P() }),
    async (req, res) => {
      await loadBot(req);
      const parsed = sourceSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        const fields = Object.fromEntries(
          parsed.error.issues.map((i) => [i.path.join('.') || 'type', i.message]),
        );
        throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
          details: { fields },
        });
      }
      const b = parsed.data;
      if (b.type === 'gdrive' || b.type === 'notion')
        throw new AppError(
          'COMING_SOON',
          `${b.type === 'gdrive' ? 'Google Drive' : 'Notion'} sync is coming soon.`,
          422,
        );
      let input;
      if (['url', 'sitemap', 'crawl'].includes(b.type)) {
        assertSafeUrl(b.url);
        const host = new URL(b.url).hostname;
        input = {
          type: b.type,
          title: b.type === 'url' ? b.url : host,
          uri: b.url,
          resync: b.resync,
          options: b.type === 'url' ? {} : { maxPages: b.maxPages, depth: b.depth },
        };
      } else if (b.type === 'youtube') {
        if (!youtubeId(b.url))
          throw new AppError('VALIDATION_FAILED', 'That isn’t a YouTube video link', 422, {
            details: { fields: { url: 'Paste a youtube.com or youtu.be video link' } },
          });
        input = { type: 'youtube', title: 'YouTube video', uri: b.url };
      } else if (b.type === 'text') {
        input = { type: 'text', title: b.title, options: { text: b.text } };
      } else {
        input = { type: 'catalog', title: b.title, options: { rows: b.rows } };
      }
      const source = await kb.createSource(req.ctx, req.bot, input);
      await audit(req, 'kb.source_added', {
        targetType: 'kb_source',
        targetId: source.public_id,
        meta: { type: source.type },
      });
      res.status(201).json({ source: kb.publicSource(source) });
    },
  );

  r.post(
    '/bots/:botId/sources/upload',
    requirePermission('bots.manage'),
    rateLimit({ name: 'kb-upload', limit: 60, windowSec: 3600, key: (req) => req.params.ws }),
    express.raw({ type: () => true, limit: MAX_FILE }),
    validate({
      params: P(),
      query: z.object({ kind: z.enum(['file', 'catalog']).default('file') }),
    }),
    async (req, res) => {
      await loadBot(req);
      const filename = decodeURIComponent(String(req.get('x-filename') ?? 'upload')).slice(0, 200);
      const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const type = await detectFileType(buffer, filename);
      const allowed =
        req.valid.query.kind === 'catalog' ? ['csv', 'xlsx'] : Object.keys(FILE_TYPES);
      if (!type || !allowed.includes(type)) {
        throw new AppError(
          'FILE_TYPE',
          `Upload ${allowed.map((t) => t.toUpperCase()).join(', ')} files only.`,
          415,
        );
      }
      const used = await req.ctx.repo
        .table('kb_sources')
        .whereIn('type', ['file', 'catalog'])
        .whereNotNull('file_id')
        .whereNull('deleted_at')
        .count({ n: '*' })
        .first();
      await assertWithinLimit(req.ctx.workspace, 'kb_files', Number(used.n));
      const file = await storeUpload({
        buffer,
        filename,
        allowed: [FILE_TYPES[type], 'application/zip', 'application/x-cfb'],
        maxBytes: MAX_FILE,
        workspaceId: req.ctx.workspace.id,
        userId: req.ctx.user.id,
        purpose: 'kb',
        forceMime: FILE_TYPES[type],
      });
      const fileRow = await db('files').where({ public_id: file.id }).first('id');
      const source = await kb.createSource(req.ctx, req.bot, {
        type: req.valid.query.kind,
        title: filename,
        fileId: fileRow.id,
        options: { filename, size: buffer.length, fileType: type },
      });
      await audit(req, 'kb.source_added', {
        targetType: 'kb_source',
        targetId: source.public_id,
        meta: { type: source.type, filename },
      });
      res.status(201).json({ source: kb.publicSource(source) });
    },
  );

  r.get(
    '/bots/:botId/sources/:sourceId',
    requirePermission('bots.read'),
    validate({ params: P({ sourceId: ULID }) }),
    async (req, res) => {
      await loadBot(req);
      const s = await kb.sourceByPublicId(req.ctx.repo, req.bot.id, req.valid.params.sourceId);
      const docs = await req.ctx.repo
        .table('kb_documents')
        .where({ source_id: s.id })
        .orderBy('id')
        .limit(500)
        .select('id', 'url', 'title', 'tokens', 'updated_at');
      const chunkCounts = await req.ctx.repo
        .table('kb_chunks')
        .where({ source_id: s.id })
        .select('document_id')
        .count({ n: '*' })
        .groupBy('document_id');
      const cc = new Map(chunkCounts.map((c) => [Number(c.document_id), Number(c.n)]));
      res.json({
        source: kb.publicSource(s),
        documents: docs.map((d) => ({
          url: d.url,
          title: d.title,
          tokens: d.tokens,
          chunks: cc.get(Number(d.id)) ?? 0,
          updatedAt: d.updated_at,
        })),
      });
    },
  );

  r.patch(
    '/bots/:botId/sources/:sourceId',
    requirePermission('bots.manage'),
    validate({
      params: P({ sourceId: ULID }),
      body: z.object({
        title: z.string().trim().min(2).max(255).optional(),
        resync: z.enum(['none', 'daily', 'weekly']).optional(),
      }),
    }),
    async (req, res) => {
      await loadBot(req);
      const s = await kb.sourceByPublicId(req.ctx.repo, req.bot.id, req.valid.params.sourceId);
      const patch = {};
      if (req.valid.body.title) patch.title = req.valid.body.title;
      if (req.valid.body.resync) {
        patch.resync = req.valid.body.resync;
        patch.next_sync_at = kb.nextSync(req.valid.body.resync);
      }
      if (Object.keys(patch).length)
        await req.ctx.repo.table('kb_sources').where({ id: s.id }).update(patch);
      res.json({
        source: kb.publicSource(await req.ctx.repo.table('kb_sources').where({ id: s.id }).first()),
      });
    },
  );

  r.post(
    '/bots/:botId/sources/:sourceId/resync',
    requirePermission('bots.manage'),
    validate({ params: P({ sourceId: ULID }) }),
    async (req, res) => {
      await loadBot(req);
      const s = await kb.sourceByPublicId(req.ctx.repo, req.bot.id, req.valid.params.sourceId);
      if (['queued', 'processing'].includes(s.status))
        throw new AppError('BUSY', 'This source is already being processed', 409);
      await req.ctx.repo
        .table('kb_sources')
        .where({ id: s.id })
        .update({ status: 'queued', error: null });
      await enqueue(
        'kb.ingest',
        { sourceId: s.id },
        { queue: 'crawl', workspaceId: s.workspace_id, maxAttempts: 3, timeoutS: 600 },
      );
      res.json({
        source: kb.publicSource(await req.ctx.repo.table('kb_sources').where({ id: s.id }).first()),
      });
    },
  );

  r.delete(
    '/bots/:botId/sources/:sourceId',
    requirePermission('bots.manage'),
    validate({ params: P({ sourceId: ULID }) }),
    async (req, res) => {
      await loadBot(req);
      const s = await kb.sourceByPublicId(req.ctx.repo, req.bot.id, req.valid.params.sourceId);
      await kb.deleteSource(s);
      await audit(req, 'kb.source_deleted', { targetType: 'kb_source', targetId: s.public_id });
      res.json({ ok: true });
    },
  );

  // ---- Q&A pairs ----
  r.get(
    '/bots/:botId/qa',
    requirePermission('bots.read'),
    validate({
      params: P(),
      query: z.object({
        status: z.enum(['active', 'suggested', 'dismissed']).default('active'),
        q: z.string().max(200).optional(),
      }),
    }),
    async (req, res) => {
      await loadBot(req);
      const q = req.ctx.repo
        .table('kb_qa_pairs')
        .where({ bot_id: req.bot.id, status: req.valid.query.status })
        .orderBy([
          { column: 'priority', order: 'desc' },
          { column: 'updated_at', order: 'desc' },
        ])
        .limit(500);
      if (req.valid.query.q)
        q.where((w) =>
          w
            .where('question', 'like', `%${req.valid.query.q}%`)
            .orWhere('answer', 'like', `%${req.valid.query.q}%`),
        );
      const counts = await req.ctx.repo
        .table('kb_qa_pairs')
        .where({ bot_id: req.bot.id })
        .select('status')
        .count({ n: '*' })
        .groupBy('status');
      res.json({
        pairs: (await q).map(kb.publicQa),
        counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])),
      });
    },
  );

  const qaBody = z.object({
    question: z.string().trim().min(3, 'Write the question').max(500),
    answer: z.string().trim().min(2, 'Write the answer').max(4000),
  });
  r.post(
    '/bots/:botId/qa',
    requirePermission('bots.manage'),
    validate({ params: P(), body: qaBody }),
    async (req, res) => {
      await loadBot(req);
      const qa = await kb.addQa(req.ctx.repo, req.bot, {
        ...req.valid.body,
        userId: req.ctx.user.id,
        priority: 2,
      });
      res.status(201).json({ pair: kb.publicQa(qa) });
    },
  );

  r.patch(
    '/bots/:botId/qa/:qaId',
    requirePermission('bots.manage'),
    validate({
      params: P({ qaId: ULID }),
      body: qaBody.partial().extend({ status: z.enum(['active', 'dismissed']).optional() }),
    }),
    async (req, res) => {
      await loadBot(req);
      const qa = await req.ctx.repo
        .table('kb_qa_pairs')
        .where({ public_id: req.valid.params.qaId, bot_id: req.bot.id })
        .first();
      if (!qa) throw notFound('Q&A pair');
      const patch = { ...req.valid.body };
      if (patch.question || patch.answer)
        Object.assign(patch, { embedding: null, embed_model: null });
      await req.ctx.repo.table('kb_qa_pairs').where({ id: qa.id }).update(patch);
      if (patch.status === 'active' || patch.embed_model === null)
        await enqueue(
          'kb.embed',
          { botId: req.bot.id },
          {
            queue: 'ai',
            workspaceId: req.bot.workspace_id,
            uniqueKey: `kb.embed:bot:${req.bot.id}:${Math.floor(Date.now() / 5000)}`,
          },
        );
      res.json({
        pair: kb.publicQa(await req.ctx.repo.table('kb_qa_pairs').where({ id: qa.id }).first()),
      });
    },
  );

  r.delete(
    '/bots/:botId/qa/:qaId',
    requirePermission('bots.manage'),
    validate({ params: P({ qaId: ULID }) }),
    async (req, res) => {
      await loadBot(req);
      const n = await req.ctx.repo
        .table('kb_qa_pairs')
        .where({ public_id: req.valid.params.qaId, bot_id: req.bot.id })
        .delete();
      if (!n) throw notFound('Q&A pair');
      res.json({ ok: true });
    },
  );

  r.post(
    '/bots/:botId/qa/suggest',
    requirePermission('bots.manage'),
    rateLimit({ name: 'faq-suggest', limit: 10, windowSec: 3600, key: (req) => req.params.ws }),
    validate({ params: P() }),
    async (req, res) => {
      await loadBot(req);
      const has = await req.ctx.repo.table('kb_chunks').where({ bot_id: req.bot.id }).first('id');
      if (!has)
        throw new AppError(
          'NO_KNOWLEDGE',
          'Add a website, file or text first. Suggestions are based on what your assistant has learned.',
          422,
        );
      await enqueue(
        'kb.suggest_faqs',
        { botId: req.bot.id, userId: req.ctx.user.id },
        {
          queue: 'ai',
          workspaceId: req.bot.workspace_id,
          uniqueKey: `faq:${req.bot.id}:${Math.floor(Date.now() / 60_000)}`,
        },
      );
      res.status(202).json({ ok: true });
    },
  );

  // ---- playground chat (SSE) ----
  r.post(
    '/bots/:botId/chat',
    requirePermission('inbox.reply'),
    rateLimit({ name: 'playground', limit: 60, windowSec: 60, key: (req) => req.params.ws }),
    validate({
      params: P(),
      body: z.object({
        message: z.string().trim().min(1).max(2000),
        history: z
          .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(4000) }))
          .max(20)
          .default([]),
      }),
    }),
    async (req, res) => {
      await loadBot(req);
      const controller = new AbortController();
      res.on('close', () => !res.writableEnded && controller.abort());
      const send = sse(res);
      try {
        await respond({
          workspace: req.ctx.workspace,
          bot: req.bot,
          message: req.valid.body.message,
          history: req.valid.body.history,
          channel: 'playground',
          signal: controller.signal,
          onEvent: (e) => send(e.type, e),
        });
      } catch (err) {
        send('error', {
          code: err.code ?? 'INTERNAL',
          message: err.code ? err.message : 'Something went wrong. Please try again.',
          cta: err.cta,
        });
      }
      res.end();
    },
  );

  r.post(
    '/bots/:botId/feedback',
    requirePermission('inbox.reply'),
    validate({
      params: P(),
      body: z.object({
        question: z.string().min(1).max(2000),
        answer: z.string().min(1).max(8000),
        rating: z.enum(['up', 'down']),
        correction: z.string().trim().max(4000).optional(),
      }),
    }),
    async (req, res) => {
      await loadBot(req);
      const { question, answer, rating, correction } = req.valid.body;
      await req.ctx.repo.insert('ai_feedback', {
        bot_id: req.bot.id,
        question,
        answer,
        rating,
        correction: correction || null,
        created_by: req.ctx.user.id,
      });
      let pair = null;
      if (correction) {
        // A correction becomes a high-priority Q&A pair, used ahead of other sources.
        pair = kb.publicQa(
          await kb.addQa(req.ctx.repo, req.bot, {
            question,
            answer: correction,
            origin: 'correction',
            priority: 3,
            userId: req.ctx.user.id,
          }),
        );
      }
      res.json({ ok: true, pair });
    },
  );

  // ---- unanswered questions ----
  r.get(
    '/bots/:botId/unanswered',
    requirePermission('bots.read'),
    validate({
      params: P(),
      query: z.object({ status: z.enum(['open', 'answered', 'ignored']).default('open') }),
    }),
    async (req, res) => {
      await loadBot(req);
      const rows = await req.ctx.repo
        .table('unanswered_questions')
        .where({ bot_id: req.bot.id, status: req.valid.query.status })
        .orderBy([
          { column: 'times_asked', order: 'desc' },
          { column: 'last_asked_at', order: 'desc' },
        ])
        .limit(300);
      const counts = await req.ctx.repo
        .table('unanswered_questions')
        .where({ bot_id: req.bot.id })
        .select('status')
        .count({ n: '*' })
        .groupBy('status');
      res.json({
        questions: rows.map((q) => ({
          id: q.public_id,
          question: q.question,
          answerGiven: q.answer_given,
          confidence: q.confidence,
          timesAsked: q.times_asked,
          channel: q.channel,
          status: q.status,
          lastAskedAt: q.last_asked_at,
        })),
        counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])),
      });
    },
  );

  r.post(
    '/bots/:botId/unanswered/:questionId/answer',
    requirePermission('bots.manage'),
    validate({
      params: P({ questionId: ULID }),
      body: z.object({
        question: z.string().trim().min(3).max(500).optional(),
        answer: z.string().trim().min(2, 'Write the answer').max(4000),
      }),
    }),
    async (req, res) => {
      await loadBot(req);
      const q = await req.ctx.repo
        .table('unanswered_questions')
        .where({ public_id: req.valid.params.questionId, bot_id: req.bot.id })
        .first();
      if (!q) throw notFound('Question');
      const pair = await kb.addQa(req.ctx.repo, req.bot, {
        question: req.valid.body.question ?? q.question,
        answer: req.valid.body.answer,
        origin: 'unanswered',
        priority: 2,
        userId: req.ctx.user.id,
      });
      await req.ctx.repo
        .table('unanswered_questions')
        .where({ id: q.id })
        .update({ status: 'answered' });
      res.json({ pair: kb.publicQa(pair) });
    },
  );

  r.patch(
    '/bots/:botId/unanswered/:questionId',
    requirePermission('bots.manage'),
    validate({
      params: P({ questionId: ULID }),
      body: z.object({ status: z.enum(['open', 'ignored']) }),
    }),
    async (req, res) => {
      await loadBot(req);
      const n = await req.ctx.repo
        .table('unanswered_questions')
        .where({ public_id: req.valid.params.questionId, bot_id: req.bot.id })
        .update({ status: req.valid.body.status });
      if (!n) throw notFound('Question');
      res.json({ ok: true });
    },
  );
}
