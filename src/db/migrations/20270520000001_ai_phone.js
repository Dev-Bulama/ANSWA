/**
 * D-217: AI phone calling through ElevenLabs Agents over SIP. A catalogue of SIP providers the
 * platform admin manages, a pool of numbers bought by hand from them, one ElevenLabs agent per
 * business, the one-click activations, a prepaid call wallet, and an integration log.
 */
import { createTable, fk, publicId, dt, workspaceFk } from '../schema.js';

export async function up(knex) {
  await createTable(knex, 'voice_providers', (t) => {
    publicId(t);
    t.string('key', 40).notNullable().unique(); // sixx | flynumber | cloudyvoice | custom-…
    t.string('name', 120).notNullable();
    t.string('website', 191).nullable();
    // What we verified the provider can do by API (D-217: none of the three can buy numbers by API).
    t.string('automation', 12).notNullable().defaultTo('manual'); // manual | api
    t.boolean('enabled').notNullable().defaultTo(false);
    t.smallint('priority').notNullable().defaultTo(100); // lower = tried first
    t.json('sip').nullable(); // { host, port, transport, mediaEncryption, username }
    t.specificType('secret_enc', 'VARBINARY(1024)').nullable(); // SIP password of the platform's trunk
    t.json('rates').nullable(); // { numberMonthlyUsd, inboundUsd, outboundUsd } (what we pay)
    t.json('facts').nullable(); // { numbers, outbound, inbound, sip, prepaid, reseller, api, subaccounts, kyc, billing }
    t.string('status', 12).notNullable().defaultTo('unknown'); // unknown | ok | down
    dt(t, 'checked_at').nullable();
    t.string('last_error', 300).nullable();
    t.text('notes').nullable();
  });

  await createTable(knex, 'voice_pool_numbers', (t) => {
    publicId(t);
    fk(t, 'provider_id', 'voice_providers', { onDelete: 'CASCADE' });
    t.string('e164', 20).notNullable().unique();
    t.string('country', 2).notNullable().defaultTo('NG');
    t.string('sip_username', 120).nullable(); // per-number login, when the provider gives one
    t.specificType('sip_password_enc', 'VARBINARY(1024)').nullable();
    t.string('status', 12).notNullable().defaultTo('available'); // available | assigned | retired
    fk(t, 'workspace_id', 'workspaces', { nullable: true, onDelete: 'SET NULL' });
    t.bigInteger('phone_number_id').unsigned().nullable();
    t.string('notes', 300).nullable();
    t.index(['status', 'country']);
  });

  await createTable(knex, 'voice_agents', (t) => {
    publicId(t);
    workspaceFk(t);
    t.unique(['workspace_id']);
    t.boolean('own_key').notNullable().defaultTo(false);
    t.specificType('api_key_enc', 'VARBINARY(1024)').nullable(); // the business's own ElevenLabs key
    t.string('agent_id', 80).nullable();
    t.string('tool_token', 48).notNullable().unique(); // path secret of our tool webhooks
    t.boolean('demo').notNullable().defaultTo(false);
    t.string('status', 12).notNullable().defaultTo('new'); // new | ready | failed
    t.string('last_error', 300).nullable();
    dt(t, 'synced_at').nullable();
    dt(t, 'conversations_synced_at').nullable();
  });

  await createTable(knex, 'voice_activations', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('mode', 12).notNullable(); // platform | own
    // awaiting_approval | running | active | failed | cancelled
    t.string('status', 20).notNullable().defaultTo('awaiting_approval');
    t.json('answers').nullable(); // what the business told us (no secrets)
    t.specificType('secrets_enc', 'VARBINARY(2048)').nullable(); // SIP password / ElevenLabs key until the line exists
    t.json('quote').nullable();
    t.json('steps').nullable();
    fk(t, 'approved_by', 'users', { nullable: true, onDelete: 'SET NULL' });
    dt(t, 'approved_at').nullable();
    fk(t, 'phone_number_id', 'phone_numbers', { nullable: true, onDelete: 'SET NULL' });
    t.string('error', 400).nullable();
  });

  await createTable(knex, 'voice_wallet_ledger', (t) => {
    workspaceFk(t);
    t.bigInteger('delta').notNullable(); // minor units of the wallet currency
    t.bigInteger('balance_after').notNullable();
    t.string('reason', 24).notNullable(); // topup | call | number | grant | refund | adjust
    fk(t, 'invoice_id', 'invoices', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'call_id', 'calls', { nullable: true, onDelete: 'SET NULL' });
    t.string('note', 200).nullable();
    t.index(['workspace_id', 'id']);
  });

  await createTable(
    knex,
    'voice_provider_logs',
    (t) => {
      t.bigIncrements('id');
      fk(t, 'provider_id', 'voice_providers', { nullable: true, onDelete: 'SET NULL' });
      fk(t, 'workspace_id', 'workspaces', { nullable: true, onDelete: 'SET NULL' });
      t.string('action', 40).notNullable();
      t.boolean('ok').notNullable();
      t.string('detail', 500).nullable();
      dt(t, 'created_at').notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
      t.index(['created_at']);
    },
    { timestamps: false, id: false },
  );

  await knex.schema.alterTable('workspaces', (t) => {
    t.bigInteger('voice_wallet').notNullable().defaultTo(0);
    t.string('voice_wallet_currency', 3).nullable();
  });
  await knex.raw(
    "ALTER TABLE phone_numbers MODIFY provider ENUM('twilio','telnyx','signals','voicebip','sip','demo') NOT NULL",
  );
  await knex.schema.alterTable('phone_numbers', (t) => {
    t.string('ai_engine', 12).notNullable().defaultTo('builtin'); // builtin | elevenlabs
    t.string('el_phone_id', 80).nullable();
    t.bigInteger('pool_number_id').unsigned().nullable();
    t.string('sip_provider', 40).nullable(); // voice_providers.key, or 'own'
    dt(t, 'paid_until').nullable(); // monthly number fee from the wallet
    t.boolean('paused').notNullable().defaultTo(false); // wallet empty: AI not answering
  });
  await knex.raw(
    "ALTER TABLE calls MODIFY engine ENUM('realtime','ivr','forward','voicemail','simulator','elevenlabs') NOT NULL",
  );
}

export async function down(knex) {
  await knex('calls').where({ engine: 'elevenlabs' }).delete();
  await knex.raw(
    "ALTER TABLE calls MODIFY engine ENUM('realtime','ivr','forward','voicemail','simulator') NOT NULL",
  );
  await knex('phone_numbers').where({ provider: 'sip' }).delete();
  await knex.schema.alterTable('phone_numbers', (t) => {
    for (const c of [
      'ai_engine',
      'el_phone_id',
      'pool_number_id',
      'sip_provider',
      'paid_until',
      'paused',
    ])
      t.dropColumn(c);
  });
  await knex.raw(
    "ALTER TABLE phone_numbers MODIFY provider ENUM('twilio','telnyx','signals','voicebip','demo') NOT NULL",
  );
  await knex.schema.alterTable('workspaces', (t) => {
    t.dropColumn('voice_wallet');
    t.dropColumn('voice_wallet_currency');
  });
  for (const t of [
    'voice_provider_logs',
    'voice_wallet_ledger',
    'voice_activations',
    'voice_agents',
    'voice_pool_numbers',
    'voice_providers',
  ])
    await knex.schema.dropTableIfExists(t);
}
