/**
 * Replaces the "Google user data" section of the Privacy Policy with the fuller version Google's
 * OAuth review checklist asks for (retention, TLS, hosting provider, no Calendar data to AI).
 */
import { GOOGLE_DATA_MARKER, GOOGLE_DATA_SECTION } from '../seeds/legal-google.js';

const END = 'including the Limited Use requirements.</p>';

export async function up(knex) {
  if (!(await knex.schema.hasTable('legal_pages'))) return;
  const page = await knex('legal_pages').where({ slug: 'privacy' }).first();
  if (!page) return;
  const html = String(page.body_html);
  if (html.includes(GOOGLE_DATA_SECTION)) return;
  const start = html.indexOf(`<h2 ${GOOGLE_DATA_MARKER}`);
  const end = start >= 0 ? html.indexOf(END, start) : -1;
  const body =
    start >= 0 && end > start
      ? html.slice(0, start) + GOOGLE_DATA_SECTION + html.slice(end + END.length)
      : `${html}\n${GOOGLE_DATA_SECTION}`;
  await knex('legal_pages').where({ id: page.id }).update({ body_html: body });
}

export async function down() {}
