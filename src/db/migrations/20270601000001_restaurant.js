/** D-221: dine-in orders from a table QR code. */
export async function up(knex) {
  await knex.schema.alterTable('orders', (t) => {
    t.enum('fulfilment', ['delivery', 'pickup', 'none', 'table'])
      .notNullable()
      .defaultTo('delivery')
      .alter();
    t.string('table_label', 20).nullable();
  });
}

export async function down(knex) {
  await knex('orders').where({ fulfilment: 'table' }).update({ fulfilment: 'pickup' });
  await knex.schema.alterTable('orders', (t) => {
    t.dropColumn('table_label');
    t.enum('fulfilment', ['delivery', 'pickup', 'none'])
      .notNullable()
      .defaultTo('delivery')
      .alter();
  });
}
