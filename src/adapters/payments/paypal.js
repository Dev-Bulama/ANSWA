/**
 * PayPal (D-177): the business's own REST app (client ID + secret, sandbox or live). Server-side
 * Orders v2 with a redirect, no JavaScript SDK:
 *   POST /v1/oauth2/token (client_credentials, Basic auth) → Bearer token, cached until it expires;
 *   POST /v2/checkout/orders (intent CAPTURE, purchase_units[0].custom_id = our reference,
 *     payment_source.paypal.experience_context return/cancel URLs, user_action PAY_NOW) → the
 *     `payer-action` link is where the buyer approves;
 *   POST /v2/checkout/orders/{id}/capture takes the money once the order is APPROVED. We capture
 *     when we verify (buyer back on our page, the reconcile job, or the CHECKOUT.ORDER.APPROVED
 *     webhook), with PayPal-Request-Id = our reference so a second capture is a no-op.
 * Webhooks are created for the business on connect and checked with
 * POST /v1/notifications/verify-webhook-signature (PAYPAL-* headers + webhook_id).
 * PayPal has no NGN: only the currencies in PAYPAL_CURRENCIES (developer.paypal.com/reference/currency-codes).
 */
import { providerFetch } from '../http.js';

export const PAYPAL_CURRENCIES = new Set([
  'AUD', 'BRL', 'CAD', 'CNY', 'CZK', 'DKK', 'EUR', 'HKD', 'HUF', 'ILS', 'JPY', 'MYR', 'MXN', 'TWD',
  'NZD', 'NOK', 'PHP', 'PLN', 'GBP', 'SGD', 'SEK', 'CHF', 'THB', 'USD',
]); // prettier-ignore
/** No decimal places allowed. */
const ZERO_DECIMAL = new Set(['HUF', 'JPY', 'TWD']);

export const paypalTakes = (currency) => PAYPAL_CURRENCIES.has(String(currency).toUpperCase());

/** Our minor units (always 1/100) → PayPal's decimal string. */
export function paypalValue(minor, currency) {
  const major = Number(minor) / 100;
  return ZERO_DECIMAL.has(String(currency).toUpperCase())
    ? String(Math.ceil(major))
    : major.toFixed(2);
}
const toMinor = (value) => Math.round(Number(value) * 100);

export const WEBHOOK_EVENTS = [
  'CHECKOUT.ORDER.APPROVED',
  'PAYMENT.CAPTURE.COMPLETED',
  'PAYMENT.CAPTURE.DENIED',
  'PAYMENT.CAPTURE.DECLINED',
];

/** Webhook body → normalised events. The capture's order id rides in supplementary_data. */
export function parsePaypalEvent(body) {
  const r = body?.resource ?? {};
  const type = String(body?.event_type ?? '');
  let reference;
  let orderId;
  let status = null;
  if (type === 'CHECKOUT.ORDER.APPROVED') {
    reference = r.purchase_units?.[0]?.custom_id;
    orderId = r.id;
    // Approved but not captured yet: settlePayment verifies, and verify() captures.
    status = 'succeeded';
  } else if (type.startsWith('PAYMENT.CAPTURE.')) {
    reference = r.custom_id;
    orderId = r.supplementary_data?.related_ids?.order_id;
    if (type === 'PAYMENT.CAPTURE.COMPLETED') status = 'succeeded';
    else if (type === 'PAYMENT.CAPTURE.DENIED' || type === 'PAYMENT.CAPTURE.DECLINED')
      status = 'failed';
  }
  if (!reference || !status) return [];
  return [
    {
      eventId: String(body.id ?? `${type}:${orderId ?? reference}`),
      reference: String(reference),
      status,
      amount: r.amount?.value != null ? toMinor(r.amount.value) : undefined,
      currency: r.amount?.currency_code,
      providerRef: orderId ? String(orderId) : null,
    },
  ];
}

const tokens = new Map(); // `${base}|${clientId}` → { token, exp }

export function paypalDriver(creds, cfg) {
  const sandbox = creds.mode === 'sandbox';
  const base = String(sandbox ? cfg.sandboxUrl : cfg.liveUrl).replace(/\/+$/, '');

  async function token() {
    const key = `${base}|${creds.clientId}`;
    const hit = tokens.get(key);
    if (hit && hit.exp > Date.now()) return hit.token;
    const basic = Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString('base64');
    const { json } = await providerFetch(`${base}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${basic}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });
    if (!json?.access_token) throw new Error('PayPal returned no access token');
    // Renew a minute early.
    const life = Math.max(60, Number(json.expires_in ?? 3600) - 60) * 1000;
    tokens.set(key, { token: json.access_token, exp: Date.now() + life });
    return json.access_token;
  }
  async function call(path, { method = 'GET', body, requestId } = {}) {
    const headers = {
      authorization: `Bearer ${await token()}`,
      'content-type': 'application/json',
    };
    if (requestId) headers['paypal-request-id'] = requestId;
    const { json } = await providerFetch(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return json;
  }
  const captureOf = (order) => order?.purchase_units?.[0]?.payments?.captures?.[0];

  return {
    provider: 'paypal',
    takes: paypalTakes,
    async createCheckout(p) {
      if (!paypalTakes(p.currency))
        throw new Error(
          `PayPal doesn’t accept ${p.currency}. Use USD, GBP, EUR or another PayPal currency.`,
        );
      const order = await call('/v2/checkout/orders', {
        method: 'POST',
        requestId: `create-${p.reference}`,
        body: {
          intent: 'CAPTURE',
          purchase_units: [
            {
              reference_id: p.reference,
              custom_id: p.reference,
              invoice_id: p.reference,
              description: String(p.description ?? '').slice(0, 127) || undefined,
              amount: {
                currency_code: String(p.currency).toUpperCase(),
                value: paypalValue(p.amount, p.currency),
              },
            },
          ],
          payment_source: {
            paypal: {
              experience_context: {
                brand_name: String(p.businessName ?? '').slice(0, 127) || undefined,
                user_action: 'PAY_NOW',
                shipping_preference: 'NO_SHIPPING',
                return_url: p.returnUrl,
                cancel_url: p.cancelUrl ?? p.returnUrl,
              },
            },
          },
        },
      });
      const link = (order?.links ?? []).find(
        (l) => l.rel === 'payer-action' || l.rel === 'approve',
      );
      if (!link?.href) throw new Error('PayPal returned no approval link');
      return { url: link.href, providerRef: order.id ?? null };
    },
    /** Look the order up; capture it if the buyer approved it. */
    async verify(payment) {
      if (!payment.provider_ref) return { status: 'pending' };
      const id = encodeURIComponent(payment.provider_ref);
      let order = await call(`/v2/checkout/orders/${id}`);
      if (order?.status === 'APPROVED') {
        try {
          order = await call(`/v2/checkout/orders/${id}/capture`, {
            method: 'POST',
            body: {},
            requestId: `capture-${payment.reference}`,
          });
        } catch (err) {
          // Captured meanwhile (webhook and return page at once): read it again.
          if (JSON.stringify(err.body ?? '').includes('ORDER_ALREADY_CAPTURED'))
            order = await call(`/v2/checkout/orders/${id}`);
          else if (err.status === 422) return { status: 'failed' };
          else throw err;
        }
      }
      const cap = captureOf(order);
      const unit = order?.purchase_units?.[0] ?? {};
      if (unit.custom_id && unit.custom_id !== payment.reference) return { status: 'failed' };
      const amount = cap?.amount ?? unit.amount ?? {};
      const capStatus = String(cap?.status ?? '');
      return {
        status:
          order?.status === 'COMPLETED' && capStatus === 'COMPLETED'
            ? 'succeeded'
            : capStatus === 'DECLINED' || capStatus === 'FAILED' || order?.status === 'VOIDED'
              ? 'failed'
              : 'pending',
        amount: amount.value != null ? toMinor(amount.value) : undefined,
        currency: amount.currency_code,
        providerRef: cap?.id ?? null,
        test: sandbox,
      };
    },
    /** Ask PayPal whether this webhook really came from them (needs the webhook id we created). */
    async verifySignature(raw, h) {
      if (!creds.webhookId || !h['paypal-transmission-sig']) return false;
      let event;
      try {
        event = JSON.parse(raw.toString('utf8'));
      } catch {
        return false;
      }
      try {
        const json = await call('/v1/notifications/verify-webhook-signature', {
          method: 'POST',
          body: {
            auth_algo: h['paypal-auth-algo'],
            cert_url: h['paypal-cert-url'],
            transmission_id: h['paypal-transmission-id'],
            transmission_sig: h['paypal-transmission-sig'],
            transmission_time: h['paypal-transmission-time'],
            webhook_id: creds.webhookId,
            webhook_event: event,
          },
        });
        return json?.verification_status === 'SUCCESS';
      } catch {
        return false;
      }
    },
    parse: parsePaypalEvent,
    async setupWebhook(url) {
      const json = await call('/v1/notifications/webhooks', {
        method: 'POST',
        body: { url, event_types: WEBHOOK_EVENTS.map((name) => ({ name })) },
      });
      return { id: json?.id, webhookId: json?.id };
    },
    async deleteWebhook(id) {
      await call(`/v1/notifications/webhooks/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }).catch(() => {});
    },
    async check() {
      await token();
      return { ok: true, testMode: sandbox };
    },
  };
}
