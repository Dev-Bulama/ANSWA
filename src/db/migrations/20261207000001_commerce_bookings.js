import { createTable, fk, publicId, dt, workspaceFk } from '../schema.js';

const money = (t, name, nullable = false) => {
  const c = t.bigInteger(name);
  return nullable ? c.nullable() : c.notNullable().defaultTo(0);
};
const currency = (t) => t.string('currency', 3).notNullable();

export async function up(knex) {
  // ---------------- catalogue ----------------
  await createTable(knex, 'product_categories', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('name', 120).notNullable();
    t.integer('sort').notNullable().defaultTo(0);
    t.unique(['workspace_id', 'name']);
  });
  await createTable(knex, 'products', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'category_id', 'product_categories', { nullable: true, onDelete: 'SET NULL' });
    t.string('name', 200).notNullable();
    t.string('slug', 220).notNullable();
    t.text('description').nullable();
    t.enum('kind', ['physical', 'digital', 'service', 'listing'])
      .notNullable()
      .defaultTo('physical');
    money(t, 'price');
    money(t, 'compare_at', true);
    currency(t);
    t.string('sku', 64).nullable();
    t.boolean('track_stock').notNullable().defaultTo(false);
    t.integer('stock').nullable();
    t.json('images').nullable(); // [{fileId?, url}]
    t.json('options').nullable(); // [{name:'Size', values:['S','M']}]
    t.json('attributes').nullable(); // free-form facts (bedrooms, location…)
    t.string('source_url', 1000).nullable();
    t.enum('status', ['active', 'draft', 'archived']).notNullable().defaultTo('active');
    dt(t, 'deleted_at').nullable();
    t.unique(['workspace_id', 'slug']);
    t.index(['workspace_id', 'status']);
  });
  await knex.raw('ALTER TABLE products ADD FULLTEXT INDEX products_ft (name, description, sku)');
  await createTable(knex, 'product_variants', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'product_id', 'products');
    t.string('name', 160).notNullable(); // "M / Red"
    t.json('values').nullable(); // {Size:'M', Colour:'Red'}
    t.string('sku', 64).nullable();
    money(t, 'price', true); // null = product price
    t.integer('stock').nullable();
    t.integer('sort').notNullable().defaultTo(0);
  });

  // ---------------- selling ----------------
  await createTable(knex, 'coupons', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('code', 40).notNullable();
    t.enum('type', ['percent', 'fixed', 'free_delivery']).notNullable();
    t.bigInteger('value').notNullable().defaultTo(0); // percent (0-100) or minor units
    money(t, 'min_order');
    t.integer('max_uses').nullable();
    t.integer('used').notNullable().defaultTo(0);
    dt(t, 'starts_at').nullable();
    dt(t, 'expires_at').nullable();
    t.boolean('active').notNullable().defaultTo(true);
    t.unique(['workspace_id', 'code']);
  });
  await createTable(knex, 'delivery_zones', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('name', 120).notNullable();
    money(t, 'fee');
    money(t, 'free_over', true);
    t.string('eta', 80).nullable(); // "Same day", "1–2 days"
    t.json('areas').nullable(); // keywords used to suggest the zone from an address
    t.integer('sort').notNullable().defaultTo(0);
    t.boolean('active').notNullable().defaultTo(true);
  });
  await createTable(knex, 'carts', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'conversation_id', 'conversations', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'contact_id', 'contacts', { nullable: true, onDelete: 'SET NULL' });
    t.string('token', 48).notNullable().unique(); // public checkout link
    t.string('channel', 16).nullable();
    t.json('items').notNullable(); // [{productId, variantId, qty}]
    t.string('coupon_code', 40).nullable();
    t.enum('status', ['open', 'ordered', 'abandoned']).notNullable().defaultTo('open');
    dt(t, 'last_activity_at').notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    dt(t, 'followed_up_at').nullable();
    t.index(['status', 'last_activity_at']);
  });
  await createTable(knex, 'orders', (t) => {
    publicId(t);
    workspaceFk(t);
    t.integer('number').unsigned().notNullable();
    t.string('token', 48).notNullable().unique(); // customer order-status link
    fk(t, 'contact_id', 'contacts', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'conversation_id', 'conversations', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'cart_id', 'carts', { nullable: true, onDelete: 'SET NULL' });
    t.string('channel', 16).nullable(); // widget, whatsapp, sms, shop, dashboard…
    t.enum('status', [
      'pending_payment',
      'paid',
      'processing',
      'ready',
      'out_for_delivery',
      'completed',
      'cancelled',
      'refunded',
    ])
      .notNullable()
      .defaultTo('pending_payment');
    t.enum('payment_status', ['unpaid', 'paid', 'refunded', 'failed', 'pay_on_delivery'])
      .notNullable()
      .defaultTo('unpaid');
    t.enum('fulfilment', ['delivery', 'pickup', 'none']).notNullable().defaultTo('delivery');
    fk(t, 'delivery_zone_id', 'delivery_zones', { nullable: true, onDelete: 'SET NULL' });
    t.string('customer_name', 160).nullable();
    t.string('customer_phone', 32).nullable();
    t.string('customer_email', 191).nullable();
    t.string('address', 500).nullable();
    t.string('note', 1000).nullable();
    money(t, 'subtotal');
    money(t, 'discount');
    money(t, 'delivery_fee');
    money(t, 'total');
    currency(t);
    t.string('coupon_code', 40).nullable();
    dt(t, 'paid_at').nullable();
    dt(t, 'completed_at').nullable();
    dt(t, 'cancelled_at').nullable();
    t.unique(['workspace_id', 'number']);
    t.index(['workspace_id', 'status']);
  });
  await createTable(knex, 'order_items', (t) => {
    workspaceFk(t);
    fk(t, 'order_id', 'orders');
    fk(t, 'product_id', 'products', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'variant_id', 'product_variants', { nullable: true, onDelete: 'SET NULL' });
    t.string('name', 300).notNullable();
    money(t, 'unit_price');
    t.integer('qty').notNullable();
    money(t, 'total');
  });
  await createTable(knex, 'order_events', (t) => {
    workspaceFk(t);
    fk(t, 'order_id', 'orders');
    t.string('type', 40).notNullable(); // created, paid, status, note, notified, refunded
    t.string('detail', 500).nullable();
    fk(t, 'user_id', 'users', { nullable: true, onDelete: 'SET NULL' });
  });
  await createTable(knex, 'restock_requests', (t) => {
    workspaceFk(t);
    fk(t, 'product_id', 'products');
    fk(t, 'variant_id', 'product_variants', { nullable: true, onDelete: 'CASCADE' });
    fk(t, 'contact_id', 'contacts');
    fk(t, 'conversation_id', 'conversations', { nullable: true, onDelete: 'SET NULL' });
    dt(t, 'notified_at').nullable();
    t.unique(['product_id', 'contact_id']);
  });
  await createTable(knex, 'product_inquiries', (t) => {
    workspaceFk(t);
    fk(t, 'conversation_id', 'conversations');
    fk(t, 'product_id', 'products');
    dt(t, 'followed_up_at').nullable();
    t.boolean('converted').notNullable().defaultTo(false);
    t.unique(['conversation_id', 'product_id']);
  });

  // ---------------- payments ----------------
  await createTable(knex, 'payment_accounts', (t) => {
    publicId(t);
    workspaceFk(t);
    t.enum('provider', ['paystack', 'flutterwave', 'stripe', 'demo']).notNullable();
    t.specificType('credentials_enc', 'VARBINARY(4096)').nullable();
    t.string('webhook_secret', 120).nullable(); // our per-account secret (Flutterwave hash, URL secret)
    t.string('external_id', 191).nullable(); // Stripe webhook endpoint id
    t.boolean('test_mode').notNullable().defaultTo(true);
    t.enum('status', ['active', 'error', 'disconnected']).notNullable().defaultTo('active');
    t.string('last_error', 500).nullable();
    t.boolean('is_default').notNullable().defaultTo(false);
    t.unique(['workspace_id', 'provider']);
  });
  await createTable(knex, 'payments', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'account_id', 'payment_accounts', { nullable: true, onDelete: 'SET NULL' });
    t.string('provider', 16).notNullable();
    t.string('reference', 100).notNullable().unique();
    t.enum('purpose', ['order', 'booking_deposit']).notNullable();
    fk(t, 'order_id', 'orders', { nullable: true, onDelete: 'SET NULL' });
    t.bigInteger('booking_id').unsigned().nullable().index();
    money(t, 'amount');
    currency(t);
    t.enum('status', ['pending', 'succeeded', 'failed', 'expired', 'refunded'])
      .notNullable()
      .defaultTo('pending');
    t.string('checkout_url', 1000).nullable();
    t.string('provider_ref', 191).nullable();
    t.json('raw').nullable();
    dt(t, 'paid_at').nullable();
  });
  await createTable(knex, 'payment_events', (t) => {
    t.string('provider', 16).notNullable();
    t.string('event_id', 191).notNullable();
    t.bigInteger('account_id').unsigned().nullable();
    t.json('payload').notNullable();
    dt(t, 'processed_at').nullable();
    t.unique(['provider', 'event_id']);
  });

  // ---------------- bookings ----------------
  await createTable(knex, 'staff', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'user_id', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.string('name', 120).notNullable();
    t.string('email', 191).nullable();
    t.string('color', 16).nullable();
    t.json('hours').nullable(); // {mon:[["09:00","17:00"]], …}; null = business hours
    t.boolean('active').notNullable().defaultTo(true);
  });
  await createTable(knex, 'services', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('name', 160).notNullable();
    t.string('slug', 180).notNullable();
    t.text('description').nullable();
    t.integer('duration_min').notNullable();
    t.integer('buffer_min').notNullable().defaultTo(0);
    money(t, 'price');
    money(t, 'deposit');
    currency(t);
    t.string('location', 200).nullable();
    t.enum('status', ['active', 'hidden', 'archived']).notNullable().defaultTo('active');
    t.integer('sort').notNullable().defaultTo(0);
    t.unique(['workspace_id', 'slug']);
  });
  await createTable(
    knex,
    'service_staff',
    (t) => {
      workspaceFk(t);
      fk(t, 'service_id', 'services');
      fk(t, 'staff_id', 'staff');
      t.primary(['service_id', 'staff_id']);
    },
    { id: false, timestamps: false },
  );
  await createTable(knex, 'time_off', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'staff_id', 'staff', { nullable: true, onDelete: 'CASCADE' }); // null = whole business (holiday)
    dt(t, 'starts_at').notNullable();
    dt(t, 'ends_at').notNullable();
    t.string('reason', 160).nullable();
    t.index(['workspace_id', 'starts_at']);
  });
  await createTable(knex, 'bookings', (t) => {
    publicId(t);
    workspaceFk(t);
    t.string('token', 48).notNullable().unique(); // customer manage link
    fk(t, 'service_id', 'services', { onDelete: 'RESTRICT' });
    fk(t, 'staff_id', 'staff', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'contact_id', 'contacts', { nullable: true, onDelete: 'SET NULL' });
    fk(t, 'conversation_id', 'conversations', { nullable: true, onDelete: 'SET NULL' });
    t.string('channel', 16).nullable();
    dt(t, 'starts_at').notNullable();
    dt(t, 'ends_at').notNullable();
    t.enum('status', [
      'pending_deposit',
      'confirmed',
      'cancelled',
      'completed',
      'no_show',
    ]).notNullable();
    money(t, 'price');
    money(t, 'deposit');
    currency(t);
    t.enum('deposit_status', ['none', 'unpaid', 'paid', 'refunded'])
      .notNullable()
      .defaultTo('none');
    t.string('customer_name', 160).nullable();
    t.string('customer_phone', 32).nullable();
    t.string('customer_email', 191).nullable();
    t.string('notes', 1000).nullable();
    dt(t, 'hold_expires_at').nullable();
    dt(t, 'reminded_24_at').nullable();
    dt(t, 'reminded_2_at').nullable();
    dt(t, 'cancelled_at').nullable();
    t.string('cancel_reason', 300).nullable();
    t.string('calendar_event_id', 191).nullable();
    t.integer('reschedules').notNullable().defaultTo(0);
    t.index(['workspace_id', 'starts_at']);
    t.index(['staff_id', 'starts_at']);
  });
  await createTable(knex, 'waitlist', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'service_id', 'services');
    fk(t, 'contact_id', 'contacts');
    fk(t, 'conversation_id', 'conversations', { nullable: true, onDelete: 'SET NULL' });
    t.date('date').notNullable();
    dt(t, 'notified_at').nullable();
    t.unique(['service_id', 'contact_id', 'date']);
  });
  await createTable(knex, 'calendar_connections', (t) => {
    publicId(t);
    workspaceFk(t);
    fk(t, 'staff_id', 'staff');
    t.enum('provider', ['google', 'demo']).notNullable();
    t.string('account_email', 191).nullable();
    t.string('calendar_id', 191).notNullable().defaultTo('primary');
    t.specificType('credentials_enc', 'VARBINARY(4096)').nullable();
    t.string('sync_token', 500).nullable();
    dt(t, 'last_synced_at').nullable();
    t.string('last_error', 500).nullable();
    t.unique(['staff_id', 'provider']);
  });
  await createTable(knex, 'calendar_busy', (t) => {
    workspaceFk(t);
    fk(t, 'staff_id', 'staff');
    dt(t, 'starts_at').notNullable();
    dt(t, 'ends_at').notNullable();
    t.index(['staff_id', 'starts_at']);
  });
  await knex.schema.alterTable('payments', (t) => {
    t.foreign('booking_id').references('id').inTable('bookings').onDelete('SET NULL');
  });
}

export async function down(knex) {
  await knex.schema.alterTable('payments', (t) => t.dropForeign('booking_id'));
  for (const t of [
    'calendar_busy',
    'calendar_connections',
    'waitlist',
    'bookings',
    'time_off',
    'service_staff',
    'services',
    'staff',
    'payment_events',
    'payments',
    'payment_accounts',
    'product_inquiries',
    'restock_requests',
    'order_events',
    'order_items',
    'orders',
    'carts',
    'delivery_zones',
    'coupons',
    'product_variants',
    'products',
    'product_categories',
  ])
    await knex.schema.dropTableIfExists(t);
}
