/**
 * WhatsApp Cloud API (Meta) + Messenger/Instagram via the Graph API.
 * Graph base URL and version come from Admin → Messaging (never hardcoded).
 *
 * Normalised inbound events (shared by every channel adapter):
 *   { kind: 'message', externalId, address, from, name, at, type, text, media?: {ref, mime, filename, caption}, buttonId? }
 *   { kind: 'status', externalId, address, status: 'sent'|'delivered'|'read'|'failed', error? }
 */
import crypto from 'node:crypto';
import { providerFetch, providerFetchBinary } from '../http.js';

/** X-Hub-Signature-256: "sha256=" + hex HMAC-SHA256(appSecret, raw body). */
export function verifyMetaSignature(rawBody, header, appSecret) {
  if (!appSecret || !header || !String(header).startsWith('sha256=')) return false;
  const expected = `sha256=${crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(String(header));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const MEDIA_TYPES = ['image', 'audio', 'video', 'document', 'sticker'];

/** Parse a WhatsApp Business Account webhook (Cloud API, also used by 360dialog). */
export function parseWhatsAppWebhook(body) {
  const out = [];
  for (const entry of body?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change.value ?? {};
      const address = v.metadata?.phone_number_id ?? null;
      const names = Object.fromEntries(
        (v.contacts ?? []).map((c) => [c.wa_id, c.profile?.name ?? null]),
      );
      for (const m of v.messages ?? []) {
        const ev = {
          kind: 'message',
          externalId: m.id,
          address,
          from: m.from,
          name: names[m.from] ?? null,
          at: m.timestamp ? new Date(Number(m.timestamp) * 1000) : new Date(),
          type: m.type,
          text: null,
        };
        if (m.type === 'text') ev.text = m.text?.body ?? '';
        else if (MEDIA_TYPES.includes(m.type)) {
          const media = m[m.type] ?? {};
          ev.media = {
            ref: media.id,
            mime: media.mime_type ?? null,
            filename: media.filename ?? null,
            caption: media.caption ?? null,
          };
          ev.text = media.caption ?? null;
        } else if (m.type === 'interactive' && m.interactive?.type === 'nfm_reply') {
          // A completed WhatsApp Flow (D-143): the answers are a JSON string.
          let reply;
          try {
            reply = JSON.parse(m.interactive.nfm_reply?.response_json ?? '{}');
          } catch {
            reply = {};
          }
          ev.type = 'text';
          ev.text = m.interactive.nfm_reply?.body || 'Sent';
          ev.formReply = reply;
        } else if (m.type === 'order') {
          // A cart sent from the WhatsApp catalogue (D-143).
          ev.type = 'text';
          ev.order = {
            catalogId: m.order?.catalog_id ?? null,
            note: m.order?.text ?? null,
            items: (m.order?.product_items ?? []).map((x) => ({
              retailerId: String(x.product_retailer_id ?? ''),
              qty: Number(x.quantity) || 1,
              price: x.item_price ?? null,
              currency: x.currency ?? null,
            })),
          };
          ev.text = m.order?.text || 'Sent an order from your catalogue';
        } else if (m.type === 'interactive') {
          const r = m.interactive?.button_reply ?? m.interactive?.list_reply ?? {};
          ev.type = 'text';
          ev.text = r.title ?? '';
          ev.buttonId = r.id ?? null;
          ev.tapped = true;
        } else if (m.type === 'button') {
          ev.type = 'text';
          ev.text = m.button?.text ?? '';
          ev.buttonId = m.button?.payload ?? null;
          ev.tapped = true;
        } else if (m.type === 'location') {
          ev.text = `📍 ${m.location?.name ?? 'Location'} (${m.location?.latitude}, ${m.location?.longitude})`;
          ev.type = 'text';
        } else {
          ev.type = 'unsupported';
          ev.text = null;
        }
        // The message a button tap answers (Gupshup's Meta format adds its own id as gs_id), so
        // a tap whose id was lost can still be matched to the buttons we sent (D-168).
        const ctxId = m.context?.gs_id ?? m.context?.id ?? null;
        if (ctxId) ev.contextId = String(ctxId);
        // A chat started from a click-to-WhatsApp ad (D-216).
        if (m.referral?.source_id || m.referral?.source_url)
          ev.referral = {
            sourceId: m.referral.source_id ? String(m.referral.source_id) : null,
            sourceType: m.referral.source_type ?? null,
            sourceUrl: m.referral.source_url ?? null,
            headline: m.referral.headline ?? null,
            body: m.referral.body ?? null,
            clickId: m.referral.ctwa_clid ?? null,
          };
        out.push(ev);
      }
      for (const s of v.statuses ?? []) {
        out.push({
          kind: 'status',
          externalId: s.id,
          address,
          status: s.status,
          error: s.errors?.[0]?.title ?? s.errors?.[0]?.message ?? null,
        });
      }
    }
  }
  return out;
}

/** Messenger (object=page) and Instagram (object=instagram) webhooks. */
export function parseMessengerWebhook(body) {
  const out = [];
  for (const entry of body?.entry ?? []) {
    for (const ev of entry.messaging ?? []) {
      if (ev.message && !ev.message.is_echo) {
        const att = ev.message.attachments?.[0];
        out.push({
          kind: 'message',
          externalId: ev.message.mid,
          address: ev.recipient?.id,
          from: ev.sender?.id,
          name: null,
          at: ev.timestamp ? new Date(ev.timestamp) : new Date(),
          type: att
            ? att.type === 'image'
              ? 'image'
              : att.type === 'audio'
                ? 'audio'
                : 'document'
            : 'text',
          text: ev.message.text ?? null,
          media: att?.payload?.url
            ? { ref: att.payload.url, mime: null, filename: null, caption: null }
            : undefined,
          buttonId: ev.message.quick_reply?.payload ?? null,
        });
      } else if (ev.postback) {
        out.push({
          kind: 'message',
          externalId: `${ev.sender?.id}:${ev.timestamp}`,
          address: ev.recipient?.id,
          from: ev.sender?.id,
          name: null,
          at: new Date(ev.timestamp ?? Date.now()),
          type: 'text',
          text: ev.postback.title ?? '',
          buttonId: ev.postback.payload,
        });
      }
    }
  }
  return out;
}

export function metaWhatsAppDriver(creds, cfg) {
  const base = `${cfg.graphBase.replace(/\/+$/, '')}/${cfg.graphVersion}`;
  const headers = {
    authorization: `Bearer ${creds.accessToken}`,
    'content-type': 'application/json',
  };
  const post = (path, body) =>
    providerFetch(`${base}/${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  return {
    kind: 'whatsapp',
    async send(msg) {
      const { json } = await post(`${creds.phoneNumberId}/messages`, waPayload(msg));
      return { externalId: json?.messages?.[0]?.id ?? null };
    },
    async markRead(externalId) {
      await post(`${creds.phoneNumberId}/messages`, {
        messaging_product: 'whatsapp',
        status: 'read',
        message_id: externalId,
      }).catch(() => {});
    },
    async fetchMedia(ref) {
      const { json } = await providerFetch(`${base}/${ref}`, { headers });
      const file = await providerFetchBinary(json.url, {
        headers: { authorization: headers.authorization },
      });
      return { buffer: file.buffer, mime: json.mime_type ?? file.mime };
    },
    /**
     * Create and publish a WhatsApp Flow (D-143). Meta answers with validation errors when the
     * Flow JSON is wrong; we treat any as a failure (the form falls back to a link).
     */
    async createFlow({ name, categories, flowJson }) {
      const { json } = await post(`${creds.wabaId}/flows`, {
        name,
        categories,
        flow_json: JSON.stringify(flowJson),
        publish: true,
      });
      const errors = json?.validation_errors ?? [];
      if (!json?.id || errors.length)
        throw Object.assign(
          new Error(
            `WhatsApp didn’t accept the form: ${errors[0]?.message ?? errors[0]?.error ?? 'no flow id'}`,
          ),
          { permanent: true },
        );
      return { id: String(json.id) };
    },
    async createTemplate(t) {
      const { json } = await post(`${creds.wabaId}/message_templates`, {
        name: t.name,
        language: t.language,
        category: t.category,
        components: t.components,
      });
      return { externalId: json?.id ?? null, status: (json?.status ?? 'PENDING').toLowerCase() };
    },
    async templateStatuses() {
      const { json } = await providerFetch(
        `${base}/${creds.wabaId}/message_templates?fields=name,language,status,rejected_reason,id&limit=200`,
        { headers },
      );
      return (json?.data ?? []).map((x) => ({
        name: x.name,
        language: x.language,
        status: String(x.status).toLowerCase(),
        reason: x.rejected_reason && x.rejected_reason !== 'NONE' ? x.rejected_reason : null,
        externalId: x.id,
      }));
    },
    async check() {
      const { json } = await providerFetch(
        `${base}/${creds.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`,
        { headers },
      );
      return { address: json?.display_phone_number ?? null, name: json?.verified_name ?? null };
    },
  };
}

/** Cloud API message body from our neutral message. */
export function waPayload(msg) {
  const p = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: String(msg.to).replace(/^\+/, ''),
  };
  if (msg.template)
    return {
      ...p,
      type: 'template',
      template: {
        name: msg.template.name,
        language: { code: msg.template.language },
        components: msg.template.components ?? [],
      },
    };
  // A form as a WhatsApp Flow (D-143).
  if (msg.flow)
    return {
      ...p,
      type: 'interactive',
      interactive: {
        type: 'flow',
        ...(msg.flow.header
          ? { header: { type: 'text', text: msg.flow.header.slice(0, 60) } }
          : {}),
        body: { text: String(msg.text || msg.flow.header || 'Form').slice(0, 1024) },
        action: {
          name: 'flow',
          parameters: {
            flow_message_version: '3',
            flow_token: msg.flow.token,
            flow_id: msg.flow.id,
            flow_cta: msg.flow.cta.slice(0, 30),
            flow_action: 'navigate',
            flow_action_payload: { screen: 'FORM' },
          },
        },
      },
    };
  // Products from the business's WhatsApp catalogue (D-143): one, or a list of up to 30.
  if (msg.products?.items?.length) {
    const items = msg.products.items.slice(0, 30);
    if (items.length === 1)
      return {
        ...p,
        type: 'interactive',
        interactive: {
          type: 'product',
          ...(msg.text ? { body: { text: msg.text.slice(0, 1024) } } : {}),
          action: { catalog_id: msg.products.catalogId, product_retailer_id: items[0] },
        },
      };
    return {
      ...p,
      type: 'interactive',
      interactive: {
        type: 'product_list',
        header: { type: 'text', text: String(msg.products.header || 'Our products').slice(0, 60) },
        body: {
          text: String(msg.text || 'Tap to see the details and add to your cart.').slice(0, 1024),
        },
        action: {
          catalog_id: msg.products.catalogId,
          sections: [
            {
              title: String(msg.products.header || 'Products').slice(0, 24),
              product_items: items.map((id) => ({ product_retailer_id: id })),
            },
          ],
        },
      },
    };
  }
  if (msg.buttons?.length)
    return {
      ...p,
      type: 'interactive',
      interactive: {
        type: 'button',
        // A product card (D-133): the photo sits above the text and buttons.
        ...(msg.media?.mime?.startsWith('image/')
          ? { header: { type: 'image', image: { link: msg.media.url } } }
          : {}),
        body: { text: msg.text.slice(0, 1024) },
        action: {
          buttons: msg.buttons.slice(0, 3).map((b) => ({
            type: 'reply',
            reply: { id: b.id.slice(0, 256), title: b.title.slice(0, 20) },
          })),
        },
      },
    };
  if (msg.media) {
    const kind = msg.media.mime?.startsWith('image/')
      ? 'image'
      : msg.media.mime?.startsWith('audio/')
        ? 'audio'
        : msg.media.mime?.startsWith('video/')
          ? 'video'
          : 'document';
    const media = { link: msg.media.url };
    if (kind !== 'audio' && msg.text) media.caption = msg.text.slice(0, 1024);
    if (kind === 'document') media.filename = msg.media.filename ?? 'file';
    return { ...p, type: kind, [kind]: media };
  }
  return {
    ...p,
    type: 'text',
    text: { body: String(msg.text).slice(0, 4096), preview_url: false },
  };
}

/** Messenger/Instagram generic template: photo, title, subtitle and up to 3 postback buttons. */
export function messengerCard(msg) {
  const [title, ...rest] = String(msg.text ?? '')
    .replace(/\*/g, '')
    .split('\n');
  return {
    attachment: {
      type: 'template',
      payload: {
        template_type: 'generic',
        elements: [
          {
            title: title.slice(0, 80) || 'Product',
            subtitle: rest.join(' · ').slice(0, 80) || undefined,
            ...(msg.media?.url ? { image_url: msg.media.url } : {}),
            buttons: (msg.buttons ?? []).slice(0, 3).map((b) => ({
              type: 'postback',
              title: b.title.slice(0, 20),
              payload: b.id,
            })),
          },
        ],
      },
    },
  };
}

export function metaMessengerDriver(creds, cfg, kind) {
  const base = `${cfg.graphBase.replace(/\/+$/, '')}/${cfg.graphVersion}`;
  const headers = {
    authorization: `Bearer ${creds.pageToken}`,
    'content-type': 'application/json',
  };
  return {
    kind,
    async check() {
      const { json } = await providerFetch(`${base}/me?fields=id,name`, { headers });
      return { ok: true, name: json?.name ?? null };
    },
    async send(msg) {
      const message = msg.card
        ? messengerCard(msg)
        : msg.media
          ? {
              attachment: {
                type: msg.media.mime?.startsWith('image/') ? 'image' : 'file',
                payload: { url: msg.media.url },
              },
            }
          : { text: String(msg.text).slice(0, 2000) };
      if (msg.buttons?.length && !msg.media && !msg.card)
        message.quick_replies = msg.buttons
          .slice(0, 13)
          .map((b) => ({ content_type: 'text', title: b.title.slice(0, 20), payload: b.id }));
      const { json } = await providerFetch(`${base}/me/messages`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ recipient: { id: msg.to }, messaging_type: 'RESPONSE', message }),
      });
      return { externalId: json?.message_id ?? null };
    },
    async fetchMedia(ref) {
      return providerFetchBinary(ref);
    },
  };
}

/**
 * WhatsApp Embedded Signup (Tech Provider flow): exchange the code from the
 * FB.login() popup for a business token, subscribe our app to the customer's
 * WABA webhooks and register the phone number for Cloud API messaging.
 */
export function metaSignup(cfg, { appId, appSecret }) {
  const base = `${cfg.graphBase.replace(/\/+$/, '')}/${cfg.graphVersion}`;
  return {
    async exchangeCode(code) {
      const q = new URLSearchParams({ client_id: appId, client_secret: appSecret, code });
      const { json } = await providerFetch(`${base}/oauth/access_token?${q}`);
      if (!json?.access_token) throw new Error('Meta did not return an access token');
      return json.access_token;
    },
    async subscribeApp(wabaId, token) {
      await providerFetch(`${base}/${wabaId}/subscribed_apps`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
      });
    },
    async registerPhone(phoneNumberId, token, pin) {
      await providerFetch(`${base}/${phoneNumberId}/register`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', pin }),
      });
    },
  };
}
