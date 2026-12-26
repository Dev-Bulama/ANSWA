/**
 * Platform billing gateways: the platform's own Paystack / Flutterwave / Stripe accounts charging
 * workspaces for their subscription (D-071). Every driver:
 *   checkout({ reference, amount, currency, email, description, returnUrl }) → { url, providerRef }
 *     (a hosted payment page that also saves the card for renewals)
 *   verify(payment) → { status, amount, currency, method? }   (method = the saved card, if any)
 *   chargeSaved({ method, token, amount, currency, email, reference, description, returnUrl })
 *     → { status: succeeded|pending|failed|requires_action, providerRef, failure?, actionUrl? }
 *   verifySignature(raw, headers), parse(body) → [{ eventId, reference, status, providerRef }]
 *   check() → { ok, testMode }
 * Amounts are always minor units here; drivers convert where a provider wants major units.
 */
import { providerFetch, formBody } from '../http.js';
import { getSetting, getSecret } from '../../modules/platform/settings.service.js';
import { verifyPaystackSignature } from '../payments/paystack.js';
import { verifyFlutterwaveSignature } from '../payments/flutterwave.js';
import { verifyStripeSignature } from '../payments/stripe.js';
import { toMajor } from '../payments/util.js';
import { AppError } from '../../lib/errors.js';
import { demoMoneyAllowed } from '../../lib/demoMoney.js';

let override = null;
export function setBillingDriverFactory(fn) {
  override = fn;
}

export const GATEWAYS = ['paystack', 'flutterwave', 'stripe'];

/** Which gateways have credentials saved (Admin → Billing). */
export async function configuredGateways() {
  const out = [];
  for (const g of GATEWAYS) if (await getSecret(`billing.${g}.secretKey`)) out.push(g);
  return out;
}

export async function billingDriver(gateway) {
  if (override) return override(gateway);
  const cfg = await getSetting('billing');
  const secretKey = await getSecret(`billing.${gateway}.secretKey`);
  if (gateway === 'demo' || !secretKey) return demoBillingDriver();
  if (gateway === 'paystack') return paystackBilling({ secretKey }, cfg.paystack);
  if (gateway === 'flutterwave')
    return flutterwaveBilling(
      { secretKey, webhookHash: await getSecret('billing.flutterwave.webhookHash') },
      cfg.flutterwave,
    );
  if (gateway === 'stripe')
    return stripeBilling(
      { secretKey, webhookSecret: await getSecret('billing.stripe.webhookSecret') },
      cfg.stripe,
    );
  return demoBillingDriver();
}

// ---------------------------------------------------------------- Paystack
/**
 * NOTE (D-071): paystack.com's docs could not be read from the build environment (bot challenge),
 * so the saved-card calls below follow Paystack's long-standing public API — verify against
 * https://paystack.com/docs/payments/recurring-charges/ before going live:
 *   after the first charge, GET /transaction/verify/:reference → data.authorization
 *   { authorization_code, reusable, last4, exp_month, exp_year, brand|card_type };
 *   renewals: POST /transaction/charge_authorization { email, amount, authorization_code,
 *   reference, currency } → data.status 'success' | 'failed'; webhook `charge.success`.
 */
export function paystackBilling(creds, cfg) {
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const headers = {
    authorization: `Bearer ${creds.secretKey}`,
    'content-type': 'application/json',
  };
  const method = (d) => {
    const a = d?.authorization;
    if (!a?.authorization_code) return null;
    return {
      token: a.authorization_code,
      email: d.customer?.email ?? null,
      brand: a.brand ?? a.card_type ?? null,
      last4: a.last4 ?? null,
      expMonth: Number(a.exp_month) || null,
      expYear: Number(a.exp_year) || null,
      reusable: Boolean(a.reusable),
      kind: a.channel === 'card' || !a.channel ? 'card' : a.channel,
    };
  };
  return {
    gateway: 'paystack',
    async checkout(p) {
      const { json } = await providerFetch(`${base}/transaction/initialize`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          email: p.email,
          amount: p.amount,
          currency: p.currency,
          reference: p.reference,
          callback_url: p.returnUrl,
          metadata: { purpose: 'subscription', description: p.description },
        }),
      });
      return { url: json?.data?.authorization_url, providerRef: json?.data?.access_code ?? null };
    },
    async verify(payment) {
      const { json } = await providerFetch(
        `${base}/transaction/verify/${encodeURIComponent(payment.reference)}`,
        { headers },
      );
      const d = json?.data ?? {};
      return {
        status: d.status === 'success' ? 'succeeded' : d.status === 'failed' ? 'failed' : 'pending',
        amount: Number(d.amount),
        currency: d.currency,
        reference: d.reference,
        method: d.status === 'success' ? method(d) : null,
      };
    },
    async chargeSaved(p) {
      try {
        const { json } = await providerFetch(`${base}/transaction/charge_authorization`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            email: p.email,
            amount: p.amount,
            currency: p.currency,
            authorization_code: p.token,
            reference: p.reference,
            metadata: { purpose: 'renewal', description: p.description },
          }),
        });
        const d = json?.data ?? {};
        if (d.status === 'success') return { status: 'succeeded', providerRef: String(d.id ?? '') };
        if (d.status === 'failed')
          return { status: 'failed', failure: d.gateway_response ?? 'Card declined' };
        return { status: 'pending', providerRef: String(d.id ?? '') };
      } catch (err) {
        return { status: 'failed', failure: err.message };
      }
    },
    verifySignature: (raw, h) =>
      verifyPaystackSignature(raw, h['x-paystack-signature'], creds.secretKey),
    parse(body) {
      const d = body?.data ?? {};
      if (!d.reference) return [];
      const status =
        body.event === 'charge.success'
          ? 'succeeded'
          : body.event === 'charge.failed'
            ? 'failed'
            : null;
      return status
        ? [{ eventId: `${body.event}:${d.id ?? d.reference}`, reference: d.reference, status }]
        : [];
    },
    async check() {
      await providerFetch(`${base}/balance`, { headers });
      return { ok: true, testMode: String(creds.secretKey).startsWith('sk_test_') };
    },
  };
}

// ---------------------------------------------------------------- Flutterwave
/**
 * Card tokenization (developer.flutterwave.com/docs/recurring-payments/card-tokenization):
 * verify → data.card.token (valid one year, tied to the email); renewals POST /tokenized-charges
 * { token, currency, country, amount (major units), email, tx_ref, narration, redirect_url }.
 * By default the bank asks the customer to authenticate (3DS): the response is status "pending"
 * with data.meta.authorization.redirect, so we send them that link. NOAUTH needs Flutterwave approval.
 */
export function flutterwaveBilling(creds, cfg) {
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const headers = {
    authorization: `Bearer ${creds.secretKey}`,
    'content-type': 'application/json',
  };
  const status = (s) =>
    String(s ?? '').toLowerCase() === 'successful'
      ? 'succeeded'
      : String(s ?? '').toLowerCase() === 'failed'
        ? 'failed'
        : 'pending';
  return {
    gateway: 'flutterwave',
    async checkout(p) {
      const { json } = await providerFetch(`${base}/payments`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          tx_ref: p.reference,
          amount: toMajor(p.amount),
          currency: p.currency,
          redirect_url: p.returnUrl,
          payment_options: 'card',
          customer: { email: p.email, name: p.name ?? undefined },
          customizations: { title: p.brand, description: p.description },
        }),
      });
      return { url: json?.data?.link, providerRef: null };
    },
    async verify(payment) {
      const { json } = await providerFetch(
        `${base}/transactions/verify_by_reference?tx_ref=${encodeURIComponent(payment.reference)}`,
        { headers },
      );
      const d = json?.data ?? {};
      const [mm, yy] = String(d.card?.expiry ?? '').split('/');
      return {
        status: status(d.status),
        amount: Math.round(Number(d.amount) * 100),
        currency: d.currency,
        method:
          status(d.status) === 'succeeded' && d.card?.token
            ? {
                token: d.card.token,
                email: d.customer?.email ?? null,
                brand: d.card.type ?? null,
                last4: d.card.last_4digits ?? null,
                expMonth: Number(mm) || null,
                expYear: yy ? 2000 + Number(yy) : null,
                reusable: true,
                kind: 'card',
              }
            : null,
      };
    },
    async chargeSaved(p) {
      try {
        const { json } = await providerFetch(`${base}/tokenized-charges`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            token: p.token,
            currency: p.currency,
            country: p.country ?? 'NG',
            amount: toMajor(p.amount),
            email: p.email,
            tx_ref: p.reference,
            narration: p.description,
            redirect_url: p.returnUrl,
          }),
        });
        const d = json?.data ?? {};
        const redirect = d.meta?.authorization?.redirect;
        if (status(d.status) === 'succeeded')
          return { status: 'succeeded', providerRef: String(d.id) };
        if (redirect)
          return {
            status: 'requires_action',
            actionUrl: redirect,
            providerRef: String(d.id ?? ''),
          };
        if (status(d.status) === 'failed')
          return { status: 'failed', failure: d.processor_response ?? 'Card declined' };
        return { status: 'pending', providerRef: String(d.id ?? '') };
      } catch (err) {
        return { status: 'failed', failure: err.message };
      }
    },
    verifySignature: (raw, h) => verifyFlutterwaveSignature(raw, h, creds.webhookHash),
    parse(body) {
      const d = body?.data ?? {};
      const ref = d.tx_ref ?? d.txRef;
      const s = status(d.status);
      if (!ref || s === 'pending') return [];
      return [
        { eventId: `${body.event ?? 'charge'}:${d.id ?? ref}:${s}`, reference: ref, status: s },
      ];
    },
    async check() {
      await providerFetch(`${base}/balances`, { headers });
      return { ok: true, testMode: String(creds.secretKey).includes('_TEST') };
    },
  };
}

// ---------------------------------------------------------------- Stripe
/**
 * Checkout with customer_creation=always + payment_intent_data[setup_future_usage]=off_session saves
 * the card; renewals create a PaymentIntent with customer, payment_method, off_session=true,
 * confirm=true. A 402 with code/decline_code authentication_required means the bank wants the
 * customer: we send them a pay link (docs.stripe.com/payments/save-and-reuse).
 */
export function stripeBilling(creds, cfg) {
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const headers = {
    authorization: `Bearer ${creds.secretKey}`,
    'content-type': 'application/x-www-form-urlencoded',
  };
  return {
    gateway: 'stripe',
    async checkout(p) {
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
        'payment_intent_data[setup_future_usage]': 'off_session',
      };
      if (p.customerRef) body.customer = p.customerRef;
      else {
        body.customer_creation = 'always';
        if (p.email) body.customer_email = p.email;
      }
      const { json } = await providerFetch(`${base}/checkout/sessions`, {
        method: 'POST',
        headers,
        body: formBody(body),
      });
      return { url: json?.url, providerRef: json?.id ?? null };
    },
    async verify(payment) {
      if (!payment.provider_ref) return { status: 'pending' };
      const { json } = await providerFetch(
        `${base}/checkout/sessions/${encodeURIComponent(payment.provider_ref)}?expand[]=payment_intent.payment_method`,
        { headers },
      );
      const pm = json?.payment_intent?.payment_method;
      return {
        status:
          json?.payment_status === 'paid'
            ? 'succeeded'
            : json?.status === 'expired'
              ? 'failed'
              : 'pending',
        amount: Number(json?.amount_total),
        currency: String(json?.currency ?? '').toUpperCase(),
        method:
          json?.payment_status === 'paid' && pm?.id
            ? {
                token: pm.id,
                customerRef: json.customer ?? null,
                email: json.customer_details?.email ?? null,
                brand: pm.card?.brand ?? null,
                last4: pm.card?.last4 ?? null,
                expMonth: pm.card?.exp_month ?? null,
                expYear: pm.card?.exp_year ?? null,
                reusable: true,
                kind: pm.type ?? 'card',
              }
            : null,
      };
    },
    async chargeSaved(p) {
      let json;
      let status;
      try {
        ({ json, status } = await providerFetch(`${base}/payment_intents`, {
          method: 'POST',
          headers,
          body: formBody({
            amount: p.amount,
            currency: p.currency.toLowerCase(),
            customer: p.customerRef,
            payment_method: p.token,
            off_session: 'true',
            confirm: 'true',
            description: p.description,
            'metadata[reference]': p.reference,
          }),
        }));
      } catch (err) {
        json = err.body ?? { error: { message: err.message } };
        status = err.status ?? 500;
      }
      if (json?.status === 'succeeded') return { status: 'succeeded', providerRef: json.id };
      const e = json?.error ?? {};
      if (e.code === 'authentication_required' || e.decline_code === 'authentication_required')
        return {
          status: 'requires_action',
          providerRef: e.payment_intent?.id ?? null,
          failure: e.message,
        };
      if (status >= 400 || e.code)
        return {
          status: 'failed',
          failure: e.message ?? 'Card declined',
          providerRef: e.payment_intent?.id ?? null,
        };
      return { status: 'pending', providerRef: json?.id ?? null };
    },
    verifySignature: (raw, h) =>
      verifyStripeSignature(raw, h['stripe-signature'], creds.webhookSecret),
    parse(body) {
      const o = body?.data?.object ?? {};
      const reference = o.client_reference_id ?? o.metadata?.reference;
      if (!reference) return [];
      let status = null;
      if (body.type === 'checkout.session.completed' && o.payment_status === 'paid')
        status = 'succeeded';
      else if (body.type === 'checkout.session.async_payment_succeeded') status = 'succeeded';
      else if (body.type === 'checkout.session.async_payment_failed') status = 'failed';
      else if (body.type === 'payment_intent.succeeded' && !o.metadata?.checkout)
        status = 'succeeded';
      else if (body.type === 'payment_intent.payment_failed') status = 'failed';
      return status ? [{ eventId: body.id, reference, status, providerRef: o.id }] : [];
    },
    async check() {
      await providerFetch(`${base}/balance`, { headers });
      return { ok: true, testMode: String(creds.secretKey).startsWith('sk_test_') };
    },
  };
}

// ---------------------------------------------------------------- Demo
/**
 * Demo Mode: a hosted page on our own site (/billing/demo-pay/:reference) with Pay / Decline buttons.
 * Saved demo cards succeed, except cards whose last4 is 0002 (always declined) — handy for dunning.
 */
export function demoBillingDriver() {
  const base = () => (process.env.APP_URL ?? '').replace(/\/$/, '');
  return {
    gateway: 'demo',
    async checkout(p) {
      // A live server never takes fake payments (D-205): no gateway key means no card checkout.
      if (!demoMoneyAllowed())
        throw new AppError(
          'BILLING_NOT_SET_UP',
          'Card payments aren’t available yet. Please pay by bank transfer or contact support.',
          409,
        );
      return {
        url: `${base()}/billing/demo-pay/${encodeURIComponent(p.reference)}`,
        providerRef: null,
      };
    },
    async verify(payment) {
      if (!demoMoneyAllowed()) return { status: 'pending' };
      const s =
        payment.raw?.demoStatus ??
        (typeof payment.raw === 'string' ? JSON.parse(payment.raw).demoStatus : null);
      return {
        status: s ?? 'pending',
        amount: Number(payment.amount),
        currency: payment.currency,
        method:
          s === 'succeeded'
            ? {
                token: `demo_${payment.reference}`,
                email: null,
                brand: 'visa',
                last4: payment.raw?.demoLast4 ?? '4242',
                expMonth: 12,
                expYear: new Date().getFullYear() + 3,
                reusable: true,
                kind: 'card',
              }
            : null,
      };
    },
    async chargeSaved(p) {
      if (!demoMoneyAllowed()) return { status: 'failed', failure: 'Card payments are not set up' };
      if (p.last4 === '0002') return { status: 'failed', failure: 'Card declined (demo)' };
      return { status: 'succeeded', providerRef: `demo_${p.reference}` };
    },
    verifySignature: () => true,
    parse: () => [],
    async check() {
      return { ok: true, testMode: true };
    },
  };
}
