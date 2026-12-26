/**
 * Stripe Checkout (USD and 100+ currencies). The business's own secret key.
 * We create the webhook endpoint for them via the API and keep its signing
 * secret, so there's nothing to copy. Stripe-Signature: t=…,v1=hex
 * HMAC-SHA256(secret, `${t}.${raw}`), 5-minute tolerance.
 */
import crypto from 'node:crypto';
import { providerFetch, formBody } from '../http.js';
import { safeEqual } from './util.js';
import { isPlaceholderEmail } from '../../lib/checkoutEmail.js';

const TOLERANCE_S = 300;

export function stripeSignature(secret, raw, t) {
  return crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
}

export function verifyStripeSignature(raw, header, secret, now = Date.now()) {
  if (!secret || !header) return false;
  const parts = Object.fromEntries(
    String(header)
      .split(',')
      .map((kv) => kv.split('='))
      .filter((x) => x.length === 2)
      .map(([k, v]) => [k.trim(), v.trim()]),
  );
  const t = Number(parts.t);
  if (!t || Math.abs(now / 1000 - t) > TOLERANCE_S) return false;
  const expected = stripeSignature(secret, raw, t);
  return String(header)
    .split(',')
    .filter((kv) => kv.trim().startsWith('v1='))
    .some((kv) => safeEqual(kv.trim().slice(3), expected));
}

export function parseStripeEvent(body) {
  const o = body?.data?.object ?? {};
  const reference = o.client_reference_id ?? o.metadata?.reference;
  if (!reference) return [];
  let status = null;
  if (body.type === 'checkout.session.completed' && o.payment_status === 'paid')
    status = 'succeeded';
  else if (body.type === 'checkout.session.async_payment_succeeded') status = 'succeeded';
  else if (body.type === 'checkout.session.async_payment_failed') status = 'failed';
  else if (body.type === 'checkout.session.expired') status = 'expired';
  if (!status) return [];
  return [
    {
      eventId: body.id,
      reference,
      status,
      amount: Number(o.amount_total),
      currency: String(o.currency ?? '').toUpperCase(),
      providerRef: o.id ?? null,
    },
  ];
}

export function stripeDriver(creds, cfg) {
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const headers = {
    authorization: `Bearer ${creds.secretKey}`,
    'content-type': 'application/x-www-form-urlencoded',
  };
  return {
    provider: 'stripe',
    async createCheckout(p) {
      const body = {
        mode: 'payment',
        success_url: p.returnUrl,
        cancel_url: p.cancelUrl ?? p.returnUrl,
        client_reference_id: p.reference,
        'line_items[0][quantity]': 1,
        'line_items[0][price_data][currency]': p.currency.toLowerCase(),
        'line_items[0][price_data][unit_amount]': p.amount,
        'line_items[0][price_data][product_data][name]': p.description.slice(0, 250),
        'metadata[reference]': p.reference,
        'payment_intent_data[metadata][reference]': p.reference,
      };
      if (!isPlaceholderEmail(p.email)) body.customer_email = p.email;
      const { json } = await providerFetch(`${base}/checkout/sessions`, {
        method: 'POST',
        headers,
        body: formBody(body),
      });
      return { url: json?.url, providerRef: json?.id ?? null };
    },
    verifySignature: (raw, headersIn) =>
      verifyStripeSignature(raw, headersIn['stripe-signature'], creds.webhookSecret),
    parse: parseStripeEvent,
    async verify(payment) {
      if (!payment.provider_ref) return { status: 'pending' };
      const { json } = await providerFetch(
        `${base}/checkout/sessions/${encodeURIComponent(payment.provider_ref)}`,
        { headers },
      );
      return {
        status:
          json?.payment_status === 'paid'
            ? 'succeeded'
            : json?.status === 'expired'
              ? 'expired'
              : 'pending',
        amount: Number(json?.amount_total),
        currency: String(json?.currency ?? '').toUpperCase(),
        reference: json?.client_reference_id ?? json?.metadata?.reference ?? undefined,
        test: json?.livemode === false,
      };
    },
    /** Create the webhook endpoint in the business's Stripe account; returns its signing secret. */
    async setupWebhook(url) {
      const { json } = await providerFetch(`${base}/webhook_endpoints`, {
        method: 'POST',
        headers,
        body: formBody({
          url,
          'enabled_events[0]': 'checkout.session.completed',
          'enabled_events[1]': 'checkout.session.expired',
          'enabled_events[2]': 'checkout.session.async_payment_succeeded',
          'enabled_events[3]': 'checkout.session.async_payment_failed',
          description: 'Orders and booking deposits',
        }),
      });
      return { id: json?.id, secret: json?.secret };
    },
    async deleteWebhook(id) {
      await providerFetch(`${base}/webhook_endpoints/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers,
      }).catch(() => {});
    },
    async check() {
      await providerFetch(`${base}/balance`, { headers });
      return {
        ok: true,
        testMode:
          String(creds.secretKey).startsWith('sk_test_') ||
          String(creds.secretKey).startsWith('rk_test_'),
      };
    },
  };
}
