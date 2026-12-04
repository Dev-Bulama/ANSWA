/**
 * Faster default chat model (D-081). Moves the saved platform AI defaults and the bots that still use
 * the old default (Claude Opus 5.5, falling back to GPT-5.6 Sol) to GPT-5.6 Luna, falling back to
 * Claude Haiku 5.5. Bots someone set to another model are left alone. Also updates GPT-5.6 prices.
 */
const OLD = {
  provider: 'anthropic',
  model: 'claude-opus-5-5',
  fallbackProvider: 'openai',
  fallbackModel: 'gpt-5.6-sol',
};
const NEW = {
  provider: 'openai',
  model: 'gpt-5.6-luna',
  fallbackProvider: 'anthropic',
  fallbackModel: 'claude-haiku-5-5',
};
const PRICES = {
  'gpt-5.6-sol': { input: 5, output: 30 },
  'gpt-5.6-terra': { input: 2.5, output: 15 },
  'gpt-5.6-luna': { input: 1, output: 6 },
};
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

async function moveSettings(knex, from, to, prices) {
  const row = await knex('platform_settings').where({ key: 'ai' }).first();
  if (!row) return;
  const ai = parse(row.value) ?? {};
  const d = ai.defaults ?? {};
  if (Object.keys(from).every((k) => d[k] === from[k])) ai.defaults = { ...d, ...to };
  if (prices && Array.isArray(ai.models))
    ai.models = ai.models.map((m) => (prices[m.id] ? { ...m, ...prices[m.id] } : m));
  await knex('platform_settings')
    .where({ key: 'ai' })
    .update({ value: JSON.stringify(ai) });
}

async function moveBots(knex, from, to) {
  await knex('bots')
    .where({
      provider: from.provider,
      model: from.model,
      fallback_provider: from.fallbackProvider,
      fallback_model: from.fallbackModel,
    })
    .update({
      provider: to.provider,
      model: to.model,
      fallback_provider: to.fallbackProvider,
      fallback_model: to.fallbackModel,
    });
}

export async function up(knex) {
  await moveSettings(knex, OLD, NEW, PRICES);
  await moveBots(knex, OLD, NEW);
}

export async function down(knex) {
  await moveSettings(knex, NEW, OLD, null);
  await moveBots(knex, NEW, OLD);
}
