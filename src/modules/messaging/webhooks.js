/**
 * Inbound provider webhooks (mounted at /webhooks, outside session/CSRF).
 * Every endpoint authenticates the sender (HMAC signature, per-channel secret
 * header or secret path segment), stores each event once and answers fast;
 * the `messaging.inbound` job does the real work.
 */
import crypto from 'node:crypto';
import express from 'express';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { getSecret } from '../platform/settings.service.js';
import { channelCredentials } from '../../adapters/channels/index.js';
import {
  verifyMetaSignature,
  parseWhatsAppWebhook,
  parseMessengerWebhook,
} from '../../adapters/channels/meta.js';
import { verifyTwilioSignature, parseTwilioWebhook } from '../../adapters/channels/twilio.js';
import { handleLeadgen, intake, googleRaw, sourceCredential } from '../receptionist/leads.js';
import {
  parseTermiiWebhook,
  parseAfricasTalkingWebhook,
} from '../../adapters/channels/sms-africa.js';
import { parseTelegramUpdate } from '../../adapters/channels/telegram.js';
import { parseLineWebhook, verifyLineSignature } from '../../adapters/channels/line.js';
import { parseViberCallback, verifyViberSignature } from '../../adapters/channels/viber.js';
import { parseGupshupWebhook } from '../../adapters/channels/gupshup.js';
import { recordInbound } from './inbound.js';
import { parseCommentWebhook, recordComments } from '../social/service.js';

export const webhooksRouter = express.Router();
const raw = express.raw({ type: '*/*', limit: '2mb' });
const form = express.urlencoded({ extended: false, limit: '1mb' });
const jsonBody = express.json({ limit: '2mb' });
webhooksRouter.use(rateLimit({ name: 'webhooks', limit: 600, windowSec: 60 }));

const same = (a, b) => {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
};

const channelByPublicId = (id) =>
  db('channels')
    .where({ public_id: String(id) })
    .whereNot({ status: 'disconnected' })
    .first();

async function store(provider, channel, events) {
  let n = 0;
  for (const ev of events) if (await recordInbound(provider, channel.id, ev)) n++;
  return n;
}

const handle = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    logger.error({ err, path: req.path }, 'webhook failed');
    if (!res.headersSent) res.status(500).json({ ok: false });
  }
};

/* ---------------- Meta (platform app: WhatsApp Embedded Signup, Messenger, Instagram) ---------------- */

function verifyChallenge(token) {
  return (req, res) => {
    if (
      req.query['hub.mode'] === 'subscribe' &&
      token &&
      same(req.query['hub.verify_token'], token)
    ) {
      return res.type('text/plain').send(String(req.query['hub.challenge'] ?? ''));
    }
    res.sendStatus(403);
  };
}

webhooksRouter.get(
  '/meta',
  handle(async (req, res) =>
    verifyChallenge(await getSecret('messaging.meta.webhookVerifyToken'))(req, res),
  ),
);

webhooksRouter.post(
  '/meta',
  raw,
  handle(async (req, res) => {
    const secret = await getSecret('messaging.meta.appSecret');
    if (!verifyMetaSignature(req.body, req.get('x-hub-signature-256'), secret))
      return res.sendStatus(401);
    const body = JSON.parse(req.body.toString('utf8') || '{}');
    // Facebook Lead Ads arrive on the same Page subscription (field "leadgen").
    if (body.object === 'page')
      for (const entry of body.entry ?? [])
        for (const change of entry.changes ?? [])
          if (change.field === 'leadgen') await handleLeadgen(change);
    // New comments on Page posts (field "feed") and Instagram media ("comments"): AI replies (D-124).
    if (body.object === 'page' || body.object === 'instagram')
      await recordComments(parseCommentWebhook(body));
    const parsed =
      body.object === 'whatsapp_business_account'
        ? { type: 'whatsapp', events: parseWhatsAppWebhook(body) }
        : body.object === 'page'
          ? { type: 'messenger', events: parseMessengerWebhook(body) }
          : body.object === 'instagram'
            ? { type: 'instagram', events: parseMessengerWebhook(body) }
            : { type: null, events: [] };
    // One webhook serves every tenant: route each event by phone number / page id.
    for (const ev of parsed.events) {
      let channel = ev.address
        ? await db('channels')
            .where({ type: parsed.type, provider: 'meta', external_id: String(ev.address) })
            .whereNot({ status: 'disconnected' })
            .first()
        : null;
      if (!channel && ev.kind === 'status') {
        const m = await db('messages')
          .where({ external_id: ev.externalId })
          .first('conversation_id');
        const conv = m
          ? await db('conversations').where({ id: m.conversation_id }).first('channel_id')
          : null;
        channel = conv ? await db('channels').where({ id: conv.channel_id }).first() : null;
      }
      if (channel) await recordInbound('meta', channel.id, ev);
    }
    res.sendStatus(200);
  }),
);

/* ---------------- WhatsApp with your own Meta app (manual setup) ---------------- */

webhooksRouter.get(
  '/whatsapp/:channel',
  handle(async (req, res) => {
    const channel = await channelByPublicId(req.params.channel);
    if (!channel || channel.provider !== 'manual') return res.sendStatus(404);
    verifyChallenge(channelCredentials(channel).verifyToken)(req, res);
  }),
);

webhooksRouter.post(
  '/whatsapp/:channel',
  raw,
  handle(async (req, res) => {
    const channel = await channelByPublicId(req.params.channel);
    if (!channel || channel.provider !== 'manual') return res.sendStatus(404);
    if (
      !verifyMetaSignature(
        req.body,
        req.get('x-hub-signature-256'),
        channelCredentials(channel).appSecret,
      )
    )
      return res.sendStatus(401);
    await store(
      'meta',
      channel,
      parseWhatsAppWebhook(JSON.parse(req.body.toString('utf8') || '{}')),
    );
    res.sendStatus(200);
  }),
);

/* ---------------- 360dialog (secret in the URL we register with them) ---------------- */

webhooksRouter.post(
  '/360dialog/:channel/:secret',
  jsonBody,
  handle(async (req, res) => {
    const channel = await channelByPublicId(req.params.channel);
    if (
      !channel ||
      channel.provider !== 'dialog360' ||
      !same(req.params.secret, channel.webhook_secret)
    )
      return res.sendStatus(404);
    await store('dialog360', channel, parseWhatsAppWebhook(req.body));
    res.sendStatus(200);
  }),
);

/* ---------------- Gupshup (no request signing: secret path segment) ---------------- */

webhooksRouter.post(
  '/gupshup/:channel/:secret',
  jsonBody,
  handle(async (req, res) => {
    const channel = await channelByPublicId(req.params.channel);
    if (
      !channel ||
      !['gupshup', 'gupshup_partner'].includes(channel.provider) ||
      !same(req.params.secret, channel.webhook_secret)
    )
      return res.sendStatus(404);
    await store('gupshup', channel, parseGupshupWebhook(req.body ?? {}));
    res.sendStatus(200);
  }),
);

/* ---------------- Twilio (SMS + WhatsApp): X-Twilio-Signature over the public URL ---------------- */

webhooksRouter.post(
  '/twilio/:channel',
  form,
  handle(async (req, res) => {
    const channel = await channelByPublicId(req.params.channel);
    if (!channel || channel.provider !== 'twilio') return res.sendStatus(404);
    const url = `${env.APP_URL.replace(/\/$/, '')}${req.originalUrl}`;
    if (
      !verifyTwilioSignature(
        channelCredentials(channel).authToken,
        url,
        req.body ?? {},
        req.get('x-twilio-signature'),
      )
    )
      return res.sendStatus(401);
    await store('twilio', channel, parseTwilioWebhook(req.body ?? {}));
    res.type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
  }),
);

/* ---------------- Termii and Africa's Talking (no request signing: secret path segment) ---------------- */

webhooksRouter.post(
  '/termii/:channel/:secret',
  jsonBody,
  form,
  handle(async (req, res) => {
    const channel = await channelByPublicId(req.params.channel);
    if (
      !channel ||
      channel.provider !== 'termii' ||
      !same(req.params.secret, channel.webhook_secret)
    )
      return res.sendStatus(404);
    await store('termii', channel, parseTermiiWebhook(req.body ?? {}));
    res.sendStatus(200);
  }),
);

webhooksRouter.post(
  '/africastalking/:channel/:secret',
  form,
  jsonBody,
  handle(async (req, res) => {
    const channel = await channelByPublicId(req.params.channel);
    if (
      !channel ||
      channel.provider !== 'africastalking' ||
      !same(req.params.secret, channel.webhook_secret)
    )
      return res.sendStatus(404);
    await store('africastalking', channel, parseAfricasTalkingWebhook(req.body ?? {}));
    res.sendStatus(200);
  }),
);

/* ---------------- Telegram: X-Telegram-Bot-Api-Secret-Token ---------------- */

webhooksRouter.post(
  '/telegram/:channel',
  jsonBody,
  handle(async (req, res) => {
    const channel = await channelByPublicId(req.params.channel);
    if (!channel || channel.type !== 'telegram') return res.sendStatus(404);
    if (!same(req.get('x-telegram-bot-api-secret-token'), channel.webhook_secret))
      return res.sendStatus(401);
    await store('telegram', channel, parseTelegramUpdate(req.body ?? {}));
    res.sendStatus(200);
  }),
);

/* ---------------- LINE: x-line-signature (base64 HMAC of the raw body, channel secret) ---------------- */

webhooksRouter.post(
  '/line/:channel',
  raw,
  handle(async (req, res) => {
    const channel = await channelByPublicId(req.params.channel);
    if (!channel || channel.type !== 'line') return res.sendStatus(404);
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
    if (
      !verifyLineSignature(
        body,
        req.get('x-line-signature'),
        channelCredentials(channel).channelSecret,
      )
    )
      return res.sendStatus(401);
    // LINE sends an empty events array to check the URL.
    await store('line', channel, parseLineWebhook(JSON.parse(body.toString('utf8') || '{}')));
    res.sendStatus(200);
  }),
);

/* ---------------- Viber: X-Viber-Content-Signature (hex HMAC of the raw body, auth token) ---------------- */

webhooksRouter.post(
  '/viber/:channel',
  raw,
  handle(async (req, res) => {
    const channel = await channelByPublicId(req.params.channel);
    if (!channel || channel.type !== 'viber') return res.sendStatus(404);
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
    const sig = req.get('x-viber-content-signature') ?? req.query.sig;
    if (!verifyViberSignature(body, sig, channelCredentials(channel).authToken))
      return res.sendStatus(401);
    const ev = JSON.parse(body.toString('utf8') || '{}');
    // set_webhook sends a "webhook" event first and needs a 200.
    if (ev.event && ev.event !== 'webhook') await store('viber', channel, parseViberCallback(ev));
    res.sendStatus(200);
  }),
);

/* ---------------- Lead sources: generic webhook + Google Ads lead forms ---------------- */

const leadJson = express.json({ limit: '256kb' });

webhooksRouter.post(
  '/leads/:token',
  leadJson,
  form,
  handle(async (req, res) => {
    const src = await db('lead_sources')
      .where({ token: String(req.params.token), type: 'webhook', active: true })
      .first();
    if (!src) return res.sendStatus(404);
    const raw = req.body && typeof req.body === 'object' ? req.body : {};
    const fields = raw.fields && typeof raw.fields === 'object' ? raw.fields : raw;
    const { submission, duplicate } = await intake(src, {
      raw: Object.fromEntries(
        Object.entries(fields)
          .slice(0, 50)
          .map(([k, v]) => [String(k).slice(0, 60), String(v ?? '').slice(0, 2000)]),
      ),
      externalId: raw.id ?? raw.lead_id ?? null,
      isTest: raw.test === true || raw.test === 'true',
      consent: raw.consent
        ? { granted: true, wording: String(raw.consent_text ?? raw.consent) }
        : null,
      ip: req.ip,
    });
    res.status(duplicate ? 200 : 201).json({ ok: true, id: submission.public_id, duplicate });
  }),
);

webhooksRouter.post(
  '/google-leads/:token',
  leadJson,
  handle(async (req, res) => {
    const src = await db('lead_sources')
      .where({ token: String(req.params.token), type: 'google', active: true })
      .first();
    if (!src) return res.sendStatus(404);
    const b = req.body ?? {};
    const key = sourceCredential(src);
    if (!key || !same(String(b.google_key ?? ''), key)) return res.sendStatus(401);
    await intake(src, {
      raw: googleRaw(b),
      externalId: b.lead_id ?? null,
      isTest: Boolean(b.is_test),
    });
    res.status(200).json({});
  }),
);
