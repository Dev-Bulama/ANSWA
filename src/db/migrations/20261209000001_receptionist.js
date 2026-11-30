import { createTable, fk, publicId, dt, workspaceFk } from '../schema.js';

export async function up(knex) {
  // Numbers we bought for a workspace (or a business number forwarded to one of ours).
  await createTable(knex, 'phone_numbers', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'voice_channel_id', 'channels', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'sms_channel_id', 'channels', { nullable: true, onDelete: 'SET NULL' });
    t.string('e164', 20).notNullable().unique();
    t.enum('provider', ['twilio', 'demo']).notNullable();
    t.string('provider_sid', 64).nullable();
    t.enum('type', ['local', 'toll_free', 'mobile']).notNullable().defaultTo('local');
    t.string('country', 2).notNullable();
    t.string('locality', 80).nullable();
    t.json('capabilities').nullable(); // {voice, sms, mms}
    t.bigInteger('monthly_price').notNullable().defaultTo(0); // what the business pays (minor units, USD)
    t.bigInteger('cost_price').notNullable().defaultTo(0); // what we pay the provider
    t.string('currency', 3).notNullable().defaultTo('USD');
    t.string('forwarded_from', 20).nullable(); // business's own number forwarding here
    t.enum('status', ['active', 'releasing', 'released']).notNullable().defaultTo('active');
    dt(t, 'released_at').nullable();
  });

  await createTable(knex, 'calls', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'phone_number_id', 'phone_numbers', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'contact_id', 'contacts', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'conversation_id', 'conversations', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'booking_id', 'bookings', { nullable: true, onDelete: 'SET NULL' });
    t.enum('direction', ['inbound', 'outbound']).notNullable();
    t.string('from_number', 32).notNullable();
    t.string('to_number', 32).notNullable();
    t.string('provider_sid', 64).nullable().unique();
    t.enum('engine', ['realtime', 'ivr', 'forward', 'voicemail', 'simulator']).notNullable();
    t.enum('status', ['ringing', 'in_progress', 'completed', 'missed', 'failed'])
      .notNullable()
      .defaultTo('ringing');
    // What happened, for analytics: answered by AI, booked, transferred, voicemail, missed, spam…
    t.enum('outcome', [
      'answered',
      'booked',
      'transferred',
      'voicemail',
      'missed',
      'spam',
      'abandoned',
    ]).nullable();
    t.boolean('after_hours').notNullable().defaultTo(false);
    dt(t, 'started_at').notNullable();
    dt(t, 'answered_at').nullable();
    dt(t, 'ended_at').nullable();
    t.integer('duration_s').notNullable().defaultTo(0);
    fk(t, 'recording_file_id', 'files', { nullable: true, onDelete: 'SET NULL' });
    t.string('recording_sid', 64).nullable();
    t.integer('recording_s').nullable();
    t.json('transcript').nullable(); // [{role:'caller'|'ai'|'system', text, at}]
    t.json('state').nullable(); // IVR turn state (booking offer, captured fields)
    t.json('captured').nullable(); // {name, reason, address, urgency, email}
    t.text('summary').nullable();
    t.enum('sentiment', ['positive', 'neutral', 'negative']).nullable();
    t.integer('lead_score').nullable();
    t.string('next_step', 300).nullable();
    t.enum('urgency', ['low', 'normal', 'high']).nullable();
    t.string('transferred_to', 32).nullable();
    dt(t, 'text_back_at').nullable();
    dt(t, 'analyzed_at').nullable();
    dt(t, 'alerted_at').nullable();
    t.integer('cost_micros').notNullable().defaultTo(0);
    t.index(['workspace_id', 'started_at']);
  });

  // Speed-to-lead: where leads come from, and every submission with how fast we replied.
  await createTable(knex, 'lead_sources', (t) => {
    publicId(t);
    workspaceFk(t);
    t.enum('type', ['form', 'webhook', 'facebook', 'google']).notNullable();
    t.string('name', 120).notNullable();
    t.string('token', 48).notNullable().unique(); // public form/webhook path secret
    t.specificType('credentials_enc', 'VARBINARY(4096)').nullable(); // FB page token, Google key
    t.string('external_id', 64).nullable(); // Facebook page id
    t.json('config').nullable(); // {respond: ['sms','call'], message, consentText, fields}
    t.boolean('active').notNullable().defaultTo(true);
    t.index(['type', 'external_id']);
  });
  await createTable(knex, 'lead_submissions', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'source_id', 'lead_sources');
    fk(t, 'contact_id', 'contacts', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'call_id', 'calls', { nullable: true, onDelete: 'SET NULL' });
    t.string('external_id', 128).nullable(); // FB leadgen id / Google lead id (dedupe)
    t.json('payload').notNullable();
    t.boolean('is_test').notNullable().defaultTo(false);
    t.enum('status', ['received', 'contacted', 'scheduled', 'blocked', 'failed'])
      .notNullable()
      .defaultTo('received');
    t.string('status_detail', 300).nullable();
    t.string('channel', 16).nullable(); // sms, whatsapp, call
    dt(t, 'contact_at').nullable(); // when we will / did reach out
    t.integer('response_ms').nullable();
    t.unique(['source_id', 'external_id']);
  });

  // Do-not-contact list (per workspace): phone numbers or emails never to message or call.
  await createTable(knex, 'dnc_entries', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('value', 191).notNullable(); // E.164 or lowercased email
    t.enum('kind', ['phone', 'email']).notNullable();
    t.string('reason', 160).nullable();
    t.string('source', 40).notNullable().defaultTo('manual');
    t.unique(['workspace_id', 'value']);
  });
}

export async function down(knex) {
  for (const t of ['dnc_entries', 'lead_submissions', 'lead_sources', 'calls', 'phone_numbers'])
    await knex.schema.dropTableIfExists(t);
}
