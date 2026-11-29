import { createTable, fk, publicId, dt } from '../schema.js';

export async function up(knex) {
  await createTable(knex, 'users', (t) => {
    publicId(t);
    t.string('email', 191).notNullable().unique();
    t.string('name', 120).notNullable();
    t.string('password_hash', 255).notNullable();
    dt(t, 'email_verified_at').nullable();
    t.enum('platform_role', ['owner', 'admin', 'support', 'finance']).nullable().index();
    t.enum('status', ['active', 'suspended', 'banned']).notNullable().defaultTo('active').index();
    t.string('locale', 16).notNullable().defaultTo('en');
    t.string('timezone', 64).nullable();
    t.string('avatar_url', 500).nullable();
    t.string('referral_code', 32).nullable().unique();
    dt(t, 'last_login_at').nullable();
    dt(t, 'deleted_at').nullable().index();
  });

  // express-session store (src/middleware/sessionStore.js)
  await knex.schema.createTable('sessions', (t) => {
    t.engine('InnoDB');
    t.charset('utf8mb4');
    t.string('sid', 128).primary();
    t.bigInteger('expires').unsigned().notNullable().index();
    t.text('data', 'mediumtext').notNullable();
  });

  // Device list for "manage sessions" (one row per login).
  await createTable(knex, 'user_sessions', (t) => {
    publicId(t);
    fk(t, 'user_id', 'users');
    t.string('sid', 128).notNullable().unique();
    t.string('ip', 64).nullable();
    t.string('user_agent', 500).nullable();
    t.bigInteger('impersonator_id').unsigned().nullable();
    dt(t, 'last_seen_at').nullable();
    dt(t, 'revoked_at').nullable();
  });

  for (const name of ['password_resets', 'email_verifications']) {
    await createTable(knex, name, (t) => {
      fk(t, 'user_id', 'users');
      t.specificType('token_hash', 'CHAR(64)').notNullable().unique();
      dt(t, 'expires_at').notNullable();
      dt(t, 'used_at').nullable();
    });
  }

  await createTable(knex, 'two_factor', (t) => {
    fk(t, 'user_id', 'users');
    t.unique(['user_id']);
    t.specificType('secret_enc', 'VARBINARY(255)').notNullable();
    t.json('recovery_codes').nullable();
    dt(t, 'enabled_at').nullable();
    t.integer('last_used_step').unsigned().nullable();
  });

  await createTable(
    knex,
    'login_history',
    (t) => {
      fk(t, 'user_id', 'users', { nullable: true, onDelete: 'SET NULL' });
      t.string('email', 191).nullable();
      t.string('ip', 64).nullable();
      t.string('user_agent', 500).nullable();
      t.boolean('success').notNullable();
      t.string('reason', 64).nullable();
      dt(t, 'created_at').notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)')).index();
    },
    { timestamps: false },
  );
}

export async function down(knex) {
  for (const t of [
    'login_history',
    'two_factor',
    'email_verifications',
    'password_resets',
    'user_sessions',
    'sessions',
    'users',
  ]) {
    await knex.schema.dropTableIfExists(t);
  }
}
