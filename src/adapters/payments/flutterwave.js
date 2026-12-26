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
    /**
     * Dynamic virtual account (D-114): a temporary account number for this one payment
     * (POST /virtual-account-numbers, is_permanent false). The incoming transfer is reported by the usual
     * `charge.completed` webhook carrying our `tx_ref`.
     */
    async transferAccount(p) {
      const { json } = await providerFetch(`${base}/virtual-account-numbers`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          email: p.email,
          is_permanent: false,
          tx_ref: p.reference,
          amount: Number(toMajor(p.amount)),
          currency: p.currency,
          narration: String(p.businessName ?? '').slice(0, 60) || undefined,
        }),
      });
      const d = json?.data ?? {};
      if (!d.account_number)
        throw new Error(json?.message || 'Flutterwave returned no account number');
      const exp = d.expiry_date ? new Date(d.expiry_date) : null;
      return {
        bankName: d.bank_name ?? 'Bank',
        accountNumber: String(d.account_number),
        accountName: d.note ?? null,
        expiresAt: exp && !Number.isNaN(exp.getTime()) ? exp : (p.expiresAt ?? null),
        providerRef: d.flw_ref ?? d.order_ref ?? null,
      };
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
        test: String(creds.secretKey).includes('TEST'),
      };
    },
    async check() {
      await providerFetch(`${base}/balances`, { headers });
      return { ok: true, testMode: String(creds.secretKey).includes('TEST') };
    },
  };
}
