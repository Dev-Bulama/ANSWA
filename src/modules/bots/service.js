import { db } from '../../db/knex.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId, slugify } from '../../lib/ids.js';
import { randomToken } from '../../lib/crypto.js';
import { getSetting } from '../platform/settings.service.js';
import { planLimits } from '../../lib/planLimits.js';
import { embeddingModeLabel } from '../ai/resolve.js';
import { botConfig } from '../ai/guardrails.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));

/** Models this workspace's plan may use (Admin → AI → plan rules; empty list = all). */
export async function allowedModels(workspace) {
  const ai = await getSetting('ai');
  const { code } = await planLimits(workspace);
  const allow = ai.plans?.[code]?.models ?? [];
  return (ai.models ?? []).filter((m) => !allow.length || allow.includes(m.id));
}

export async function assertModelAllowed(workspace, provider, model) {
  if (!provider || !model) return;
  const models = await allowedModels(workspace);
  if (!models.some((m) => m.id === model && m.provider === provider)) {
    throw new AppError('MODEL_NOT_ALLOWED', `${model} isn’t available on your plan.`, 422, {
      details: { fields: { model: 'Not available on your plan' } },
      cta: ['upgrade'],
    });
  }
}

export function publicBot(b, stats = {}) {
  const { persona, guardrails } = botConfig(b);
  return {
    id: b.public_id,
    name: b.name,
    slug: b.slug,
    status: b.status,
    provider: b.provider,
    model: b.model,
    fallbackProvider: b.fallback_provider,
    fallbackModel: b.fallback_model,
    embedMode: b.embed_mode,
    language: b.language,
    persona,
    guardrails,
    createdAt: b.created_at,
    updatedAt: b.updated_at,
    ...stats,
  };
}

export async function botStats(botIds) {
  if (!botIds.length) return new Map();
  const [sources, chunks, qa, unanswered, processing] = await Promise.all([
    db('kb_sources')
      .whereIn('bot_id', botIds)
      .whereNull('deleted_at')
      .select('bot_id')
      .count({ n: '*' })
      .groupBy('bot_id'),
    db('kb_chunks').whereIn('bot_id', botIds).select('bot_id').count({ n: '*' }).groupBy('bot_id'),
    db('kb_qa_pairs')
      .whereIn('bot_id', botIds)
      .where({ status: 'active' })
      .select('bot_id')
      .count({ n: '*' })
      .groupBy('bot_id'),
    db('unanswered_questions')
      .whereIn('bot_id', botIds)
      .where({ status: 'open' })
      .select('bot_id')
      .count({ n: '*' })
      .groupBy('bot_id'),
    db('kb_sources')
      .whereIn('bot_id', botIds)
      .whereNull('deleted_at')
      .whereIn('status', ['queued', 'processing'])
      .select('bot_id')
      .count({ n: '*' })
      .groupBy('bot_id'),
  ]);
  const m = new Map(
    botIds.map((id) => [
      Number(id),
      { sources: 0, chunks: 0, qaPairs: 0, unanswered: 0, processing: 0 },
    ]),
  );
  for (const [list, key] of [
    [sources, 'sources'],
    [chunks, 'chunks'],
    [qa, 'qaPairs'],
    [unanswered, 'unanswered'],
    [processing, 'processing'],
  ]) {
    for (const r of list) m.get(Number(r.bot_id))[key] = Number(r.n);
  }
  return m;
}

export async function getBot(repo, publicId) {
  const bot = await repo
    .table('bots')
    .where({ public_id: publicId })
    .whereNull('deleted_at')
    .first();
  if (!bot) throw notFound('Assistant');
  return bot;
}

export async function createBot(ctx, { name, provider, model }) {
  const ai = await getSetting('ai');
  const p = provider ?? ai.defaults.provider;
  const m = model ?? ai.defaults.model;
  await assertModelAllowed(ctx.workspace, p, m);
  const publicId = newPublicId();
  const fallback =
    ai.defaults.fallbackProvider && ai.defaults.fallbackProvider !== p
      ? {
          fallback_provider: ai.defaults.fallbackProvider,
          fallback_model: ai.defaults.fallbackModel,
        }
      : {};
  await ctx.repo.insert('bots', {
    public_id: publicId,
    name,
    slug: `${slugify(ctx.workspace.name, 40)}-${randomToken(4)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, 'x')}`,
    provider: p,
    model: m,
    ...fallback,
    persona: JSON.stringify({}),
    guardrails: JSON.stringify(
      json(ctx.workspace.settings).healthcare?.doNotStoreMedicalDetails
        ? { healthcare: true, piiRedaction: true }
        : {},
    ),
    created_by: ctx.user.id,
  });
  return ctx.repo.findByPublicId('bots', publicId);
}

export async function updateBot(ctx, bot, patch) {
  const row = {};
  if (patch.name) row.name = patch.name;
  if (patch.status) row.status = patch.status;
  if (patch.provider || patch.model) {
    await assertModelAllowed(
      ctx.workspace,
      patch.provider ?? bot.provider,
      patch.model ?? bot.model,
    );
    row.provider = patch.provider ?? bot.provider;
    row.model = patch.model ?? bot.model;
  }
  if (patch.fallbackModel !== undefined) {
    if (patch.fallbackModel)
      await assertModelAllowed(ctx.workspace, patch.fallbackProvider, patch.fallbackModel);
    row.fallback_provider = patch.fallbackModel ? patch.fallbackProvider : null;
    row.fallback_model = patch.fallbackModel || null;
  }
  if (patch.embedMode) row.embed_mode = patch.embedMode;
  if (patch.language) row.language = patch.language;
  if (patch.persona) row.persona = JSON.stringify({ ...json(bot.persona), ...patch.persona });
  if (patch.guardrails)
    row.guardrails = JSON.stringify({ ...json(bot.guardrails), ...patch.guardrails });
  if (Object.keys(row).length) await ctx.repo.table('bots').where({ id: bot.id }).update(row);
  return ctx.repo.table('bots').where({ id: bot.id }).first();
}

export async function botDetail(ctx, bot) {
  const stats = (await botStats([bot.id])).get(Number(bot.id));
  const [embedding, models, limits] = await Promise.all([
    embeddingModeLabel(ctx.workspace, bot),
    allowedModels(ctx.workspace),
    planLimits(ctx.workspace),
  ]);
  return { bot: publicBot(bot, stats), embedding, models, limits: limits.limits };
}
