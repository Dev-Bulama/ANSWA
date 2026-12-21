/** D-177: businesses can connect PayPal as a payment gateway. */
export async function up(knex) {
  await knex.raw(
    "ALTER TABLE payment_accounts MODIFY provider ENUM('paystack','flutterwave','stripe','paypal','demo') NOT NULL",
  );
}

export async function down(knex) {
  await knex('payment_accounts').where({ provider: 'paypal' }).delete();
  await knex.raw(
    "ALTER TABLE payment_accounts MODIFY provider ENUM('paystack','flutterwave','stripe','demo') NOT NULL",
  );
}
