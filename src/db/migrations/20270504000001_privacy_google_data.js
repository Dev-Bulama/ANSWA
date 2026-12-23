/**
 * Adds the "Google user data" section to an existing Privacy Policy (needed for Google's OAuth
 * verification of Calendar and Business Profile access). Skips pages that already have it.
 */
import { GOOGLE_DATA_MARKER, GOOGLE_DATA_SECTION } from '../seeds/legal-google.js';

export async function up(knex) {
  if (!(await knex.schema.hasTable('legal_pages'))) return;
  const page = await knex('legal_pages').where({ slug: 'privacy' }).first();
  if (!page || String(page.body_html).includes(GOOGLE_DATA_MARKER)) return;
  await knex('legal_pages')
    .where({ id: page.id })
    .update({ body_html: `${page.body_html}\n${GOOGLE_DATA_SECTION}` });
}

export async function down(knex) {
  if (!(await knex.schema.hasTable('legal_pages'))) return;
  const page = await knex('legal_pages').where({ slug: 'privacy' }).first();
  if (!page) return;
  const at = String(page.body_html).indexOf(`<h2 ${GOOGLE_DATA_MARKER}`);
  if (at > 0)
    await knex('legal_pages')
      .where({ id: page.id })
      .update({ body_html: page.body_html.slice(0, at).trimEnd() });
}
