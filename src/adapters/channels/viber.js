/**
 * Viber REST Bot API (D-181). The business pastes its bot's authentication token; we call
 * set_webhook. Checked against Viber/viber-bot-node (viber-client.js, message-validator.js):
 *   base https://chatapi.viber.com/pa, header X-Viber-Auth-Token,
 *   /set_webhook {url, event_types}, /send_message {receiver, sender{name}, type, text, keyboard},
 *   /get_account_info, callbacks signed with X-Viber-Content-Signature = hex HMAC-SHA256(token, body).
 * Viber answers HTTP 200 with { status: 0 } on success and a non-zero status on errors.
 */
import crypto from 'node:crypto';
import { providerFetch, providerFetchBinary } from '../http.js';

export function verifyViberSignature(rawBody, header, token) {
  if (!token || !header) return false;
  const expected = crypto.createHmac('sha256', token).update(rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(header));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const MEDIA = {
  picture: ['image', 'image/jpeg'],
  video: ['video', 'video/mp4'],
  file: ['document', null],
};

export function parseViberCallback(body) {
  const e = body ?? {};
  const user = e.sender ?? e.user;
  if (!user?.id) return [];
  const base = {
    kind: 'message',
    externalId: e.message_token != null ? String(e.message_token) : null,
    address: null,
    from: user.id,
    name: user.name ?? null,
    at: new Date(e.timestamp ?? Date.now()),
  };
  if (e.event === 'conversation_started')
    return [{ ...base, externalId: `cs:${user.id}:${e.timestamp}`, type: 'text', text: 'Hi' }];
  if (e.event !== 'message') return [];
  const m = e.message ?? {};
  if (m.type === 'text') {
    const tapped = typeof m.text === 'string' && m.text.startsWith('btn:') ? m.text.slice(4) : null;
    return [
      {
        ...base,
        type: 'text',
        text: tapped ?? m.text ?? '',
        ...(tapped ? { buttonId: tapped } : {}),
      },
    ];
  }
  if (MEDIA[m.type])
    return [
      {
        ...base,
        type: MEDIA[m.type][0],
        text: m.text ?? null,
        media: {
          ref: m.media,
          mime: MEDIA[m.type][1],
          filename: m.file_name ?? null,
          caption: m.text ?? null,
        },
      },
    ];
  return [{ ...base, type: 'unsupported', text: null }];
}

export function viberDriver(creds, cfg) {
  const api = (cfg?.apiBase ?? 'https://chatapi.viber.com/pa').replace(/\/+$/, '');
  const call = async (path, body) => {
    const r = await providerFetch(`${api}${path}`, {
      method: 'POST',
      headers: { 'x-viber-auth-token': creds.authToken, 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const j = r.json ?? {};
    if (j.status !== 0) throw new Error(j.status_message || `Viber error ${j.status}`);
    return j;
  };
  return {
    kind: 'viber',
    async send(msg) {
      const sender = { name: String(creds.senderName || 'Assistant').slice(0, 28) };
      const keyboard = msg.buttons?.length
        ? {
            Type: 'keyboard',
            DefaultHeight: false,
            Buttons: msg.buttons.slice(0, 6).map((b) => ({
              ActionType: 'reply',
              ActionBody: `btn:${b.id}`.slice(0, 250),
              Text: b.title.slice(0, 250),
              Columns: 6,
              Rows: 1,
            })),
          }
        : undefined;
      const body =
        msg.media?.mime?.startsWith('image/') && /^https:/.test(msg.media.url ?? '')
          ? { type: 'picture', text: String(msg.text ?? '').slice(0, 768), media: msg.media.url }
          : { type: 'text', text: String(msg.text ?? '').slice(0, 7000) || ' ' };
      const r = await call('/send_message', {
        receiver: msg.to,
        min_api_version: 1,
        sender,
        ...body,
        keyboard,
      });
      return { externalId: r.message_token != null ? String(r.message_token) : null };
    },
    async fetchMedia(ref) {
      // Viber gives a temporary public URL for media.
      return providerFetchBinary(ref);
    },
    async setWebhook(url) {
      await call('/set_webhook', {
        url,
        event_types: [
          'delivered',
          'seen',
          'failed',
          'subscribed',
          'unsubscribed',
          'conversation_started',
        ],
        send_name: true,
      });
    },
    async deleteWebhook() {
      await call('/set_webhook', { url: '' });
    },
    async check() {
      const a = await call('/get_account_info', {});
      return {
        address: a.uri ? `@${a.uri}` : null,
        name: a.name ?? null,
        externalId: a.id ?? null,
      };
    },
  };
}
