/**
 * D-178: WhatsApp calls answered by the AI receptionist. A WhatsApp number with calling turned on
 * is a `phone_numbers` row with `line_kind = 'whatsapp'` (provider telnyx/demo), linked to the
 * WhatsApp channel it belongs to. Calls to it use the normal receptionist flow.
 */
import { fk } from '../schema.js';

export async function up(knex) {
  await knex.schema.alterTable('phone_numbers', (t) => {
    t.enum('line_kind', ['phone', 'whatsapp']).notNullable().defaultTo('phone');
    fk(t, 'whatsapp_channel_id', 'channels', { nullable: true, onDelete: 'SET NULL' });
  });
}

export async function down(knex) {
  await knex('phone_numbers').where({ line_kind: 'whatsapp' }).delete();
  await knex.schema.alterTable('phone_numbers', (t) => {
    t.dropForeign(['whatsapp_channel_id']);
    t.dropColumn('whatsapp_channel_id');
    t.dropColumn('line_kind');
  });
}
