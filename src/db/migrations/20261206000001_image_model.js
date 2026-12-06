/** gpt-image-1 was shut down by OpenAI: saved Content settings still using it move to gpt-image-2 (D-082). */
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

async function swap(knex, from, to) {
  const row = await knex('platform_settings').where({ key: 'content' }).first();
  if (!row) return;
  const content = parse(row.value) ?? {};
  if (content.imageModel !== from) return;
  content.imageModel = to;
  await knex('platform_settings')
    .where({ key: 'content' })
    .update({ value: JSON.stringify(content) });
}

export const up = (knex) => swap(knex, 'gpt-image-1', 'gpt-image-2');
export const down = (knex) => swap(knex, 'gpt-image-2', 'gpt-image-1');
