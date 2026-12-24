/** Product reviews from verified buyers (D-200): written from the order page, one per product per order. */
export async function up(knex) {
  await knex.schema.createTable('product_reviews', (t) => {
    t.bigIncrements('id');
    t.string('public_id', 26).notNullable().unique();
    t.bigInteger('workspace_id')
      .unsigned()
      .notNullable()
      .references('workspaces.id')
      .onDelete('CASCADE');
    t.bigInteger('product_id')
      .unsigned()
      .notNullable()
      .references('products.id')
      .onDelete('CASCADE');
    t.bigInteger('order_id').unsigned().notNullable().references('orders.id').onDelete('CASCADE');
    t.bigInteger('contact_id').unsigned().nullable();
    t.string('name', 80).notNullable();
    t.tinyint('rating').unsigned().notNullable();
    t.text('body').nullable();
    t.enum('status', ['published', 'pending', 'hidden']).notNullable().defaultTo('published');
    t.text('reply').nullable();
    t.datetime('replied_at', { precision: 3 }).nullable();
    t.datetime('created_at', { precision: 3 })
      .notNullable()
      .defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    t.datetime('updated_at', { precision: 3 })
      .notNullable()
      .defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    t.unique(['order_id', 'product_id']);
    t.index(['workspace_id', 'status', 'created_at']);
    t.index(['product_id', 'status']);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('product_reviews');
}
