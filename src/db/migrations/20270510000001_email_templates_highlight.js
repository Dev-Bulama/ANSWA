/**
 * D-206: list "Your own email templates" on the Pro plan (once; an admin may remove it later).
 * The `email_templates` limit itself is added to existing plans by backfillPlanLimits at boot.
 */
const TEXT = 'Your own email templates, reviewed before sending';

export async function up(knex) {
  const pro = await knex('plans').where({ code: 'pro' }).first();
  if (!pro) return;
  const list =
    (typeof pro.highlights === 'string' ? JSON.parse(pro.highlights) : pro.highlights) ?? [];
  if (list.includes(TEXT)) return;
  const at = Math.min(1, list.length);
  await knex('plans')
    .where({ id: pro.id })
    .update({ highlights: JSON.stringify([...list.slice(0, at), TEXT, ...list.slice(at)]) });
}

export async function down(knex) {
  const pro = await knex('plans').where({ code: 'pro' }).first();
  if (!pro) return;
  const list =
    (typeof pro.highlights === 'string' ? JSON.parse(pro.highlights) : pro.highlights) ?? [];
  await knex('plans')
    .where({ id: pro.id })
    .update({ highlights: JSON.stringify(list.filter((h) => h !== TEXT)) });
}
