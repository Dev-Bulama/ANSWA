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

/**
 * Response codes that mean "not done, nothing charged" (VTpass "Response Codes" page). Per the docs any
 * other unexpected answer is treated as pending and re-queried, so a token is never sent twice.
 */
const FAILED_CODES = new Set([
  '010',
  '011',
  '012',
  '013',
  '015',
  '016',
  '017',
  '018',
  '019',
  '021',
  '022',
  '023',
  '024',
  '027',
  '028',
  '030',
  '031',
  '032',
  '034',
  '035',
  '040',
  '085',
  '087',
  '091',
]);
const FRIENDLY = {
  '018': 'Your VTpass wallet balance is too low. Top up your VTpass wallet, then retry.',
  '023':
    'API access isn’t enabled on this live VTpass account yet. Live accounts need VTpass support to activate API access (after sandbox testing): email or chat VTpass support and ask them to enable live API access for your account.',
  '027':
    'VTpass needs this server’s IP address whitelisted. Send your hosting server’s outgoing IP address to VTpass support (or add it under Profile → API Keys if your account shows an IP whitelist).',
  '028': 'This product isn’t whitelisted on your VTpass account (VTpass → API Keys → Whitelist).',
  '087': 'VTpass rejected the API keys.',
};

/** Refusals caused by the merchant's VTpass account (wallet, live access, IP, whitelist, keys). */
export const ACCOUNT_CODES = new Set(['018', '023', '027', '028', '087']);

/** True when VTpass refused the credentials (HTTP 401 / code 087). */
export function isAuthError(err) {
  return err?.status === 401 || String(err?.body?.code ?? '') === '087';
}

/** A clear message for a failed VTpass call (thrown by providerFetch). */
export function vtpassError(err) {
  const code = String(err?.body?.code ?? '');
  const out = isAuthError(err)
    ? new Error(FRIENDLY['087'])
    : new Error(FRIENDLY[code] ?? err?.body?.response_description ?? err.message);
  out.accountProblem = isAuthError(err) || ACCOUNT_CODES.has(code);
  return out;
}

function result(json) {
  const code = String(json?.code ?? '');
  const tx = json?.content?.transactions ?? {};
  const raw = String(tx.status ?? '').toLowerCase();
  const status =
    code === '000' && raw === 'delivered'
      ? 'delivered'
      : FAILED_CODES.has(code) || (code === '000' && ['failed', 'reversed'].includes(raw))
        ? 'failed'
        : 'pending';
  const token = clean(json?.purchased_code ?? json?.mainToken ?? json?.token ?? json?.Token);
  const units = json?.units ?? json?.mainTokenUnits ?? json?.Units ?? null;
  return {
    status,
    token,
    units: units == null ? null : String(units),
    reference: tx.transactionId ?? json?.requestId ?? null,
    message: FRIENDLY[code] ?? json?.response_description ?? tx.product_name ?? null,
    // Refused because of the merchant's account, not the customer's details: worth retrying once fixed.
    accountProblem: ACCOUNT_CODES.has(code),
  };
}

export function vtpassDriver(creds, { baseUrl }) {
  const base = String(baseUrl).replace(/\/$/, '');
  const post = async (path, body, timeoutMs = 60_000) =>
    (
      await providerFetch(`${base}${path}`, {
        method: 'POST',
        headers: {
          'api-key': creds.apiKey,
          'secret-key': creds.secretKey,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        timeoutMs,
        ipv4: true,
      })
    ).json;
  const get = async (path) =>
    (
      await providerFetch(`${base}${path}`, {
        headers: { 'api-key': creds.apiKey, 'public-key': creds.publicKey },
        ipv4: true,
      })
    ).json;
  return {
    name: 'vtpass',
    async check() {
      const j = await get('/balance').catch((err) => {
        throw Object.assign(vtpassError(err), { auth: isAuthError(err) });
      });
      if (j?.code != null && Number(j.code) !== 1 && String(j.code) !== '000') {
        // A 2xx refusal (e.g. 023 API access not enabled, 027 IP not whitelisted): show
        // VTpass's own reason and code, never a generic "didn't accept".
        const code = String(j.code);
        const why =
          FRIENDLY[code] ?? j.message ?? j.response_description ?? 'VTpass refused the request';
        throw Object.assign(new Error(`${why} (VTpass code ${code})`), {
          code,
          auth: code === '087',
        });
      }
      return { balance: j?.contents?.balance ?? j?.content?.balance ?? null };
    },
    async verify({ serviceId, account, meterType }) {
      // The customer is waiting in the chat: give up after 15 s and carry on without a name.
      const j = await post(
        '/merchant-verify',
        { billersCode: account, serviceID: serviceId, ...(meterType ? { type: meterType } : {}) },
        15_000,
      );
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
        // Airtime goes to the number in `phone` (it has no billersCode); for data, TV and power the
        // recipient is billersCode and `phone` is the customer's contact number.
        phone: p.service === 'airtime' ? p.account : p.phone,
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
