/**
 * D-163: products, variants and orders copied from an online store (WooCommerce) remember where they
 * came from, so every sync updates the same row instead of adding a copy. `external_ref` is the order
 * number the customer saw on the store.
 */
export async function up(knex) {
  for (const table of ['products', 'product_variants', 'orders'])
    await knex.schema.alterTable(table, (t) => {
      t.string('external_source', 24).nullable();
      t.string('external_id', 64).nullable();
      if (table === 'orders') t.string('external_ref', 40).nullable();
      // Not led by product_id: MariaDB would adopt that index for the foreign key and never drop it.
      if (table === 'product_variants')
        t.index(['external_source', 'external_id'], 'pv_external_idx');
      else t.unique(['workspace_id', 'external_source', 'external_id'], `${table}_external_uq`);
    });
}

export async function down(knex) {
  for (const table of ['products', 'product_variants', 'orders'])
    await knex.schema.alterTable(table, (t) => {
      if (table === 'product_variants')
        t.dropIndex(['external_source', 'external_id'], 'pv_external_idx');
      else t.dropUnique(['workspace_id', 'external_source', 'external_id'], `${table}_external_uq`);
      t.dropColumn('external_source');
      t.dropColumn('external_id');
      if (table === 'orders') t.dropColumn('external_ref');
    });
}
