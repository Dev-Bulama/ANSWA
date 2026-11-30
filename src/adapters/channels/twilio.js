/**
 * Twilio Programmable Messaging (SMS and WhatsApp senders).
 * Webhook signature: base64 HMAC-SHA1(authToken, fullUrl + concat(sorted POST key+value)).
 */
import crypto from 'node:crypto';
import { providerFetch, providerFetchBinary, formBody } from '../http.js';

export function twilioSignature(authToken, url, params) {
  const data =
    url +
    Object.keys(params)
      .sort()
      .map((k) => `${k}${params[k]}`)
      .join('');
  return crypto.createHmac('sha1', authToken).update(Buffer.from(data, 'utf8')).digest('base64');
}

export function verifyTwilioSignature(authToken, url, params, header) {
  if (!authToken || !header) return false;
  const a = Buffer.from(twilioSignature(authToken, url, params));
  const b = Buffer.from(String(header));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const strip = (s) => String(s ?? '').replace(/^whatsapp:/, '');

/** Inbound message or status callback (form fields). */
export function parseTwilioWebhook(p) {
  if (p.MessageStatus && !p.Body && !p.NumMedia) {
    const map = {
      queued: 'sent',
      accepted: 'sent',
      sending: 'sent',
      sent: 'sent',
      delivered: 'delivered',
      read: 'read',
      failed: 'failed',
      undelivered: 'failed',
    };
    return [
      {
        kind: 'status',
        externalId: p.MessageSid,
        address: strip(p.From),
        status: map[p.MessageStatus] ?? 'sent',
        error: p.ErrorCode ? `Twilio error ${p.ErrorCode}` : null,
      },
    ];
  }
  const n = Number(p.NumMedia ?? 0);
  const media =
    n > 0
      ? {
          ref: p.MediaUrl0,
          mime: p.MediaContentType0 ?? null,
          filename: null,
          caption: p.Body || null,
        }
      : undefined;
  return [
    {
      kind: 'message',
      externalId: p.MessageSid ?? p.SmsMessageSid,
      address: strip(p.To),
      from: strip(p.From),
      name: p.ProfileName ?? null,
      at: new Date(),
      type: media
        ? media.mime?.startsWith('image/')
          ? 'image'
          : media.mime?.startsWith('audio/')
            ? 'audio'
            : 'document'
        : 'text',
      text: p.Body ?? null,
      media,
      buttonId: p.ButtonPayload ?? null,
    },
  ];
}

export function twilioDriver(creds, cfg, kind) {
  const auth = `Basic ${Buffer.from(`${creds.accountSid}:${creds.authToken}`).toString('base64')}`;
  const base = `${cfg.apiBase.replace(/\/+$/, '')}/Accounts/${creds.accountSid}`;
  const wa = kind === 'whatsapp';
  const addr = (n) => (wa ? `whatsapp:${n}` : n);
  return {
    kind,
    async send(msg) {
      const body = {
        To: addr(msg.to),
        Body: msg.text ?? undefined,
        MediaUrl: msg.media?.url,
        StatusCallback: msg.statusCallback,
      };
      if (creds.messagingServiceSid && !wa) body.MessagingServiceSid = creds.messagingServiceSid;
      else body.From = addr(creds.from);
      if (msg.template?.contentSid) {
        body.ContentSid = msg.template.contentSid;
        body.ContentVariables = JSON.stringify(msg.template.variables ?? {});
        delete body.Body;
      }
      const { json } = await providerFetch(`${base}/Messages.json`, {
        method: 'POST',
        headers: { authorization: auth, 'content-type': 'application/x-www-form-urlencoded' },
        body: formBody(body),
      });
      return { externalId: json?.sid ?? null };
    },
    async fetchMedia(ref) {
      return providerFetchBinary(ref, { headers: { authorization: auth } });
    },
    async check() {
      const { json } = await providerFetch(`${base}.json`, { headers: { authorization: auth } });
      return { address: creds.from ?? null, name: json?.friendly_name ?? null };
    },
    /** A2P 10DLC / toll-free calls go through the Messaging v1 API (see sms registration service). */
    auth,
  };
}

/** Toll-free verification request (Messaging v1). Field names per Twilio's Tollfree Verifications API. */
export async function twilioTollfreeVerification(creds, cfg, d) {
  const auth = `Basic ${Buffer.from(`${creds.accountSid}:${creds.authToken}`).toString('base64')}`;
  const { json } = await providerFetch(
    `${cfg.messagingBase.replace(/\/+$/, '')}/Tollfree/Verifications`,
    {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/x-www-form-urlencoded' },
      body: formBody({
        TollfreePhoneNumberSid: d.phoneNumberSid,
        BusinessName: d.businessName,
        BusinessWebsite: d.website,
        NotificationEmail: d.email,
        UseCaseCategories: d.useCase,
        UseCaseSummary: d.description,
        ProductionMessageSample: d.sampleMessages?.[0],
        OptInImageUrls: d.optInImageUrl,
        OptInType: d.optInType ?? 'WEB_FORM',
        MessageVolume: d.monthlyVolume,
        BusinessStreetAddress: d.address?.street,
        BusinessCity: d.address?.city,
        BusinessStateProvinceRegion: d.address?.region,
        BusinessPostalCode: d.address?.postalCode,
        BusinessCountry: d.address?.country ?? 'US',
        BusinessContactFirstName: d.contact?.firstName,
        BusinessContactLastName: d.contact?.lastName,
        BusinessContactEmail: d.contact?.email ?? d.email,
        BusinessContactPhone: d.contact?.phone,
      }),
    },
  );
  return { id: json?.sid ?? null, status: String(json?.status ?? 'PENDING_REVIEW').toLowerCase() };
}
