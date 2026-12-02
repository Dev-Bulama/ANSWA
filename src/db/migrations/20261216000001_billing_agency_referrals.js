/** Phase 10: subscriptions, payment methods, invoices, coupons, add-ons, credits, agency, referrals (D-071..D-074). */
import { createTable, fk, publicId, dt, workspaceFk } from '../schema.js';

// Money: BIGINT minor units + ISO currency (same as the commerce tables).
const money = (t, name) => t.bigInteger(name).notNullable().defaultTo(0);
const currency = (t) => t.string('currency', 3).notNullable();

export async function up(knex) {
  // ---------------- subscriptions ----------------
  await createTable(knex, 'payment_methods', (t) => {
    publicId(t);
    workspaceFk(t);
    t.enum('gateway', ['paystack', 'flutterwave', 'stripe', 'demo']).notNullable();
    t.string('kind', 16).notNullable().defaultTo('card');
    // Encrypted JSON: Paystack authorization_code, Flutterwave token, Stripe payment_method id.
    t.specificType('token_enc', 'VARBINARY(2048)').nullable();
    t.string('customer_ref', 191).nullable(); // Stripe customer id
    t.string('email', 191).nullable(); // Flutterwave/Paystack tokens are tied to the email
    t.string('brand', 32).nullable();
    t.string('last4', 4).nullable();
    t.integer('exp_month').nullable();
    t.integer('exp_year').nullable();
    t.boolean('reusable').notNullable().defaultTo(true);
    t.boolean('is_default').notNullable().defaultTo(false);
    t.enum('status', ['active', 'removed']).notNullable().defaultTo('active');
  });
  await createTable(knex, 'billing_coupons', (t) => {
    publicId(t);
    t.string('code', 40).notNullable().unique();
    t.string('name', 120).notNullable();
    t.integer('percent_off').nullable();
    t.json('amount_off').nullable(); // { NGN: minor, USD: minor }
    t.enum('duration', ['once', 'repeating', 'forever']).notNullable().defaultTo('once');
    t.integer('duration_months').nullable();
    t.json('plan_codes').nullable(); // null = every paid plan
    t.integer('max_redemptions').nullable();
    t.integer('redemptions').notNullable().defaultTo(0);
    dt(t, 'expires_at').nullable();
    t.boolean('active').notNullable().defaultTo(true);
    t.boolean('is_retention').notNullable().defaultTo(false);
  });
  await createTable(knex, 'subscriptions', (t) => {
    publicId(t);
    fk(t, 'workspace_id', 'workspaces');
    t.unique(['workspace_id']);
    fk(t, 'plan_id', 'plans', { onDelete: 'RESTRICT' });
    t.enum('interval', ['monthly', 'yearly']).notNullable().defaultTo('monthly');
    currency(t);
    t.enum('status', ['free', 'trialing', 'active', 'past_due', 'canceled', 'agency'])
      .notNullable()
      .defaultTo('free')
      .index();
    dt(t, 'current_period_start').nullable();
    dt(t, 'current_period_end').nullable().index();
    dt(t, 'trial_end').nullable();
    t.boolean('cancel_at_period_end').notNullable().defaultTo(false);
    dt(t, 'canceled_at').nullable();
    t.string('cancel_reason', 40).nullable();
    t.string('cancel_feedback', 1000).nullable();
    fk(t, 'pending_plan_id', 'plans', { nullable: true, onDelete: 'SET NULL' });
    t.enum('pending_interval', ['monthly', 'yearly']).nullable();
    fk(t, 'payment_method_id', 'payment_methods', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'coupon_id', 'billing_coupons', { nullable: true, onDelete: 'SET NULL' });
    t.integer('coupon_periods_left').nullable(); // null = forever
    t.integer('dunning_attempts').notNullable().defaultTo(0);
    dt(t, 'next_attempt_at').nullable().index();
    dt(t, 'grace_until').nullable();
    t.boolean('allow_overage').notNullable().defaultTo(false);
  });
  await createTable(knex, 'coupon_redemptions', (t) => {
    fk(t, 'coupon_id', 'billing_coupons');
    workspaceFk(t);
    t.unique(['coupon_id', 'workspace_id']);
  });
  await createTable(knex, 'invoices', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('number', 32).notNullable().unique();
    t.enum('status', ['draft', 'open', 'paid', 'void', 'uncollectible'])
      .notNullable()
      .defaultTo('open');
    t.enum('kind', ['subscription', 'renewal', 'change', 'addon', 'topup', 'agency'])
      .notNullable()
      .defaultTo('subscription');
    currency(t);
    money(t, 'subtotal');
    money(t, 'discount');
    money(t, 'tax');
    money(t, 'total');
    money(t, 'amount_paid');
    t.json('lines').notNullable(); // [{ description, quantity, unitAmount, amount, kind, meta }]
    t.json('customer').nullable(); // billing details snapshot
    t.json('seller').nullable(); // platform legal details snapshot
    t.json('meta').nullable(); // what to do when paid (plan change, add-on, top-up…)
    dt(t, 'period_start').nullable();
    dt(t, 'period_end').nullable();
    dt(t, 'due_at').nullable();
    dt(t, 'paid_at').nullable();
    t.string('pay_token', 32).notNullable().unique();
    t.integer('attempts').notNullable().defaultTo(0);
    t.string('last_error', 300).nullable();
    t.index(['workspace_id', 'status']);
  });
  await createTable(knex, 'billing_payments', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'invoice_id', 'invoices');
    t.enum('gateway', ['paystack', 'flutterwave', 'stripe', 'demo']).notNullable();
    t.string('reference', 100).notNullable().unique();
    t.enum('method', ['checkout', 'saved']).notNullable();
    t.enum('status', ['pending', 'succeeded', 'failed', 'requires_action'])
      .notNullable()
      .defaultTo('pending');
    money(t, 'amount');
    currency(t);
    t.string('checkout_url', 1000).nullable();
    t.string('provider_ref', 191).nullable();
    t.string('failure', 300).nullable();
    t.json('raw').nullable();
    dt(t, 'paid_at').nullable();
  });
  await createTable(knex, 'billing_events', (t) => {
    t.string('gateway', 16).notNullable();
    t.string('event_id', 191).notNullable();
    t.unique(['gateway', 'event_id']);
  });

  // ---------------- add-ons and credits ----------------
  await createTable(knex, 'workspace_addons', (t) => {
    workspaceFk(t);
    t.string('addon_key', 40).notNullable(); // extra_seat, extra_number (recurring)
    t.integer('quantity').notNullable().defaultTo(0);
    t.unique(['workspace_id', 'addon_key']);
  });
  await createTable(knex, 'credit_grants', (t) => {
    workspaceFk(t);
    t.string('metric', 32).notNullable(); // ai_messages, voice_minutes, image_credits
    t.integer('amount').notNullable();
    t.string('period', 7).notNullable(); // YYYY-MM the credits apply to
    t.enum('source', ['topup', 'admin', 'referral', 'retention']).notNullable();
    t.string('note', 200).nullable();
    fk(t, 'invoice_id', 'invoices', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'granted_by', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.index(['workspace_id', 'period']);
  });

  // ---------------- agency ----------------
  await knex.schema.alterTable('agencies', (t) => {
    t.bigInteger('billing_workspace_id').unsigned().nullable();
    t.foreign('billing_workspace_id').references('workspaces.id').onDelete('SET NULL');
    t.string('domain_token', 40).nullable();
    t.enum('domain_status', ['none', 'pending', 'verified', 'failed'])
      .notNullable()
      .defaultTo('none');
    dt(t, 'domain_checked_at').nullable();
    t.specificType('smtp_enc', 'VARBINARY(2048)').nullable();
    t.boolean('hide_platform_branding').notNullable().defaultTo(true);
  });

  // ---------------- referrals ----------------
  // users.referral_code exists since Phase 1.
  await createTable(knex, 'referrals', (t) => {
    fk(t, 'referrer_user_id', 'users');
    fk(t, 'workspace_id', 'workspaces');
    t.unique(['workspace_id']);
    t.enum('status', ['signed_up', 'converted']).notNullable().defaultTo('signed_up');
    dt(t, 'converted_at').nullable();
  });
  await createTable(knex, 'payouts', (t) => {
    publicId(t);
    fk(t, 'user_id', 'users');
    money(t, 'amount');
    currency(t);
    t.specificType('details_enc', 'VARBINARY(2048)').nullable(); // bank name, account number, name
    t.enum('status', ['requested', 'approved', 'paid', 'rejected'])
      .notNullable()
      .defaultTo('requested');
    t.string('admin_note', 300).nullable();
    fk(t, 'processed_by', 'users', { nullable: true, onDelete: 'SET NULL' });
    dt(t, 'processed_at').nullable();
  });
  await createTable(knex, 'referral_commissions', (t) => {
    fk(t, 'referral_id', 'referrals');
    fk(t, 'user_id', 'users');
    fk(t, 'invoice_id', 'invoices');
    t.unique(['invoice_id']);
    money(t, 'amount');
    currency(t);
    t.enum('status', ['pending', 'available', 'paid', 'void']).notNullable().defaultTo('pending');
    dt(t, 'available_at').notNullable();
    fk(t, 'payout_id', 'payouts', { nullable: true, onDelete: 'SET NULL' });
  });
}

export async function down(knex) {
  for (const t of [
    'referral_commissions',
    'payouts',
    'referrals',
    'credit_grants',
    'workspace_addons',
    'billing_events',
    'billing_payments',
    'invoices',
    'coupon_redemptions',
    'subscriptions',
    'billing_coupons',
    'payment_methods',
  ])
    await knex.schema.dropTableIfExists(t);
  await knex.schema.alterTable('agencies', (t) => {
    t.dropForeign(['billing_workspace_id']);
    t.dropColumn('billing_workspace_id');
    t.dropColumn('domain_token');
    t.dropColumn('domain_status');
    t.dropColumn('domain_checked_at');
    t.dropColumn('smtp_enc');
    t.dropColumn('hide_platform_branding');
  });
}
