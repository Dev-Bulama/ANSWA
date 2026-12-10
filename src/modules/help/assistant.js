/**
 * Built-in support assistant (D-118). When the admin hasn't picked a Site chat bot, tickets and
 * Help → "Ask a question" are answered by a bot the platform makes for itself: it lives in a hidden
 * system workspace and is trained on the help guides (one knowledge source per guide, linking to
 * /guide/:slug). It re-trains itself whenever the guides or the brand name change.
 */
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { scoped } from '../../lib/tenantRepo.js';
import { newPublicId } from '../../lib/ids.js';
import { sha256 } from '../../lib/crypto.js';
import { logger } from '../../lib/logger.js';
import { brandName, getSetting } from '../platform/settings.service.js';
import * as kb from '../kb/service.js';
import { DEFAULT_WIDGET } from '../widget/config.js';
import { ARTICLES, CATEGORIES, brandArticle } from './articles.js';

const SLUG = 'system-help-centre';
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));
const plain = (s) => String(s).replace(/\*\*(.+?)\*\*/g, '$1');

export const isHelpWorkspace = (ws) => parse(ws?.settings).system === 'help';

/** One knowledge text per guide (title, summary, steps, tips). */
export function guideDocs(brand) {
  const cats = Object.fromEntries(CATEGORIES);
  const base = env.APP_URL.replace(/\/$/, '');
  return ARTICLES.map((raw) => {
    const a = brandArticle(raw, brand);
    const text = [
      `${a.title} (${cats[a.category] ?? a.category})`,
      plain(a.summary),
      'Steps:',
      ...a.steps.map((s, i) => `${i + 1}. ${plain(s)}`),
      ...(a.tips.length ? ['Tips:', ...a.tips.map((t) => `- ${plain(t)}`)] : []),
    ].join('\n');
    return { slug: a.slug, title: a.title, url: `${base}/guide/${a.slug}`, text };
  });
}

/** The hidden workspace that owns the built-in assistant (created on first use). */
async function helpWorkspace(brand) {
  let ws = await db('workspaces').where({ slug: SLUG }).first();
  if (!ws) {
    const plan =
      (await db('plans').where({ code: 'growth' }).first('id')) ??
      (await db('plans').orderBy('sort').first('id'));
    await db('workspaces')
      .insert({
        public_id: newPublicId(),
        name: brand,
        slug: SLUG,
        country: 'NG',
        currency: 'NGN',
        timezone: 'Africa/Lagos',
        locale: 'en-NG',
        plan_id: plan.id,
        website_url: env.APP_URL,
        settings: JSON.stringify({ system: 'help' }),
        onboarding: JSON.stringify({ step: 'done', completed: ['wizard'] }),
      })
      .onConflict('slug')
      .ignore();
    ws = await db('workspaces').where({ slug: SLUG }).first();
    // The platform's own assistant always uses the platform AI key (no trial expiry, no plan rule).
    await db('feature_overrides')
      .insert({ workspace_id: ws.id, feature_key: 'ai_global_key', mode: 'force_on' })
      .onConflict(['workspace_id', 'feature_key'])
      .merge({ mode: 'force_on' });
  }
  if (ws.name !== brand) {
    await db('workspaces').where({ id: ws.id }).update({ name: brand });
    ws = { ...ws, name: brand };
  }
  return ws;
}

async function ensureBot(ws, brand) {
  const repo = scoped(db, Number(ws.id));
  const name = `${brand} Support`.slice(0, 120);
  let bot = await repo.table('bots').whereNull('deleted_at').orderBy('id').first();
  if (!bot) {
    const ai = await getSetting('ai');
    const botId = newPublicId();
    await repo.insert('bots', {
      public_id: botId,
      name,
      slug: `help-${botId.slice(-10).toLowerCase()}`,
      provider: ai.defaults.provider,
      model: ai.defaults.model,
      persona: JSON.stringify({
        greeting: `Hi! I’m the ${brand} assistant. Ask me anything about setting up and using ${brand}.`,
      }),
      guardrails: JSON.stringify({}),
      widget: JSON.stringify({ ...DEFAULT_WIDGET, emailTranscript: false, allowUploads: false }),
    });
    bot = await repo.findByPublicId('bots', botId);
  } else if (bot.name !== name) {
    await repo.table('bots').where({ id: bot.id }).update({ name });
    bot = { ...bot, name };
  }
  return { repo, bot };
}

/** Re-train when the guides changed: drop the old guide sources and add one per guide. */
async function syncGuides(ws, repo, bot, brand) {
  const docs = guideDocs(brand);
  const hash = sha256(JSON.stringify(docs));
  const settings = parse(ws.settings);
  if (settings.guidesHash === hash) return ws;
  const old = await repo.table('kb_sources').where({ bot_id: bot.id }).whereNull('deleted_at');
  for (const s of old) await kb.deleteSource(s);
  const ctx = { repo, user: null, workspace: ws };
  for (const d of docs) {
    await kb.createSource(ctx, bot, {
      type: 'text',
      title: d.title,
      options: { text: d.text, url: d.url },
    });
  }
  const next = { ...settings, guidesHash: hash };
  await db('workspaces')
    .where({ id: ws.id })
    .update({ settings: JSON.stringify(next) });
  logger.info({ guides: docs.length }, 'built-in support assistant trained on the help guides');
  return { ...ws, settings: JSON.stringify(next) };
}

let pending = null;

/** The built-in assistant, created and trained on first use. Returns { bot, workspace }. */
export function builtinAssistant() {
  pending ??= (async () => {
    const brand = await brandName();
    let ws = await helpWorkspace(brand);
    const { repo, bot } = await ensureBot(ws, brand);
    ws = await syncGuides(ws, repo, bot, brand);
    return { bot, workspace: ws, builtin: true };
  })().finally(() => {
    pending = null;
  });
  return pending;
}

/** True once every guide has been read (fresh sources are still queued or processing). */
export async function guidesReady(bot) {
  const busy = await db('kb_sources')
    .where({ bot_id: bot.id })
    .whereNull('deleted_at')
    .whereIn('status', ['queued', 'processing'])
    .count({ n: '*' })
    .first();
  return Number(busy?.n ?? 0) === 0;
}
