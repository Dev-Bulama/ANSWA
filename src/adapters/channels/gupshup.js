/**
 * Gupshup (official WhatsApp Business Solution Provider, self-serve).
 * The business creates an app in Gupshup's console (Gupshup runs Meta's
 * signup for them), then pastes the app name and API key here. Base URL is a
 * platform setting. Gupshup doesn't sign callbacks, so the webhook URL carries
 * a per-channel secret (D-050).
 *
 * Send:      POST {base}/wa/api/v1/msg            (form: channel, source, destination, src.name, message JSON)
 * Templates: POST {base}/wa/api/v1/template/msg   (form: ..., template JSON {id, params})
 * List:      GET  {base}/wa/app/{appId}/template (when the App ID is known), else
 *            GET  {base}/sm/api/v1/template/list/{appName}. Some accounts' keys can send but are
 *            refused by these lists: connecting then succeeds with a note (see check()).
 * Create:    POST {base}/wa/app/{appId}/template  (form: elementName, languageCode, category, content, example…)
 */
import { providerFetch, providerFetchBinary, formBody } from '../http.js';
import { parseWhatsAppWebhook } from './meta.js';

const STATUS = {
  enqueued: 'sent',
  sent: 'sent',
  delivered: 'delivered',
  read: 'read',
  failed: 'failed',
};
const digits = (n) => String(n ?? '').replace(/\D/g, '');

/** Gupshup message JSON from our neutral message. */
export function gupshupMessage(msg) {
  if (msg.buttons?.length)
    return {
      type: 'quick_reply',
      msgid: msg.buttons[0].id,
      // A product card (D-133): the photo as the header. Gupshup's body is `text` for every content
      // type (`caption` is the footer); a card without `text` is accepted, then never delivered (D-137).
      content: msg.media?.mime?.startsWith('image/')
        ? { type: 'image', url: msg.media.url, text: String(msg.text).slice(0, 1024) }
        : { type: 'text', text: String(msg.text).slice(0, 1024) },
      options: msg.buttons
        .slice(0, 3)
        .map((b) => ({ type: 'text', title: b.title.slice(0, 20), postbackText: b.id })),
    };
  if (msg.media) {
    const m = msg.media.mime ?? '';
    if (m.startsWith('image/'))
      return {
        type: 'image',
        originalUrl: msg.media.url,
        previewUrl: msg.media.url,
        caption: msg.text || undefined,
      };
    if (m.startsWith('audio/')) return { type: 'audio', url: msg.media.url };
    if (m.startsWith('video/'))
      return { type: 'video', url: msg.media.url, caption: msg.text || undefined };
    return {
      type: 'file',
      url: msg.media.url,
      filename: msg.media.filename ?? 'file',
      caption: msg.text || undefined,
    };
  }
  return { type: 'text', text: String(msg.text).slice(0, 4096), previewUrl: false };
}

/** Gupshup callbacks: their v2 format, or Meta's format when the app is set to "Meta format". */
export function parseGupshupWebhook(body) {
  if (body?.entry) return parseWhatsAppWebhook(body);
  const p = body?.payload ?? {};
  if (body?.type === 'message') {
    const inner = p.payload ?? {};
    const ev = {
      kind: 'message',
      externalId: p.id,
      address: null,
      from: p.source ?? p.sender?.phone,
      name: p.sender?.name ?? null,
      at: body.timestamp ? new Date(Number(body.timestamp)) : new Date(),
      type: 'text',
      text: null,
    };
    if (p.type === 'text') ev.text = inner.text ?? '';
    else if (['image', 'audio', 'video', 'file', 'sticker'].includes(p.type)) {
      ev.type = p.type === 'file' ? 'document' : p.type;
      ev.media = {
        ref: inner.url,
        mime: inner.contentType ?? null,
        filename: inner.name ?? null,
        caption: inner.caption ?? null,
      };
      ev.text = inner.caption ?? null;
    } else if (p.type === 'quick_reply' || p.type === 'button_reply' || p.type === 'list_reply') {
      // Session quick replies: {text|title, postbackText}; some accounts send {title, id, reply}
      // or no postback at all, so the title and the replied-to message also identify the tap (D-168).
      ev.text = inner.title ?? inner.text ?? inner.reply ?? '';
      ev.buttonId = inner.postbackText || inner.id || null;
      ev.tapped = true;
    } else if (p.type === 'location') {
      ev.text = `📍 Location (${inner.latitude}, ${inner.longitude})`;
    } else {
      ev.type = 'unsupported';
    }
    const ctxId = p.context?.gsId ?? p.context?.id ?? null;
    if (ctxId) ev.contextId = String(ctxId);
    return [ev];
  }
  if (body?.type === 'message-event') {
    const status = STATUS[p.type];
    if (!status) return [];
    return [
      {
        kind: 'status',
        // We store Gupshup's own message id (returned by send) as the external id.
        externalId: p.gsId ?? p.id,
        address: null,
        status,
        error:
          status === 'failed'
            ? (p.payload?.reason ?? `Gupshup error ${p.payload?.code ?? ''}`.trim())
            : null,
      },
    ];
  }
  return []; // user-event, billing-event, template-event…
}

/** Gupshup's template form fields (same for the self-serve and partner APIs) from our template. */
export function gupshupTemplateForm(t) {
  const body = t.components.find((c) => c.type === 'BODY');
  const footer = t.components.find((c) => c.type === 'FOOTER');
  const header = t.components.find((c) => c.type === 'HEADER');
  const buttons = t.components.find((c) => c.type === 'BUTTONS')?.buttons ?? [];
  const examples = body?.example?.body_text?.[0] ?? [];
  const example = body.text.replace(
    /\{\{(\d+)\}\}/g,
    (m, i) => `[${examples[Number(i) - 1] ?? m}]`,
  );
  return {
    elementName: t.name,
    languageCode: t.language,
    category: t.category,
    templateType: 'TEXT',
    vertical: t.name.slice(0, 180),
    content: body.text,
    example,
    header: header?.text,
    footer: footer?.text,
    buttons: buttons.length
      ? JSON.stringify(
          buttons.map((b) => ({
            type: b.type,
            text: b.text,
            url: b.url,
            phone_number: b.phone_number,
          })),
        )
      : undefined,
    enableSample: 'true',
  };
}

/** Base URL without a trailing slash or a pasted `/wa/api/v1` / `/sm/api/v1` path. */
export function gupshupBase(url) {
  return String(url || 'https://api.gupshup.io')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/(wa|sm)(\/api(\/v\d+)?)?$/i, '');
}

export function gupshupDriver(creds, cfg) {
  // The host only (e.g. https://api.gupshup.io): we add /wa/api/v1/… and /sm/api/v1/… ourselves,
  // so a pasted API path on the setting is dropped.
  const base = gupshupBase(cfg.baseUrl);
  const headers = {
    apikey: creds.apiKey,
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json',
  };
  const common = (to) => ({
    channel: 'whatsapp',
    source: digits(creds.source),
    destination: digits(to),
    'src.name': creds.appName,
  });
  /** The app's templates: the App ID endpoint first (newer accounts), then the app-name list. */
  async function listTemplates() {
    const urls = [
      creds.appId && `${base}/wa/app/${encodeURIComponent(creds.appId)}/template`,
      `${base}/sm/api/v1/template/list/${encodeURIComponent(creds.appName)}`,
    ].filter(Boolean);
    let last;
    for (const url of urls) {
      try {
        return (await providerFetch(url, { headers })).json;
      } catch (err) {
        last = err;
        if (!err.status || err.status >= 500) throw err;
      }
    }
    throw last;
  }
  return {
    kind: 'whatsapp',
    async send(msg) {
      if (msg.template) {
        if (!msg.template.gupshupId)
          throw Object.assign(
            new Error('This template has no Gupshup template ID yet. Sync templates first.'),
            { permanent: true },
          );
        const params = (msg.template.components?.[0]?.parameters ?? []).map((p) => p.text);
        const { json } = await providerFetch(`${base}/wa/api/v1/template/msg`, {
          method: 'POST',
          headers,
          body: formBody({
            ...common(msg.to),
            template: JSON.stringify({ id: msg.template.gupshupId, params }),
          }),
        });
        return { externalId: json?.messageId ?? null };
      }
      const { json } = await providerFetch(`${base}/wa/api/v1/msg`, {
        method: 'POST',
        headers,
        body: formBody({ ...common(msg.to), message: JSON.stringify(gupshupMessage(msg)) }),
      });
      if (json?.status && json.status !== 'submitted')
        throw Object.assign(new Error(json.message ?? 'Gupshup refused the message'), {
          permanent: true,
        });
      return { externalId: json?.messageId ?? null };
    },
    async markRead() {},
    async fetchMedia(ref) {
      return providerFetchBinary(ref, { headers: { apikey: creds.apiKey } });
    },
    async createTemplate(t) {
      if (!creds.appId)
        throw new Error(
          'Add your Gupshup App ID in the channel settings to create templates from here',
        );
      const { json } = await providerFetch(
        `${base}/wa/app/${encodeURIComponent(creds.appId)}/template`,
        { method: 'POST', headers, body: formBody(gupshupTemplateForm(t)) },
      );
      return {
        externalId: json?.template?.id ?? null,
        status: String(json?.template?.status ?? 'pending').toLowerCase(),
      };
    },
    async templateStatuses() {
      const json = await listTemplates();
      return (json?.templates ?? []).map((x) => ({
        name: x.elementName,
        language: x.languageCode,
        status: String(x.status ?? '').toLowerCase(),
        category: x.category,
        body: x.data ?? null,
        reason: x.reason ?? null,
        externalId: x.id,
      }));
    },
    async check() {
      const info = {
        address: creds.source ? `+${digits(creds.source)}` : null,
        name: creds.appName,
      };
      // Listing the app's templates proves the key and app name belong together.
      try {
        await listTemplates();
        return info;
      } catch (err) {
        // A key that only the template list refuses may still send (seen with Gupshup's
        // newer accounts): connect, and ask for a test message instead of blocking.
        if (err.status === 401 || err.status === 403)
          return {
            ...info,
            note:
              'Gupshup didn’t let us list this app’s templates with this key, so we couldn’t fully check it. ' +
              'Send a WhatsApp message to your number to confirm it works. To manage templates from here, ' +
              'add the App ID on the channel’s page.',
          };
        throw err;
      }
    },
  };
}
