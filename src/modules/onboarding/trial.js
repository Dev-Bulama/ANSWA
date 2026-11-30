/**
 * "Try it on your website" (homepage): a visitor pastes their URL and gets a
 * temporary assistant trained on a few pages of their site. Trial bots live in
 * a hidden system workspace, expire after 24 h and are capped per IP and per
 * trial (D-035).
 */
import { db } from '../../db/knex.js';
import { scoped } from '../../lib/tenantRepo.js';
import { newPublicId } from '../../lib/ids.js';
import { randomToken, sha256 } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import { enqueue, PermanentJobError } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { getSetting } from '../platform/settings.service.js';
import * as kb from '../kb/service.js';
import { DEFAULT_WIDGET } from '../widget/config.js';
import { fetchSiteProfile, heuristicSuggestions, normalizeSiteUrl } from './learn.js';

export const TRIAL_HOURS = 24;
export const TRIAL_MESSAGES = 20;
const TRIALS_SLUG = 'system-website-trials';
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));

/** The hidden workspace that owns trial bots (created on first use). */
export async function trialWorkspace() {
  const found = await db('workspaces').where({ slug: TRIALS_SLUG }).first();
  if (found) return found;
  const plan =
    (await db('plans').where({ code: 'growth' }).first('id')) ??
    (await db('plans').orderBy('sort').first('id'));
  await db('workspaces')
    .insert({
      public_id: newPublicId(),
      name: 'Website trials (system)',
      slug: TRIALS_SLUG,
      country: 'NG',
      currency: 'NGN',
      timezone: 'Africa/Lagos',
      locale: 'en-NG',
      plan_id: plan.id,
      settings: JSON.stringify({ system: 'trials' }),
      onboarding: JSON.stringify({ step: 'done', completed: ['wizard'] }),
    })
    .onConflict('slug')
    .ignore();
  return db('workspaces').where({ slug: TRIALS_SLUG }).first();
}

export const isTrialWorkspace = (ws) => parse(ws?.settings).system === 'trials';

export async function createTrial({ url, ip }) {
  const settings = await getSetting('marketing');
  if (settings.trialEnabled === false)
    throw new AppError(
      'TRIAL_OFF',
      'Website trials are paused right now. Sign up free instead!',
      403,
    );
  const clean = normalizeSiteUrl(url);
  const publicId = newPublicId();
  await db('trial_sessions').insert({
    public_id: publicId,
    url: clean,
    host: new URL(clean).hostname.replace(/^www\./, ''),
    status: 'queued',
    ip_hash: sha256(`trial:${ip}`),
    expires_at: new Date(Date.now() + TRIAL_HOURS * 3600_000),
  });
  await enqueue(
    'trial.learn',
    { trialId: publicId },
    { queue: 'crawl', maxAttempts: 1, timeoutS: 120 },
  );
  return publicId;
}

registerJob('trial.learn', async ({ trialId }) => {
  const trial = await db('trial_sessions').where({ public_id: trialId }).first();
  if (!trial) throw new PermanentJobError('trial not found');
  await db('trial_sessions').where({ id: trial.id }).update({ status: 'reading' });
  try {
    const profile = await fetchSiteProfile(trial.url);
    const ws = await trialWorkspace();
    const repo = scoped(db, Number(ws.id));
    const ai = await getSetting('ai');
    const tips = heuristicSuggestions(profile);
    const botId = newPublicId();
    await repo.insert('bots', {
      public_id: botId,
      name: `${profile.name} Assistant`.slice(0, 120),
      slug: `trial-${randomToken(6)
        .toLowerCase()
        .replace(/[^a-z0-9]/g, 'x')}`,
      provider: ai.defaults.provider,
      model: ai.defaults.model,
      persona: JSON.stringify({ greeting: tips.greeting }),
      guardrails: JSON.stringify({}),
      widget: JSON.stringify({
        ...DEFAULT_WIDGET,
        color: profile.color ?? DEFAULT_WIDGET.color,
        quickReplies: tips.quickReplies,
        emailTranscript: false,
        allowUploads: false,
      }),
    });
    const bot = await repo.findByPublicId('bots', botId);
    // Seed the homepage text right away so questions work while the crawl runs.
    const quick = await kb.createSource({ repo, user: null, workspace: ws }, bot, {
      type: 'text',
      title: profile.title || profile.host,
      options: {
        text: `${profile.title}\n${profile.description}\n\n${profile.text}`.slice(0, 20_000),
      },
    });
    const crawl = await kb.createSource({ repo, user: null, workspace: ws }, bot, {
      type: 'crawl',
      title: profile.host,
      uri: profile.url,
      options: { maxPages: 8, depth: 1 },
    });
    await db('trial_sessions')
      .where({ id: trial.id })
      .update({
        title: profile.name.slice(0, 300),
        description: profile.description.slice(0, 1000),
        theme_color: profile.color,
        learned: JSON.stringify({
          botKey: botId,
          botId: bot.id,
          sources: [quick.id, crawl.id],
          logoUrl: profile.logoUrl,
          topics: profile.topics,
        }),
      });
  } catch (err) {
    await db('trial_sessions')
      .where({ id: trial.id })
      .update({
        status: 'failed',
        error: String(
          err instanceof AppError ? err.message : 'We couldn’t read that website.',
        ).slice(0, 500),
      });
  }
});

/** Trial status for the /try page (flips to ready once the first source is indexed). */
export async function trialStatus(publicId) {
  const t = await db('trial_sessions').where({ public_id: publicId }).first();
  if (!t || new Date(t.expires_at) < new Date())
    throw new AppError(
      'NOT_FOUND',
      'This trial has expired. Start a new one from the homepage.',
      404,
    );
  const learned = parse(t.learned);
  let status = t.status;
  let progress = { pages: 0 };
  if (learned.sources?.length) {
    const sources = await db('kb_sources')
      .whereIn('id', learned.sources)
      .select('status', 'document_count', 'chunk_count');
    progress = { pages: sources.reduce((n, s) => n + Number(s.document_count), 0) };
    if (status === 'reading' && sources.some((s) => s.status === 'ready' && s.chunk_count > 0)) {
      status = 'ready';
      await db('trial_sessions').where({ id: t.id }).update({ status });
    }
  }
  return {
    id: t.public_id,
    url: t.url,
    host: t.host,
    status,
    error: t.error,
    name: t.title,
    description: t.description,
    color: t.theme_color,
    logoUrl: learned.logoUrl ?? null,
    topics: learned.topics ?? [],
    botKey: status === 'ready' ? learned.botKey : null,
    progress,
    expiresAt: t.expires_at,
  };
}

/** Per-trial message cap (checked by the widget API before calling the AI). */
export async function assertTrialAllowance(bot) {
  const n = await db('messages as m')
    .join('conversations as c', 'c.id', 'm.conversation_id')
    .where({ 'c.bot_id': bot.id, 'm.sender': 'contact' })
    .count({ n: '*' })
    .first();
  if (Number(n.n) >= TRIAL_MESSAGES) {
    throw new AppError(
      'TRIAL_LIMIT',
      'This preview has reached its message limit. Create a free account to keep chatting with your assistant!',
      429,
    );
  }
}

registerJob('trial.cleanup', async () => {
  const expired = await db('trial_sessions')
    .where('expires_at', '<', new Date())
    .whereNotNull('learned')
    .limit(200);
  for (const t of expired) {
    const { botId } = parse(t.learned);
    if (botId) {
      await db('conversations').where({ bot_id: botId }).delete();
      await db('channels').where({ bot_id: botId }).delete();
      await db('bots').where({ id: botId }).delete();
    }
    await db('trial_sessions').where({ id: t.id }).update({ learned: null });
  }
  const ws = await db('workspaces').where({ slug: TRIALS_SLUG }).first('id');
  if (ws) {
    await db('contacts')
      .where({ workspace_id: ws.id })
      .whereNotExists(db('conversations').whereRaw('conversations.contact_id = contacts.id'))
      .delete();
  }
  await db('trial_sessions')
    .where('expires_at', '<', new Date(Date.now() - 7 * 86400_000))
    .delete();
});
