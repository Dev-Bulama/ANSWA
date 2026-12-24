/**
 * How a customer gets a product on the store and in chat (D-199): null = automatic by kind and price,
 * 'cart' (Add to cart), 'enquire' (Ask about this), 'book' (Book on the booking page).
 */
export async function up(knex) {
  await knex.schema.alterTable('products', (t) => {
    t.string('buy_mode', 12).nullable();
  });
}

export async function down(knex) {
  await knex.schema.alterTable('products', (t) => {
    t.dropColumn('buy_mode');
  });
}
