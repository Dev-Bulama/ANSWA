/**
 * VTpass (vtpass.com) VTU API. Per the VTpass docs: POST requests send the `api-key` and `secret-key`
 * headers, GET requests send `api-key` and `public-key`; purchases are POST /pay with request_id,
 * serviceID, billersCode, variation_code, amount and phone; a success has code "000" and the
 * transaction status in content.transactions.status ("delivered", "pending"/"initiated", "failed");
 * electricity tokens come back in purchased_code / mainToken / token. Meter and smartcard checks are
 * POST /merchant-verify; plans are GET /service-variations?serviceID=…; status checks POST /requery.
 */
import { providerFetch } from '../http.js';

const clean = (t) =>
  t == null
    ? null
    : String(t)
        .replace(/^\s*(token|pin)\s*:?\s*/i, '')
        .trim() || null;

function result(json) {
  const code = String(json?.code ?? '');
  const tx = json?.content?.transactions ?? {};
  const raw = String(tx.status ?? '').toLowerCase();
  const status =
    code === '000' && raw === 'delivered'
      ? 'delivered'
      : code === '099' || ['pending', 'initiated'].includes(raw) || (code === '000' && !raw)
        ? 'pending'
        : 'failed';
  const token = clean(json?.purchased_code ?? json?.mainToken ?? json?.token ?? json?.Token);
  const units = json?.units ?? json?.mainTokenUnits ?? json?.Units ?? null;
  return {
    status,
    token,
    units: units == null ? null : String(units),
    reference: tx.transactionId ?? json?.requestId ?? null,
    message: json?.response_description ?? tx.product_name ?? null,
  };
}

export function vtpassDriver(creds, { baseUrl }) {
  const base = String(baseUrl).replace(/\/$/, '');
  const post = async (path, body) =>
    (
      await providerFetch(`${base}${path}`, {
        method: 'POST',
        headers: {
          'api-key': creds.apiKey,
          'secret-key': creds.secretKey,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        timeoutMs: 60_000,
      })
    ).json;
  const get = async (path) =>
    (
      await providerFetch(`${base}${path}`, {
        headers: { 'api-key': creds.apiKey, 'public-key': creds.publicKey },
      })
    ).json;
  return {
    name: 'vtpass',
    async check() {
      const j = await get('/balance');
      if (j?.code != null && Number(j.code) !== 1 && String(j.code) !== '000')
        throw new Error(j?.response_description || 'VTpass didn’t accept these keys.');
      return { balance: j?.contents?.balance ?? j?.content?.balance ?? null };
    },
    async verify({ serviceId, account, meterType }) {
      const j = await post('/merchant-verify', {
        billersCode: account,
        serviceID: serviceId,
        ...(meterType ? { type: meterType } : {}),
      });
      const c = j?.content ?? {};
      if (c.error || c.WrongBillersCode) return { ok: false, message: c.error || 'Not found' };
      return {
        ok: true,
        name: c.Customer_Name ?? c.customer_name ?? null,
        address: c.Address ?? null,
      };
    },
    async plans(serviceId) {
      const j = await get(`/service-variations?serviceID=${encodeURIComponent(serviceId)}`);
      const list = j?.content?.variations ?? j?.content?.varations ?? [];
      return list.map((v) => ({
        code: v.variation_code,
        name: v.name,
        amount: Math.round(Number(v.variation_amount) * 100),
      }));
    },
    async purchase(p) {
      const body = {
        request_id: p.requestId,
        serviceID: p.serviceId,
        billersCode: p.account,
        amount: Math.round(p.amount / 100),
        phone: p.phone,
      };
      if (p.service === 'electricity') body.variation_code = p.meterType || 'prepaid';
      else if (p.variationCode) body.variation_code = p.variationCode;
      if (p.service === 'cable') body.subscription_type = p.variationCode ? 'change' : 'renew';
      return result(await post('/pay', body));
    },
    async requery(requestId) {
      return result(await post('/requery', { request_id: requestId }));
    },
  };
}
