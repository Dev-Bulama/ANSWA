/**
 * D-203: AI & Automated Access Policy page + Terms section, and a reason shown to suspended users/workspaces.
 */
import { AI_TERMS_MARKER, aiTermsSection, aiUsePage } from '../seeds/legal-ai.js';

async function brandFacts(knex) {
  const row = await knex('platform_settings').where({ key: 'branding' }).first();
  let b = row?.value ?? {};
  while (typeof b === 'string') b = JSON.parse(b);
  return { brand: b?.name || 'our service', email: b?.supportEmail || null };
}

export async function up(knex) {
  if (!(await knex.schema.hasColumn('users', 'suspension_reason')))
    await knex.schema.alterTable('users', (t) => t.string('suspension_reason', 500).nullable());
  if (!(await knex.schema.hasColumn('workspaces', 'suspension_reason')))
    await knex.schema.alterTable('workspaces', (t) =>
      t.string('suspension_reason', 500).nullable(),
    );
  if (!(await knex.schema.hasTable('legal_pages'))) return;
  const facts = await brandFacts(knex);
  const terms = await knex('legal_pages').where({ slug: 'terms' }).first();
  if (terms && !String(terms.body_html).includes(AI_TERMS_MARKER))
    await knex('legal_pages')
      .where({ id: terms.id })
      .update({ body_html: `${terms.body_html}\n${aiTermsSection(facts)}` });
  const page = aiUsePage(facts);
  if (!(await knex('legal_pages').where({ slug: page.slug }).first()))
    await knex('legal_pages').insert({
      slug: page.slug,
      title: page.title,
      body_html: page.body,
      effective_at: new Date(),
    });
}

export async function down(knex) {
  if (await knex.schema.hasTable('legal_pages')) {
    await knex('legal_pages').where({ slug: 'ai-use' }).delete();
    const terms = await knex('legal_pages').where({ slug: 'terms' }).first();
    const at = terms ? String(terms.body_html).indexOf(`<h2 ${AI_TERMS_MARKER}`) : -1;
    if (at > 0)
      await knex('legal_pages')
        .where({ id: terms.id })
        .update({ body_html: terms.body_html.slice(0, at).trimEnd() });
  }
  if (await knex.schema.hasColumn('users', 'suspension_reason'))
    await knex.schema.alterTable('users', (t) => t.dropColumn('suspension_reason'));
  if (await knex.schema.hasColumn('workspaces', 'suspension_reason'))
    await knex.schema.alterTable('workspaces', (t) => t.dropColumn('suspension_reason'));
}
