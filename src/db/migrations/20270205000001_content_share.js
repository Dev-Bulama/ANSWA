/** Public share links for generated images (D-120). */
export async function up(knex) {
  await knex.schema.alterTable('content_items', (t) => {
    t.string('share_token', 40).nullable().unique();
    t.integer('share_views').unsigned().notNullable().defaultTo(0);
  });
}

export async function down(knex) {
  await knex.schema.alterTable('content_items', (t) => {
    t.dropUnique(['share_token']);
    t.dropColumn('share_token');
    t.dropColumn('share_views');
  });
}
