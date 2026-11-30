/**
 * Phase 2 demo data: an AI assistant per showcase business with crawled pages,
 * documents, a catalogue, Q&A, unanswered questions, AI suggestions, feedback
 * and 30 days of usage history. Idempotent (skips workspaces that have bots).
 */
import { newPublicId } from '../../lib/ids.js';
import { sha256 } from '../../lib/crypto.js';
import { estimateTokens } from '../../lib/text.js';
import { chunkText } from '../../modules/kb/chunk.js';
import { toBlob } from '../../modules/kb/vectors.js';
import { mockEmbedding, MOCK_EMBED_MODEL, MOCK_DIMS } from '../../adapters/ai/mock.js';
import { catalogText } from '../../modules/kb/pipeline.js';
import { SETTING_DEFAULTS } from '../../config/defaults.js';
import { KB } from './kb-content.js';

const MODELS = {
  'iya-bisis-kitchen': ['anthropic', 'claude-opus-5-5', 'openai', 'gpt-5.6-sol'],
  'greenbasket-supermarket': ['openai', 'gpt-5.6-sol', 'anthropic', 'claude-sonnet-5-5'],
  'adaeze-couture': ['anthropic', 'claude-opus-5-5', 'openai', 'gpt-5.6-sol'],
  'prime-realty-ng': ['anthropic', 'claude-opus-5-5', 'openai', 'gpt-5.6-sol'],
  'summit-air-heating-cooling': ['anthropic', 'claude-sonnet-5-5', 'openai', 'gpt-5.6-sol'],
  'harbor-family-dental': ['anthropic', 'claude-sonnet-5-5', 'openai', 'gpt-5.6-sol'],
};
const DAILY = {
  'iya-bisis-kitchen': 70,
  'greenbasket-supermarket': 55,
  'adaeze-couture': 18,
  'prime-realty-ng': 24,
  'summit-air-heating-cooling': 40,
  'harbor-family-dental': 28,
};

function rng(seed) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

export async function addDocument(knex, ws, bot, source, { url = null, title, text }) {
  const [docId] = await knex('kb_documents').insert({
    workspace_id: ws.id,
    bot_id: bot.id,
    source_id: source.id,
    url,
    title,
    content_hash: sha256(text),
    text,
    tokens: estimateTokens(text),
    run_id: 'seed',
  });
  const chunks = chunkText(text);
  if (chunks.length) {
    await knex('kb_chunks').insert(
      chunks.map((c, i) => ({
        workspace_id: ws.id,
        bot_id: bot.id,
        source_id: source.id,
        document_id: docId,
        ordinal: i,
        heading: c.heading,
        content: c.content,
        tokens: c.tokens,
        embedding: toBlob(mockEmbedding([title, c.heading, c.content].filter(Boolean).join('\n'))),
        dims: MOCK_DIMS,
        embed_model: MOCK_EMBED_MODEL,
      })),
    );
  }
  return chunks.length;
}

async function addSource(
  knex,
  ws,
  bot,
  { type, title, uri = null, options = {}, resync = 'none', daysAgo = 10 },
) {
  const created = new Date(Date.now() - daysAgo * 86400_000);
  const [id] = await knex('kb_sources').insert({
    public_id: newPublicId(),
    workspace_id: ws.id,
    bot_id: bot.id,
    type,
    title,
    uri,
    options: JSON.stringify(options),
    state: JSON.stringify({ runId: 'seed', inProgress: false }),
    status: 'ready',
    resync,
    last_synced_at: new Date(Date.now() - Math.min(daysAgo, 2) * 86400_000),
    next_sync_at: resync === 'weekly' ? new Date(Date.now() + 5 * 86400_000) : null,
    created_at: created,
  });
  return knex('kb_sources').where({ id }).first();
}

async function finishSource(knex, source) {
  const [d, c] = await Promise.all([
    knex('kb_documents').where({ source_id: source.id }).count({ n: '*' }).first(),
    knex('kb_chunks').where({ source_id: source.id }).count({ n: '*' }).first(),
  ]);
  await knex('kb_sources')
    .where({ id: source.id })
    .update({ document_count: Number(d.n), chunk_count: Number(c.n) });
}

export async function seedAi(knex, { log = () => {} } = {}) {
  const models = SETTING_DEFAULTS.ai.models;
  const price = (id) => models.find((m) => m.id === id) ?? { input: 0, output: 0 };
  let botsCreated = 0;
  for (const [slug, kb] of Object.entries(KB)) {
    const ws = await knex('workspaces').where({ slug }).first();
    if (!ws || (await knex('bots').where({ workspace_id: ws.id }).first('id'))) continue;
    const owner = await knex('workspace_members')
      .where({ workspace_id: ws.id, role: 'owner' })
      .first('user_id');
    const [provider, model, fbProvider, fbModel] = MODELS[slug];
    const healthcare = slug === 'harbor-family-dental';
    const [botId] = await knex('bots').insert({
      public_id: newPublicId(),
      workspace_id: ws.id,
      name: kb.bot.name,
      slug: `${slug}-assistant`,
      provider,
      model,
      fallback_provider: fbProvider,
      fallback_model: fbModel,
      persona: JSON.stringify({
        greeting: kb.bot.greeting,
        tone: kb.bot.tone,
        instructions: kb.bot.instructions,
      }),
      guardrails: JSON.stringify(healthcare ? { healthcare: true, piiRedaction: true } : {}),
      created_by: owner?.user_id ?? null,
      created_at: new Date(Date.now() - 40 * 86400_000),
    });
    const bot = await knex('bots').where({ id: botId }).first();
    botsCreated++;

    // Website (crawled pages)
    const site = await addSource(knex, ws, bot, {
      type: 'crawl',
      title: new URL(kb.site).hostname,
      uri: kb.site,
      options: { maxPages: 50, depth: 3 },
      resync: 'weekly',
      daysAgo: 38,
    });
    for (const p of kb.pages)
      await addDocument(knex, ws, bot, site, {
        url: `${kb.site}${p.path === '/' ? '/' : p.path}`,
        title: p.title,
        text: p.text,
      });
    await finishSource(knex, site);
    // Uploaded documents
    for (const f of kb.files) {
      const s = await addSource(knex, ws, bot, {
        type: 'file',
        title: f.title,
        options: { filename: f.title, size: 24_000 + f.text.length * 9 },
        daysAgo: 30,
      });
      await addDocument(knex, ws, bot, s, { title: f.title.replace(/\.\w+$/, ''), text: f.text });
      await finishSource(knex, s);
    }
    // Catalogue
    const rows = [kb.catalog.header, ...kb.catalog.rows.map((r) => r.map(String))];
    const cat = await addSource(knex, ws, bot, {
      type: 'catalog',
      title: kb.catalog.title,
      options: { rows },
      daysAgo: 25,
    });
    await addDocument(knex, ws, bot, cat, { title: kb.catalog.title, text: catalogText(rows) });
    await finishSource(knex, cat);

    // Q&A
    const qaRows = kb.qa.map(([q, a], i) => ({
      q,
      a,
      origin: i === 0 ? 'correction' : 'manual',
      priority: i === 0 ? 3 : 2,
    }));
    for (const r of qaRows) {
      await knex('kb_qa_pairs').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        bot_id: bot.id,
        question: r.q,
        answer: r.a,
        origin: r.origin,
        priority: r.priority,
        status: 'active',
        embedding: toBlob(mockEmbedding(`Q: ${r.q}\nA: ${r.a}`)),
        dims: MOCK_DIMS,
        embed_model: MOCK_EMBED_MODEL,
        created_by: owner?.user_id ?? null,
        created_at: new Date(Date.now() - 20 * 86400_000),
      });
    }
    for (const [q, a] of kb.suggested) {
      await knex('kb_qa_pairs').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        bot_id: bot.id,
        question: q,
        answer: a,
        origin: 'suggested',
        status: 'suggested',
        priority: 1,
      });
    }
    // Unanswered questions
    for (const [i, [q, times]] of kb.unanswered.entries()) {
      await knex('unanswered_questions').insert({
        public_id: newPublicId(),
        workspace_id: ws.id,
        bot_id: bot.id,
        question: q,
        question_hash: sha256(q.toLowerCase()),
        confidence: 0.08 + (i % 3) * 0.06,
        times_asked: times,
        channel: ['playground', 'widget', 'whatsapp'][i % 3],
        last_asked_at: new Date(Date.now() - (i + 1) * 9 * 3600_000),
      });
    }
    // Feedback
    await knex('ai_feedback').insert([
      {
        workspace_id: ws.id,
        bot_id: bot.id,
        question: kb.qa[1][0],
        answer: kb.qa[1][1],
        rating: 'up',
        created_by: owner?.user_id ?? null,
      },
      {
        workspace_id: ws.id,
        bot_id: bot.id,
        question: kb.qa[0][0],
        answer: 'I’m not sure about that.',
        rating: 'down',
        correction: kb.qa[0][1],
        created_by: owner?.user_id ?? null,
      },
    ]);

    // Pro plans need their own key; the demo grants them the platform key (shows the override feature).
    const plan = await knex('plans').where({ id: ws.plan_id }).first('code');
    if (!SETTING_DEFAULTS.ai.plans[plan.code]?.allowGlobal) {
      await knex('feature_overrides')
        .insert({ workspace_id: ws.id, feature_key: 'ai_global_key', mode: 'force_on' })
        .onConflict(['workspace_id', 'feature_key'])
        .ignore();
    }

    // 30 days of usage
    const rand = rng(botId * 7919);
    const events = [];
    const counters = new Map();
    const month = new Date().toISOString().slice(0, 7);
    const bumpC = (metric, v) => counters.set(metric, (counters.get(metric) ?? 0) + v);
    for (let d = 29; d >= 0; d--) {
      const day = new Date(Date.now() - d * 86400_000);
      const weekend = [0, 6].includes(day.getUTCDay());
      const n = Math.round(
        DAILY[slug] *
          (weekend ? (slug === 'iya-bisis-kitchen' ? 1.3 : 0.6) : 1) *
          (0.7 + rand() * 0.6) *
          (d < 3 ? 1.1 : 1),
      );
      for (let i = 0; i < n; i++) {
        const at = new Date(day);
        at.setUTCHours(
          7 + Math.floor(rand() * 14),
          Math.floor(rand() * 60),
          Math.floor(rand() * 60),
          0,
        );
        if (at > new Date()) at.setTime(Date.now() - Math.floor(rand() * 3600_000));
        const failover = rand() < 0.01;
        const m = failover ? fbModel : model;
        const input = 900 + Math.floor(rand() * 1400);
        const output = 50 + Math.floor(rand() * 180);
        const p = price(m);
        const cost = Math.round(input * p.input + output * p.output);
        events.push({
          workspace_id: ws.id,
          bot_id: bot.id,
          kind: 'chat',
          provider: failover ? fbProvider : provider,
          model: m,
          input_tokens: input,
          output_tokens: output,
          cost_micros: cost,
          key_source: 'global',
          failover,
          latency_ms: 900 + Math.floor(rand() * 2600),
          created_at: at,
        });
        events.push({
          workspace_id: ws.id,
          bot_id: bot.id,
          kind: 'embed',
          provider: 'openai',
          model: 'text-embedding-3-small',
          input_tokens: 12,
          output_tokens: 0,
          cost_micros: 0,
          key_source: 'global',
          latency_ms: 120 + Math.floor(rand() * 200),
          created_at: at,
        });
        if (at.toISOString().slice(0, 7) === month) {
          bumpC('messages', 1);
          bumpC('global_messages', 1);
          bumpC('tokens', input + output + 12);
          bumpC('cost_micros', cost);
          bumpC('global_cost_micros', cost);
        }
      }
    }
    for (let i = 0; i < events.length; i += 500)
      await knex('usage_events').insert(events.slice(i, i + 500));
    for (const [metric, value] of counters) {
      await knex.raw(
        'INSERT INTO usage_counters (workspace_id, period, metric, value) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE value = VALUES(value)',
        [ws.id, month, metric, value],
      );
    }
    const today = new Date().toISOString().slice(0, 10);
    const todayCost = events
      .filter((e) => e.created_at.toISOString().slice(0, 10) === today)
      .reduce((a, e) => a + e.cost_micros, 0);
    await knex.raw(
      'INSERT INTO usage_counters (workspace_id, period, metric, value) VALUES (0,?,?,?) ON DUPLICATE KEY UPDATE value = value + VALUES(value)',
      [today, 'global_cost_micros', todayCost],
    );

    // Setup checklist: the assistant is trained.
    const onboarding =
      typeof ws.onboarding === 'string' ? JSON.parse(ws.onboarding) : (ws.onboarding ?? {});
    await knex('workspaces')
      .where({ id: ws.id })
      .update({
        onboarding: JSON.stringify({
          ...onboarding,
          completed: [...new Set([...(onboarding.completed ?? []), 'bot'])],
        }),
      });
  }
  log(
    `  ai: ${botsCreated} assistants with websites, documents, catalogues, Q&A and 30 days of usage`,
  );
}
