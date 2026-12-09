/**
 * D-110: utility products (electricity tokens, airtime, data, TV subscriptions).
 * products.kind gains 'utility' with its settings in products.utility; each order line keeps what the
 * customer entered (meter/phone/smartcard, amount) and what was delivered (token, units, reference).
 */
const KINDS = ['physical', 'digital', 'service', 'listing'];

export async function up(knex) {
  await knex.raw(
    `ALTER TABLE products MODIFY kind ENUM(${[...KINDS, 'utility'].map((k) => `'${k}'`).join(',')}) NOT NULL DEFAULT 'physical'`,
  );
  await knex.schema.alterTable('products', (t) => {
    t.json('utility').nullable();
  });
  await knex.schema.alterTable('order_items', (t) => {
    t.json('details').nullable(); // {service, account, accountLabel, meterType, phone, amount, fee, customerName}
    t.json('delivery').nullable(); // {token, units, reference, note, by, at}
    t.string('fulfil_status', 16).nullable(); // pending | awaiting | processing | delivered | failed
    t.string('fulfil_ref', 64).nullable(); // provider request id
    t.integer('fulfil_attempts').notNullable().defaultTo(0);
    t.index(['workspace_id', 'fulfil_status']);
  });
}

export async function down(knex) {
  await knex.schema.alterTable('order_items', (t) => {
    t.dropIndex(['workspace_id', 'fulfil_status']);
    t.dropColumn('details');
    t.dropColumn('delivery');
    t.dropColumn('fulfil_status');
    t.dropColumn('fulfil_ref');
    t.dropColumn('fulfil_attempts');
  });
  await knex('products').where({ kind: 'utility' }).update({ kind: 'digital' });
  await knex.schema.alterTable('products', (t) => {
    t.dropColumn('utility');
  });
  await knex.raw(
    `ALTER TABLE products MODIFY kind ENUM(${KINDS.map((k) => `'${k}'`).join(',')}) NOT NULL DEFAULT 'physical'`,
  );
}
