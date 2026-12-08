/**
 * D-104: `businessEmail.imapConnect` used to default to `{ enabled: false }` (D-095 placeholder) and was
 * stored whenever an admin saved Business Email settings. It was never shown in the admin UI, so a
 * stored value isn't a real choice: drop it so the new default (enabled, every 2 minutes) applies.
 */
export async function up(knex) {
  const row = await knex('platform_settings').where({ key: 'businessEmail' }).first();
  if (!row) return;
  const value = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
  if (!value || !('imapConnect' in value)) return;
  delete value.imapConnect;
  await knex('platform_settings')
    .where({ key: 'businessEmail' })
    .update({ value: JSON.stringify(value) });
}

export async function down() {}
