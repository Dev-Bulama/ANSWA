/**
 * Flutterwave v3 (NGN and most African currencies, USD). The business's own
 * secret key; amounts are in major units. Webhooks carry `verif-hash` equal to
 * the secret hash the business sets in their dashboard (we generate it), or —
 * for accounts moved to newer webhooks — `flutterwave-signature`, an
 * HMAC-SHA256 of the raw body with that hash (D-059).
 */
import crypto from 'node:crypto';
import { providerFetch } from '../http.js';
import { safeEqual, toMajor, toMinor } from './util.js';

export function verifyFlutterwaveSignature(raw, headers, secretHash) {
  if (!secretHash) return false;
  if (headers['verif-hash']) return safeEqual(headers['verif-hash'], secretHash);
  const sig = headers['flutterwave-signature'];
  if (!sig) return false;
  const mac = crypto.createHmac('sha256', secretHash).update(raw);
  const digest = mac.digest();
  return safeEqual(digest.toString('base64'), sig) || safeEqual(digest.toString('hex'), sig);
}

export function parseFlutterwaveEvent(body) {
  const d = body?.data ?? {};
  const ref = d.tx_ref ?? d.txRef;
  if (!ref) return [];
  const s = String(d.status ?? '').toLowerCase();
  const status = s === 'successful' ? 'succeeded' : s === 'failed' ? 'failed' : null;
  if (!status) return [];
  return [
    {
      eventId: `${body.event ?? 'charge'}:${d.id ?? ref}:${s}`,
      reference: ref,
      status,
      amount: toMinor(d.amount),
      currency: d.currency,
      providerRef: d.id ? String(d.id) : null,
    },
  ];
}

export function flutterwaveDriver(creds, cfg, account = {}) {
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const headers = {
    authorization: `Bearer ${creds.secretKey}`,
    'content-type': 'application/json',
  };
  return {
    provider: 'flutterwave',
    async createCheckout(p) {
      const { json } = await providerFetch(`${base}/payments`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          tx_ref: p.reference,
          amount: toMajor(p.amount),
          currency: p.currency,
          redirect_url: p.returnUrl,
          customer: {
            email: p.email,
            phonenumber: p.phone ?? undefined,
            name: p.name ?? undefined,
          },
          customizations: { title: p.businessName, description: p.description },
          meta: p.metadata,
        }),
      });
      return { url: json?.data?.link, providerRef: null };
    },
    verifySignature: (raw, headersIn) =>
      verifyFlutterwaveSignature(raw, headersIn, account.webhook_secret),
    parse: parseFlutterwaveEvent,
    async verify(payment) {
      if (!payment.provider_ref) return { status: 'pending' };
      const { json } = await providerFetch(
        `${base}/transactions/${encodeURIComponent(payment.provider_ref)}/verify`,
        { headers },
      );
      const d = json?.data ?? {};
      const s = String(d.status ?? '').toLowerCase();
      return {
        status:
          s === 'successful' && d.tx_ref === payment.reference
            ? 'succeeded'
            : s === 'failed'
              ? 'failed'
              : 'pending',
        amount: toMinor(d.amount),
        currency: d.currency,
      };
    },
    async check() {
      await providerFetch(`${base}/balances`, { headers });
      return { ok: true, testMode: String(creds.secretKey).includes('TEST') };
    },
  };
}
