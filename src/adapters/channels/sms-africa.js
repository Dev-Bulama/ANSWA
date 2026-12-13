/** Termii and Africa's Talking SMS (Nigeria and wider Africa). */
import { providerFetch, formBody } from '../http.js';

export function termiiDriver(creds, cfg) {
  const base = cfg.baseUrl.replace(/\/+$/, '');
  return {
    kind: 'sms',
    async send(msg) {
      const { json } = await providerFetch(`${base}/api/sms/send`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          to: String(msg.to).replace(/^\+/, ''),
          from: creds.senderId,
          sms: String(msg.text ?? '').slice(0, 918),
          type: 'plain',
          channel: cfg.channel ?? 'generic',
          api_key: creds.apiKey,
        }),
      });
      return { externalId: json?.message_id ? String(json.message_id) : null };
    },
    async check() {
      const { json } = await providerFetch(
        `${base}/api/get-balance?api_key=${encodeURIComponent(creds.apiKey)}`,
      );
      return { address: creds.senderId, name: json?.user ?? null };
    },
  };
}

/**
 * Termii sender IDs (D-127): list (GET /api/sender-id?api_key&page → paginated `data[]` with
 * `sender_id`, `status` unblock|pending|block) and request (POST /api/sender-id/request with
 * `sender_id`, `usecase`, `company`, `api_key`).
 */
export function termiiSenders(apiKey, cfg) {
  const base = cfg.baseUrl.replace(/\/+$/, '');
  return {
    async request({ senderId, usecase, company }) {
      const { json } = await providerFetch(`${base}/api/sender-id/request`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sender_id: senderId, usecase, company, api_key: apiKey }),
      });
      return { message: json?.message ?? null };
    },
    /** Status of each sender ID on the account: { MYSHOP: 'approved' | 'pending' | 'blocked' }. */
    async statuses({ maxPages = 10 } = {}) {
      const out = {};
      for (let page = 1; page <= maxPages; page++) {
        const { json } = await providerFetch(
          `${base}/api/sender-id?api_key=${encodeURIComponent(apiKey)}&page=${page}`,
        );
        for (const r of json?.data ?? []) {
          const st = String(r.status ?? '').toLowerCase();
          out[String(r.sender_id).toUpperCase()] =
            st === 'unblock' || st === 'active' || st === 'approved'
              ? 'approved'
              : st === 'block' || st === 'blocked' || st === 'rejected'
                ? 'blocked'
                : 'pending';
        }
        if (!json?.next_page_url || page >= Number(json?.last_page ?? 1)) break;
      }
      return out;
    },
  };
}

/** Termii inbound (field names vary between Termii products; we accept the common ones). */
export function parseTermiiWebhook(p) {
  const from = p.sender ?? p.from ?? p.phone_number;
  const text = p.message ?? p.sms ?? p.text;
  if (!from || text == null) {
    if (p.message_id && p.status) {
      const s = String(p.status).toLowerCase();
      return [
        {
          kind: 'status',
          externalId: String(p.message_id),
          status: s.includes('deliver')
            ? 'delivered'
            : s.includes('fail') || s.includes('reject')
              ? 'failed'
              : 'sent',
          error: null,
        },
      ];
    }
    return [];
  }
  return [
    {
      kind: 'message',
      externalId: String(
        p.id ?? p.message_id ?? `${from}:${p.date ?? Date.now()}:${String(text).slice(0, 20)}`,
      ),
      address: p.receiver ?? p.to ?? null,
      from: String(from).startsWith('+') ? from : `+${from}`,
      name: null,
      at: new Date(),
      type: 'text',
      text,
    },
  ];
}

export function africasTalkingDriver(creds, cfg) {
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const headers = {
    apiKey: creds.apiKey,
    accept: 'application/json',
    'content-type': 'application/x-www-form-urlencoded',
  };
  return {
    kind: 'sms',
    async send(msg) {
      const { json } = await providerFetch(`${base}/messaging`, {
        method: 'POST',
        headers,
        body: formBody({
          username: creds.username,
          to: msg.to,
          message: msg.text ?? '',
          from: creds.from || undefined,
        }),
      });
      const r = json?.SMSMessageData?.Recipients?.[0];
      if (r && r.status && !/success/i.test(r.status))
        throw Object.assign(new Error(`Africa's Talking: ${r.status}`), { permanent: true });
      return { externalId: r?.messageId ?? null };
    },
    async check() {
      const { json } = await providerFetch(
        `${base}/user?username=${encodeURIComponent(creds.username)}`,
        { headers },
      );
      return {
        address: creds.from ?? null,
        name: json?.UserData?.balance ? `Balance ${json.UserData.balance}` : null,
      };
    },
  };
}

/** Africa's Talking incoming SMS and delivery report callbacks (form fields). */
export function parseAfricasTalkingWebhook(p) {
  if (p.status && p.id && !p.text) {
    const s = String(p.status).toLowerCase();
    return [
      {
        kind: 'status',
        externalId: p.id,
        status:
          s === 'success' ? 'delivered' : s === 'failed' || s === 'rejected' ? 'failed' : 'sent',
        error: p.failureReason ?? null,
      },
    ];
  }
  if (!p.from || p.text == null) return [];
  return [
    {
      kind: 'message',
      externalId: p.id ?? `${p.from}:${p.date}`,
      address: p.to ?? null,
      from: p.from,
      name: null,
      at: p.date ? new Date(p.date) : new Date(),
      type: 'text',
      text: p.text,
    },
  ];
}
