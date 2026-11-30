/**
 * Paystack (NGN, GHS, ZAR, KES, USD). The business's own secret key.
 * Webhooks: x-paystack-signature = hex HMAC-SHA512(raw body, secret key).
 */
import crypto from 'node:crypto';
import { providerFetch } from '../http.js';
import { safeEqual } from './util.js';

export function verifyPaystackSignature(raw, header, secretKey) {
  if (!secretKey || !header) return false;
  return safeEqual(crypto.createHmac('sha512', secretKey).update(raw).digest('hex'), header);
}

export function parsePaystackEvent(body) {
  const d = body?.data ?? {};
  if (!d.reference) return [];
  const status =
    body.event === 'charge.success'
      ? 'succeeded'
      : body.event === 'charge.failed'
        ? 'failed'
        : null;
  if (!status) return [];
  return [
    {
      eventId: `${body.event}:${d.id ?? d.reference}`,
      reference: d.reference,
      status,
      amount: Number(d.amount),
      currency: d.currency,
      providerRef: d.id ? String(d.id) : null,
    },
  ];
}

export function paystackDriver(creds, cfg) {
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const headers = {
    authorization: `Bearer ${creds.secretKey}`,
    'content-type': 'application/json',
  };
  return {
    provider: 'paystack',
    async createCheckout(p) {
      const { json } = await providerFetch(`${base}/transaction/initialize`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          email: p.email,
          amount: p.amount, // minor units (kobo, pesewas, cents)
          currency: p.currency,
          reference: p.reference,
          callback_url: p.returnUrl,
          metadata: {
            ...p.metadata,
            custom_fields: [{ display_name: 'For', variable_name: 'for', value: p.description }],
          },
        }),
      });
      return { url: json?.data?.authorization_url, providerRef: json?.data?.access_code ?? null };
    },
    verifySignature: (raw, headersIn) =>
      verifyPaystackSignature(raw, headersIn['x-paystack-signature'], creds.secretKey),
    parse: parsePaystackEvent,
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
      };
    },
    async check() {
      await providerFetch(`${base}/balance`, { headers });
      return { ok: true, testMode: String(creds.secretKey).startsWith('sk_test_') };
    },
  };
}
