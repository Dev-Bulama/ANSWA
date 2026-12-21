/** D-181: LINE and Viber messaging channels. */
const OLD = ['web', 'whatsapp', 'sms', 'telegram', 'messenger', 'instagram', 'voice', 'email'];
const NEW = [...OLD, 'line', 'viber'];
const list = (a) => a.map((v) => `'${v}'`).join(',');

export async function up(knex) {
  for (const t of ['channels', 'contact_channels'])
    await knex.raw(`ALTER TABLE ${t} MODIFY type ENUM(${list(NEW)}) NOT NULL`);
}

export async function down(knex) {
  for (const t of ['contact_channels', 'channels']) {
    await knex(t).whereIn('type', ['line', 'viber']).del();
    await knex.raw(`ALTER TABLE ${t} MODIFY type ENUM(${list(OLD)}) NOT NULL`);
  }
}
