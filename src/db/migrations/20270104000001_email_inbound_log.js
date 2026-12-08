/** Business email: the last incoming-mail webhook attempts, for Admin → Business Email (D-103). */
import { createTable, dt } from '../schema.js';

export async function up(knex) {
  await createTable(
    knex,
    'email_inbound_log',
    (t) => {
      t.string('provider', 20).notNullable();
      t.string('result', 40).notNullable();
      t.string('recipient', 320).nullable();
      t.string('sender', 320).nullable();
      t.string('detail', 500).nullable();
      dt(t, 'created_at').notNullable().defaultTo(knex.fn.now(3));
      t.index(['created_at']);
    },
    { timestamps: false },
  );
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('email_inbound_log');
}
