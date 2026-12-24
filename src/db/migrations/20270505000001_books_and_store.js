/**
 * Book formats + downloads (D-197) and the AI-built store (D-198).
 * - product_variants.format: paperback | hardcover | ebook | audiobook (null = an ordinary option).
 * - product_variants.file_id / products.file_id: the file a buyer downloads after paying.
 * - order_items.downloads: how many times the buyer downloaded it.
 * - products.store_listed_at: when the product was put on the store (null = waiting for "Sync").
 */
export async function up(knex) {
  await knex.schema.alterTable('product_variants', (t) => {
    t.string('format', 20).nullable();
    t.bigInteger('file_id')
      .unsigned()
      .nullable()
      .references('id')
      .inTable('files')
      .onDelete('SET NULL');
  });
  await knex.schema.alterTable('products', (t) => {
    t.bigInteger('file_id')
      .unsigned()
      .nullable()
      .references('id')
      .inTable('files')
      .onDelete('SET NULL');
    t.datetime('store_listed_at', { precision: 3 }).nullable();
  });
  await knex.schema.alterTable('order_items', (t) => {
    t.integer('downloads').notNullable().defaultTo(0);
  });
}

export async function down(knex) {
  await knex.schema.alterTable('order_items', (t) => t.dropColumn('downloads'));
  await knex.schema.alterTable('products', (t) => {
    t.dropForeign(['file_id']);
    t.dropColumn('file_id');
    t.dropColumn('store_listed_at');
  });
  await knex.schema.alterTable('product_variants', (t) => {
    t.dropForeign(['file_id']);
    t.dropColumn('file_id');
    t.dropColumn('format');
  });
}
