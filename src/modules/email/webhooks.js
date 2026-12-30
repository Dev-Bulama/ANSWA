/**
 * Business email webhooks, mounted at /webhooks/email (outside session/CSRF, raw bodies).
 * Each endpoint authenticates the sender before reading anything (D-097):
 *
 *   POST /resend                 Svix signature (businessEmail.resend.webhookSecret)
 *   POST /mailgun                HMAC of timestamp+token (businessEmail.mailgun.webhookKey)
 *   POST /postmark               basic auth postmark:<businessEmail.postmark.inboundPassword>
 *   POST /cloudflare/:domainId   our Email Worker's HMAC with the domain's own secret
 *   POST /events/brevo/:token    delivery events (token derived from the server secret)
 *
 * Inbound mail is processed inline (idempotent by Message-ID), so a failure returns 5xx and the
 * provider retries.
 */
import express from 'express';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { hmac, safeEqual } from '../../lib/crypto.js';
import { logger } from '../../lib/logger.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { getSecret } from '../platform/settings.service.js';
import { mailDriver } from '../../adapters/mail/index.js';
import { getProviderFetch } from '../../adapters/http.js';
import {
  verifySvix,
  verifyMailgun,
  verifyBasic,
  verifyWorker,
  parseMime,
  parsePostmark,
  parseResendEmail,
  readBody,
} from '../../adapters/mail/inbound.js';
import { receiveEmail } from './receive.js';
import { recordDeliveryEvent } from './deliverability.js';

export const emailWebhooksRouter = express.Router();
const raw = express.raw({ type: '*/*', limit: '30mb' });
emailWebhooksRouter.use(rateLimit({ name: 'email-webhooks', limit: 600, windowSec: 60 }));

export const eventsToken = () =>
  hmac(`email-events:${env.SESSION_SECRET || 'dev'}`, 'events').slice(0, 32);

/**
 * Remember what happened to an incoming-mail webhook (Admin → Business Email shows the last ones):
 * that is the only way to see why mail "doesn't arrive" without reading the server logs (D-103).
 */
export async function logInbound(provider, result, { recipient, sender, detail } = {}) {
  const cut = (v, n) => (v == null ? null : String(v).slice(0, n));
  try {
    await db('email_inbound_log').insert({
      provider,
      result,
      recipient: cut(recipient, 320),
      sender: cut(sender, 320),
      detail: cut(detail, 500),
    });
    const old = await db('email_inbound_log').orderBy('id', 'desc').offset(200).first('id');
    if (old) await db('email_inbound_log').where('id', '<=', old.id).del();
  } catch (err) {
    logger.warn({ err: err.message }, 'could not log inbound email');
  }
}

const deny = async (res, provider, detail) => {
  await logInbound(provider, 'rejected', { detail });
  return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Bad signature' } });
};

/** What receiveEmail() returned, as a log result. */
function outcome(out) {
  if (!out || typeof out !== 'object') return null;
  if (out.dropped) return `dropped_${out.dropped}`;
  if (out.duplicate) return 'duplicate';
  if (out.forwarded) return 'forwarded';
  return out.status ?? null;
}

/** receiveEmail() plus a log line saying where the message went. */
async function receive(provider, email) {
  const out = await receiveEmail(email);
  const to = [
    ...new Set([...(email.envelopeTo ?? []), ...(email.to ?? []).map((x) => x?.address ?? x)]),
  ];
  await logInbound(provider, outcome(out) ?? 'received', {
    recipient: to.join(', '),
    sender: email.from?.address ?? email.from,
  });
  return out;
}

async function handle(res, fn, provider = null) {
  try {
    const out = await fn();
    res.json({
      ok: true,
      ...(out && typeof out === 'object'
        ? { result: out.status ?? out.dropped ?? (out.duplicate ? 'duplicate' : 'ok') }
        : {}),
    });
  } catch (err) {
    logger.error({ err: err.message }, 'email webhook failed');
    if (provider) await logInbound(provider, 'error', { detail: err.message });
    res.status(500).json({ error: { code: 'EMAIL_WEBHOOK_FAILED', message: 'Try again' } });
  }
}

// ---------------------------------------------------------------- Resend

async function resendAttachments(list) {
  const out = [];
  for (const a of list) {
    let content = a.content ? Buffer.from(a.content, 'base64') : null;
    if (!content && a.download_url) {
      const r = await getProviderFetch()(a.download_url, { signal: AbortSignal.timeout(20_000) });
      if (r.ok) content = Buffer.from(await r.arrayBuffer());
    }
    if (content)
      out.push({
        filename: a.filename || 'attachment',
        contentType: a.content_type || 'application/octet-stream',
        size: a.size ?? content.length,
        content,
        contentId: a.content_id ?? null,
        inline: a.content_disposition === 'inline',
      });
  }
  return out;
}

emailWebhooksRouter.post('/resend', raw, async (req, res) => {
  const secret = await getSecret('businessEmail.resend.webhookSecret');
  if (!verifySvix(req.body, req.headers, secret))
    return deny(
      res,
      'resend',
      secret
        ? 'Signature didn’t match: the Resend webhook signing secret in Admin → Business Email is wrong'
        : 'No Resend webhook signing secret saved in Admin → Business Email',
    );
  const ev = JSON.parse(req.body.toString('utf8') || '{}');
  const data = ev.data ?? {};
  return handle(
    res,
    async () => {
      if (ev.type === 'email.received') {
        const driver = await mailDriver('resend');
        const full = await driver.fetchInbound(data.email_id ?? data.id);
        const email = parseResendEmail(full, await resendAttachments(full.attachments ?? []));
        if (data.to)
          email.envelopeTo = [
            ...new Set([
              ...email.envelopeTo,
              ...[].concat(data.to).map((x) => String(x).toLowerCase()),
            ]),
          ];
        return receive('resend', email);
      }
      const type = {
        'email.delivered': 'delivered',
        'email.bounced': 'bounce',
        'email.complained': 'complaint',
      }[ev.type];
      if (type)
        await recordDeliveryEvent({
          providerId: data.email_id,
          type,
          recipient: [].concat(data.to ?? [])[0],
          detail: data.bounce?.message ?? null,
        });
      return null;
    },
    'resend',
  );
});

// ---------------------------------------------------------------- Mailgun

emailWebhooksRouter.post('/mailgun', raw, async (req, res) => {
  const key = await getSecret('businessEmail.mailgun.webhookKey');
  const body = await readBody(req.body, req.headers['content-type']);
  const sig = body.signature && typeof body.signature === 'object' ? body.signature : body;
  if (!verifyMailgun({ timestamp: sig.timestamp, token: sig.token, signature: sig.signature }, key))
    return deny(
      res,
      'mailgun',
      key
        ? 'Signature didn’t match: the Mailgun HTTP webhook signing key in Admin → Business Email is wrong'
        : 'No Mailgun webhook signing key saved in Admin → Business Email',
    );
  return handle(
    res,
    async () => {
      if (body['event-data']) {
        const e = body['event-data'];
        const type =
          e.event === 'delivered'
            ? 'delivered'
            : e.event === 'complained'
              ? 'complaint'
              : e.event === 'failed' && e.severity === 'permanent'
                ? 'bounce'
                : null;
        if (type)
          await recordDeliveryEvent({
            providerId: e.message?.headers?.['message-id'],
            type,
            recipient: e.recipient,
            detail: e['delivery-status']?.description || e['delivery-status']?.message || null,
          });
        return null;
      }
      const driver = await mailDriver('mailgun');
      const mime = await driver.fetchStored(body['message-url']);
      const email = await parseMime(mime, {
        provider: 'mailgun',
        providerId: body['Message-Id'] ?? null,
        envelopeTo: [body.recipient].filter(Boolean),
      });
      return receive('mailgun', email);
    },
    'mailgun',
  );
});

// ---------------------------------------------------------------- Postmark

emailWebhooksRouter.post('/postmark', raw, async (req, res) => {
  const password = await getSecret('businessEmail.postmark.inboundPassword');
  if (!verifyBasic(req.headers.authorization, 'postmark', password))
    return deny(
      res,
      'postmark',
      password
        ? 'Password didn’t match the Postmark inbound password in Admin → Business Email'
        : 'No Postmark inbound password saved in Admin → Business Email',
    );
  const j = JSON.parse(req.body.toString('utf8') || '{}');
  return handle(
    res,
    async () => {
      if (
        j.RecordType === 'Bounce' &&
        ['HardBounce', 'BadEmailAddress', 'ManuallyDeactivated'].includes(j.Type)
      )
        return recordDeliveryEvent({
          providerId: j.MessageID,
          type: 'bounce',
          recipient: j.Email,
          detail: j.Description,
        });
      if (j.RecordType === 'SpamComplaint')
        return recordDeliveryEvent({
          providerId: j.MessageID,
          type: 'complaint',
          recipient: j.Email,
        });
      if (j.RecordType === 'Delivery')
        return recordDeliveryEvent({
          providerId: j.MessageID,
          type: 'delivered',
          recipient: j.Recipient,
        });
      if (j.RecordType) return null;
      return receive('postmark', parsePostmark(j));
    },
    'postmark',
  );
});

// ---------------------------------------------------------------- Cloudflare Email Worker

emailWebhooksRouter.post('/cloudflare/:domainId', raw, async (req, res) => {
  const d = await db('email_domains')
    .where({ public_id: String(req.params.domainId) })
    .first();
  if (!d || !verifyWorker(req.body, req.headers, d.inbound_secret))
    return deny(
      res,
      'cloudflare',
      d ? 'Worker signature didn’t match' : 'Unknown domain in the worker URL',
    );
  return handle(
    res,
    async () => {
      const email = await parseMime(req.body, {
        provider: 'cloudflare',
        envelopeTo: [req.headers['x-envelope-to']].filter(Boolean).map(String),
      });
      return receive('cloudflare', email);
    },
    'cloudflare',
  );
});

// ---------------------------------------------------------------- Brevo events

emailWebhooksRouter.post('/events/brevo/:token', raw, async (req, res) => {
  if (!safeEqual(String(req.params.token), eventsToken()))
    return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Bad signature' } });
  const j = JSON.parse(req.body.toString('utf8') || '{}');
  const type = {
    hard_bounce: 'bounce',
    spam: 'complaint',
    complaint: 'complaint',
    delivered: 'delivered',
  }[j.event];
  return handle(res, async () =>
    type
      ? recordDeliveryEvent({
          providerId: j['message-id'],
          type,
          recipient: j.email,
          detail: j.reason ?? null,
        })
      : null,
  );
});

// ---------------------------------------------------------------- Platform sender events (D-215)

/** Token for the platform email service's events URL (Admin → Settings → Email). */
export const platformEventsToken = () =>
  hmac(`platform-email-events:${env.SESSION_SECRET || 'dev'}`, 'events').slice(0, 32);

const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com$/;

emailWebhooksRouter.post('/events/platform/:token', raw, async (req, res) => {
  if (!safeEqual(String(req.params.token), platformEventsToken()))
    return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Bad token' } });
  let j;
  try {
    j = JSON.parse(req.body.toString('utf8') || '{}');
  } catch {
    return res.status(400).json({ error: { code: 'BAD_JSON', message: 'Send JSON' } });
  }
  // Amazon SNS asks once to confirm the subscription: visit its SubscribeURL (Amazon hosts only).
  if (j.Type === 'SubscriptionConfirmation' && j.SubscribeURL) {
    let url;
    try {
      url = new URL(j.SubscribeURL);
    } catch {
      url = null;
    }
    if (url?.protocol === 'https:' && SNS_HOST.test(url.hostname))
      await getProviderFetch()(url.toString()).catch((err) =>
        logger.warn({ err: err.message }, 'sns subscription confirm failed'),
      );
    return res.json({ ok: true });
  }
  const { parsePlatformEvents, recordCampaignEvent } = await import('../campaigns/email.js');
  // Mailgun and Resend may batch; accept a list too.
  const events = (Array.isArray(j) ? j : [j]).flatMap(parsePlatformEvents);
  return handle(res, async () => {
    for (const e of events) await recordCampaignEvent(e);
    return null;
  });
});

/** The Email Worker a business pastes into Cloudflare (Workers → Email Workers) for inbound mail. */
export function workerScript() {
  return `// Forwards every email for your domain to your team inbox.
// Settings → Variables: WEBHOOK_URL and SECRET (copy both from your dashboard).
export default {
  async email(message, env) {
    const raw = new Uint8Array(await new Response(message.raw).arrayBuffer());
    const ts = String(Math.floor(Date.now() / 1000));
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(env.SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const prefix = enc.encode(ts + '.');
    const data = new Uint8Array(prefix.length + raw.length);
    data.set(prefix);
    data.set(raw, prefix.length);
    const sig = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, data))]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    const res = await fetch(env.WEBHOOK_URL, {
      method: 'POST',
      headers: {
        'content-type': 'message/rfc822',
        'x-mail-timestamp': ts,
        'x-mail-signature': sig,
        'x-envelope-to': message.to,
        'x-envelope-from': message.from,
      },
      body: raw,
    });
    if (!res.ok) message.setReject('Temporary problem, please try again later');
  },
};
`;
}
