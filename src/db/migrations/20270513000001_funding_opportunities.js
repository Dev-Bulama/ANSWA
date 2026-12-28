/** D-211: Funding Finder for NGOs and charities (Growth Agent tab): grant calls and funders, with a tracker. */
export async function up(knex) {
  await knex.schema.createTable('funding_opportunities', (t) => {
    t.bigIncrements('id');
    t.string('public_id', 26).notNullable().unique();
    t.bigInteger('workspace_id')
      .unsigned()
      .notNullable()
      .references('workspaces.id')
      .onDelete('CASCADE');
    t.enu('kind', ['call', 'funder']).notNullable().defaultTo('call');
    t.string('title', 300).notNullable();
    t.string('funder', 191).nullable();
    t.string('funder_type', 40).nullable();
    t.string('url', 500).nullable();
    t.string('url_hash', 40).nullable();
    t.text('summary').nullable();
    t.string('amount_text', 120).nullable();
    t.date('deadline').nullable();
    t.json('causes').nullable();
    t.string('how', 300).nullable();
    t.integer('score').notNullable().defaultTo(0);
    t.json('reasons').nullable();
    t.enu('status', ['found', 'preparing', 'submitted', 'won', 'lost', 'dismissed'])
      .notNullable()
      .defaultTo('found');
    t.text('notes').nullable();
    t.text('draft').nullable();
    t.integer('reminded_days').nullable();
    t.string('source', 40).notNullable().defaultTo('web');
    t.datetime('created_at', { precision: 3 }).notNullable().defaultTo(knex.fn.now(3));
    t.datetime('updated_at', { precision: 3 }).notNullable().defaultTo(knex.fn.now(3));
    t.unique(['workspace_id', 'url_hash']);
    t.index(['workspace_id', 'status']);
    t.index(['deadline']);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('funding_opportunities');
}
