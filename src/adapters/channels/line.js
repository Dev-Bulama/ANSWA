/**
 * LINE Messaging API (D-181). The business pastes its channel access token and channel secret
 * from the LINE Developers console; we set the webhook URL ourselves.
 * Checked against line/line-openapi (messaging-api.yml, webhook.yml) and line-bot-sdk-nodejs:
 *   POST /v2/bot/message/reply {replyToken, messages}   POST /v2/bot/message/push {to, messages}
 *   GET /v2/bot/info   PUT /v2/bot/channel/webhook/endpoint {endpoint}   GET /v2/bot/profile/{userId}
 *   GET https://api-data.line.me/v2/bot/message/{id}/content
 *   x-line-signature = base64(HMAC-SHA256(channel secret, raw body)).
 */
import crypto from 'node:crypto';
import { providerFetch, providerFetchBinary } from '../http.js';

export function verifyLineSignature(rawBody, header, secret) {
  if (!secret || !header) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
  let got;
  try {
    got = Buffer.from(String(header), 'base64');
  } catch {
    return false;
  }
  return got.length === expected.length && crypto.timingSafeEqual(got, expected);
}

const MEDIA = { image: 'image/jpeg', audio: 'audio/m4a', video: 'video/mp4', file: null };

/** Webhook body → normalised events (1:1 user chats only). */
export function parseLineWebhook(body) {
  const out = [];
  for (const e of body?.events ?? []) {
    if (e.source?.type !== 'user' || !e.source.userId) continue;
    const base = {
      kind: 'message',
      externalId: e.webhookEventId ?? e.message?.id ?? null,
      address: body.destination ?? null,
      from: e.source.userId,
      name: null,
      at: new Date(e.timestamp ?? Date.now()),
      replyToken: e.replyToken ?? null,
    };
    if (e.type === 'follow') out.push({ ...base, type: 'text', text: 'Hi' });
    else if (e.type === 'postback')
      out.push({ ...base, type: 'text', text: e.postback?.data ?? '', buttonId: e.postback?.data });
    else if (e.type === 'message') {
      const m = e.message ?? {};
      if (m.type === 'text') out.push({ ...base, type: 'text', text: m.text ?? '' });
      else if (m.type in MEDIA)
        out.push({
          ...base,
          type: m.type === 'file' ? 'document' : m.type,
          text: null,
          media: { ref: m.id, mime: MEDIA[m.type], filename: m.fileName ?? null, caption: null },
        });
      else out.push({ ...base, type: 'unsupported', text: null });
    }
  }
  return out;
}

export function lineDriver(creds, cfg) {
  const api = (cfg?.apiBase ?? 'https://api.line.me').replace(/\/+$/, '');
  const data = (cfg?.dataBase ?? 'https://api-data.line.me').replace(/\/+$/, '');
  const headers = {
    authorization: `Bearer ${creds.accessToken}`,
    'content-type': 'application/json',
  };
  const call = async (method, path, body) =>
    (
      await providerFetch(`${api}${path}`, {
        method,
        headers,
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
    ).json;
  const messages = (msg) => {
    const out = [];
    if (msg.media?.mime?.startsWith('image/') && /^https:/.test(msg.media.url ?? ''))
      out.push({
        type: 'image',
        originalContentUrl: msg.media.url,
        previewImageUrl: msg.media.url,
      });
    const text = String(msg.text ?? '').slice(0, 5000);
    if (text || !out.length) {
      const t = { type: 'text', text: text || ' ' };
      if (msg.buttons?.length)
        t.quickReply = {
          items: msg.buttons.slice(0, 13).map((b) => ({
            type: 'action',
            action: {
              type: 'postback',
              label: b.title.slice(0, 20),
              data: b.id.slice(0, 300),
              displayText: b.title.slice(0, 300),
            },
          })),
        };
      out.push(t);
    }
    return out.slice(0, 5);
  };
  return {
    kind: 'line',
    async send(msg) {
      // Push works at any time; reply tokens expire within a minute, so we always push.
      await call('POST', '/v2/bot/message/push', { to: msg.to, messages: messages(msg) });
      return { externalId: null };
    },
    async fetchMedia(ref) {
      return providerFetchBinary(`${data}/v2/bot/message/${encodeURIComponent(ref)}/content`, {
        headers: { authorization: headers.authorization },
      });
    },
    async profile(userId) {
      return call('GET', `/v2/bot/profile/${encodeURIComponent(userId)}`);
    },
    async setWebhook(url) {
      await call('PUT', '/v2/bot/channel/webhook/endpoint', { endpoint: url });
    },
    async check() {
      const info = await call('GET', '/v2/bot/info');
      return {
        address: info?.basicId ?? null,
        name: info?.displayName ?? null,
        externalId: info?.userId ?? null,
      };
    },
  };
}
