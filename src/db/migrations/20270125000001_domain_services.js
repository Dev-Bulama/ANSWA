/**
 * Domains & Hosting (D-116): businesses buy domains and hosting that the platform resells from its
 * registrar account (ResellerClub). One row per domain registration or hosting order; the money is
 * collected through a normal platform invoice (`invoices.kind = 'domain'`) before anything is bought.
 */
import { createTable, dt, fk, publicId, workspaceFk } from '../schema.js';

const KINDS = ['subscription', 'renewal', 'change', 'addon', 'topup', 'agency'];
const kindEnum = (list) =>
  `ALTER TABLE invoices MODIFY kind ENUM(${list.map((k) => `'${k}'`).join(',')}) NOT NULL DEFAULT 'subscription'`;

export async function up(knex) {
  await knex.raw(kindEnum([...KINDS, 'domain']));
  await createTable(knex, 'domain_services', (t) => {
    publicId(t);
    workspaceFk(t);
    t.enum('kind', ['domain', 'hosting']).notNullable();
    t.string('domain', 253).notNullable();
    t.string('tld', 63).nullable();
    t.string('plan', 40).nullable(); // hosting plan key (admin catalogue)
    t.integer('term').notNullable().defaultTo(1); // years for domains, months for hosting
    t.enum('status', [
      'pending_payment', // invoice open
      'paid', // queued to buy
      'provisioning',
      'waiting_funds', // registrar balance too low: retried after the admin tops up
      'active',
      'failed',
      'expired',
      'cancelled',
    ])
      .notNullable()
      .defaultTo('pending_payment');
    t.string('provider', 24).notNullable(); // resellerclub | demo
    t.string('provider_order_id', 64).nullable();
    t.string('provider_customer_id', 64).nullable();
    fk(t, 'invoice_id', 'invoices', { nullable: true, onDelete: 'SET NULL' });
    t.bigInteger('price').notNullable().defaultTo(0); // what the business paid (minor units)
    t.bigInteger('renew_price').notNullable().defaultTo(0);
    t.string('currency', 3).notNullable();
    t.boolean('auto_renew').notNullable().defaultTo(true);
    t.json('nameservers').nullable();
    t.json('details').nullable(); // hosting: control panel URL, IP, username; anything the provider returns
    t.string('last_error', 500).nullable();
    t.integer('attempts').notNullable().defaultTo(0);
    dt(t, 'next_attempt_at').nullable();
    dt(t, 'activated_at').nullable();
    dt(t, 'expires_at').nullable();
    dt(t, 'renewal_invoiced_at').nullable();
    t.index(['status', 'next_attempt_at']);
    t.index(['workspace_id', 'domain']);
    t.index(['expires_at']);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('domain_services');
  await knex.raw("DELETE FROM invoices WHERE kind = 'domain'");
  await knex.raw(kindEnum(KINDS));
}
