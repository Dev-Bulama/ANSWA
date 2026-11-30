/** Telegram Bot API: paste a BotFather token, we set the webhook with a secret token header. */
import { providerFetch, providerFetchBinary } from '../http.js';

export function parseTelegramUpdate(u) {
  if (u.callback_query) {
    const q = u.callback_query;
    return [
      {
        kind: 'message',
        externalId: `cb:${q.id}`,
        address: null,
        from: String(q.message?.chat?.id ?? q.from?.id),
        name:
          [q.from?.first_name, q.from?.last_name].filter(Boolean).join(' ') ||
          q.from?.username ||
          null,
        at: new Date(),
        type: 'text',
        text: q.data ?? '',
        buttonId: q.data,
        callbackId: q.id,
      },
    ];
  }
  const m = u.message ?? u.edited_message;
  if (!m || m.chat?.type !== 'private') return [];
  const ev = {
    kind: 'message',
    externalId: `${m.chat.id}:${m.message_id}`,
    address: null,
    from: String(m.chat.id),
    name:
      [m.from?.first_name, m.from?.last_name].filter(Boolean).join(' ') || m.from?.username || null,
    at: new Date((m.date ?? Date.now() / 1000) * 1000),
    type: 'text',
    text: m.text ?? m.caption ?? null,
  };
  if (m.voice || m.audio) {
    const a = m.voice ?? m.audio;
    ev.type = 'audio';
    ev.media = { ref: a.file_id, mime: a.mime_type ?? 'audio/ogg', filename: null, caption: null };
  } else if (m.photo?.length) {
    ev.type = 'image';
    ev.media = {
      ref: m.photo.at(-1).file_id,
      mime: 'image/jpeg',
      filename: null,
      caption: m.caption ?? null,
    };
  } else if (m.document) {
    ev.type = 'document';
    ev.media = {
      ref: m.document.file_id,
      mime: m.document.mime_type ?? null,
      filename: m.document.file_name ?? null,
      caption: m.caption ?? null,
    };
  } else if (!m.text) ev.type = 'unsupported';
  if (m.text === '/start') ev.text = 'Hi';
  return [ev];
}

export function telegramDriver(creds, cfg) {
  const base = `${cfg.apiBase.replace(/\/+$/, '')}/bot${creds.botToken}`;
  const call = async (method, body) =>
    (
      await providerFetch(`${base}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      })
    ).json?.result;
  return {
    kind: 'telegram',
    async send(msg) {
      const markup = msg.buttons?.length
        ? {
            reply_markup: {
              inline_keyboard: msg.buttons
                .slice(0, 8)
                .map((b) => [{ text: b.title.slice(0, 64), callback_data: b.id.slice(0, 64) }]),
            },
          }
        : {};
      let r;
      if (msg.media?.mime?.startsWith('image/'))
        r = await call('sendPhoto', {
          chat_id: msg.to,
          photo: msg.media.url,
          caption: msg.text?.slice(0, 1024),
          ...markup,
        });
      else if (msg.media)
        r = await call('sendDocument', {
          chat_id: msg.to,
          document: msg.media.url,
          caption: msg.text?.slice(0, 1024),
          ...markup,
        });
      else
        r = await call('sendMessage', {
          chat_id: msg.to,
          text: String(msg.text).slice(0, 4096),
          ...markup,
        });
      return { externalId: r?.message_id ? `${msg.to}:${r.message_id}` : null };
    },
    async answerCallback(id) {
      await call('answerCallbackQuery', { callback_query_id: id }).catch(() => {});
    },
    async fetchMedia(ref) {
      const f = await call('getFile', { file_id: ref });
      return providerFetchBinary(
        `${cfg.apiBase.replace(/\/+$/, '')}/file/bot${creds.botToken}/${f.file_path}`,
      );
    },
    async getMe() {
      return call('getMe');
    },
    async setWebhook(url, secret) {
      return call('setWebhook', {
        url,
        secret_token: secret,
        allowed_updates: ['message', 'callback_query'],
        drop_pending_updates: true,
      });
    },
    async deleteWebhook() {
      return call('deleteWebhook', {});
    },
    async check() {
      const me = await call('getMe');
      return { address: me?.username ? `@${me.username}` : null, name: me?.first_name ?? null };
    },
  };
}
