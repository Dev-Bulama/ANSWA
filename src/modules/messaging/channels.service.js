/**
 * Messaging channel management: connect (per provider), detail, update,
 * disconnect, test, demo simulator, click-to-chat links, fee estimator.
 * Provider credentials are encrypted in channels.credentials_enc.
 */
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { encrypt } from '../../lib/crypto.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { normalizePhone } from '../../lib/phone.js';
import { logger } from '../../lib/logger.js';
import { getSetting, getSecret } from '../platform/settings.service.js';
import { channelDriver, channelCredentials } from '../../adapters/channels/index.js';
import { metaSignup } from '../../adapters/channels/meta.js';
import { recordInbound } from './inbound.js';

export const MESSAGING_TYPES = ['whatsapp', 'sms', 'telegram', 'messenger', 'instagram'];
const base = () => env.APP_URL.replace(/\/$/, '');
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

export const demoAllowed = () => env.DEMO_MODE !== 'off';

/** Public URL a provider should call for this channel (null when we register it ourselves). */
export function webhookUrl(ch) {
  switch (ch.provider) {
    case 'manual':
      return `${base()}/webhooks/whatsapp/${ch.public_id}`;
    case 'twilio':
      return `${base()}/webhooks/twilio/${ch.public_id}`;
    case 'termii':
      return `${base()}/webhooks/termii/${ch.public_id}/${ch.webhook_secret}`;
    case 'africastalking':
      return `${base()}/webhooks/africastalking/${ch.public_id}/${ch.webhook_secret}`;
    case 'dialog360':
      return `${base()}/webhooks/360dialog/${ch.public_id}/${ch.webhook_secret}`;
    case 'telegram':
      return `${base()}/webhooks/telegram/${ch.public_id}`;
    case 'meta':
      return `${base()}/webhooks/meta`;
    default:
      return null;
  }
}

export function serializeChannel(ch, extra = {}) {
  const creds = ch.provider === 'manual' ? channelCredentials(ch) : {};
  return {
    id: ch.public_id,
    type: ch.type,
    provider: ch.provider,
    name: ch.name,
    status: ch.status,
    address: ch.address,
    externalId: ch.external_id,
    lastError: ch.last_error,
    lastSeenAt: ch.last_seen_at,
    createdAt: ch.created_at,
    isDemo: ch.provider === 'demo',
    config: json(ch.config) ?? {},
    webhook: {
      url: webhookUrl(ch),
      // Manual WhatsApp setup: they paste this into their own Meta app.
      verifyToken: ch.provider === 'manual' ? (creds.verifyToken ?? null) : null,
      registered: ['dialog360', 'telegram', 'meta', 'demo'].includes(ch.provider),
    },
    ...extra,
  };
}

export async function getChannel(repo, publicId, { messagingOnly = true } = {}) {
  const ch = await repo.table('channels').where({ public_id: publicId }).first();
  if (!ch || (messagingOnly && !MESSAGING_TYPES.includes(ch.type))) throw notFound('Channel');
  return ch;
}

/** Which providers are offered (admin toggles) and what the Embedded Signup popup needs. */
export async function connectOptions() {
  const cfg = await getSetting('messaging');
  const appSecret = await getSecret('messaging.meta.appSecret');
  return {
    providers: cfg.providers,
    demo: demoAllowed(),
    embeddedSignup:
      cfg.providers.whatsapp.meta && cfg.meta.appId && cfg.meta.configId && appSecret
        ? { appId: cfg.meta.appId, configId: cfg.meta.configId, sdkVersion: cfg.meta.sdkVersion }
        : null,
    dialog360: cfg.dialog360.partnerId
      ? {
          connectUrl: `${cfg.dialog360.hubBase.replace(/\/$/, '')}/dashboard/app/${cfg.dialog360.partnerId}/permissions`,
        }
      : null,
  };
}

function providerEnabled(cfg, type, provider) {
  if (provider === 'demo') return demoAllowed();
  const p = cfg.providers[type];
  return typeof p === 'object'
    ? Boolean(p[provider])
    : Boolean(p) && ['telegram', 'meta'].includes(provider);
}

const secret = () => crypto.randomBytes(24).toString('base64url');

/**
 * Connect a channel with pasted credentials (or a demo number). Checks the
 * credentials with the provider, registers our webhook where the provider
 * allows it, and returns the channel.
 */
export async function connectChannel(
  ws,
  { type, provider, name, botId, credentials = {}, address },
) {
  const cfg = await getSetting('messaging');
  if (!providerEnabled(cfg, type, provider))
    throw new AppError('PROVIDER_DISABLED', 'That provider isn’t available on this platform.', 422);

  const creds = { ...credentials };
  if (provider === 'manual') creds.verifyToken = secret();
  if (
    ['twilio', 'termii', 'africastalking', 'dialog360', 'telegram'].includes(provider) &&
    creds.from
  )
    creds.from = normalizePhone(creds.from, ws.country) ?? creds.from;

  let addr = address ?? null;
  let externalId;
  if (provider === 'demo') {
    addr =
      type === 'telegram'
        ? '@demo_assistant_bot'
        : `+1555${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;
    externalId = `demo_${newPublicId()}`;
  } else {
    externalId =
      creds.phoneNumberId ??
      creds.pageId ??
      creds.accountSid ??
      creds.username ??
      (creds.botToken ? creds.botToken.split(':')[0] : null) ??
      creds.apiKey?.slice(-8) ??
      null;
    if (externalId && provider !== 'meta' && provider !== 'manual')
      externalId = `${provider}:${externalId}:${creds.from ?? creds.senderId ?? ''}`.slice(0, 191);
  }

  const publicId = newPublicId();
  const row = {
    public_id: publicId,
    workspace_id: ws.id,
    type,
    provider,
    name: name || defaultName(type, provider),
    bot_id: botId ?? null,
    credentials_enc: provider === 'demo' ? null : encrypt(JSON.stringify(creds)),
    external_id: externalId,
    address: addr,
    webhook_secret: secret(),
    status: 'active',
    config: JSON.stringify({}),
  };
  // Check credentials before saving anything.
  const draft = { ...row, id: 0 };
  if (provider !== 'demo') {
    try {
      const info = await (await channelDriver(draft)).check();
      if (info?.address) row.address = info.address;
      if (info?.name && !name)
        row.name = `${defaultName(type, provider)} · ${info.name}`.slice(0, 160);
    } catch (err) {
      throw new AppError(
        'CHANNEL_CHECK_FAILED',
        `The provider rejected these details: ${err.message}`,
        422,
      );
    }
  }
  try {
    await db('channels').insert(row);
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY')
      throw new AppError(
        'CHANNEL_EXISTS',
        'That account is already connected to this workspace.',
        409,
      );
    throw err;
  }
  const ch = await db('channels').where({ public_id: publicId }).first();
  await registerWebhook(ch).catch(async (err) => {
    await db('channels')
      .where({ id: ch.id })
      .update({ last_error: `Webhook setup failed: ${err.message}`.slice(0, 500) });
  });
  return db('channels').where({ id: ch.id }).first();
}

function defaultName(type, provider) {
  const t = {
    whatsapp: 'WhatsApp',
    sms: 'SMS',
    telegram: 'Telegram',
    messenger: 'Messenger',
    instagram: 'Instagram',
  }[type];
  return provider === 'demo' ? `${t} (demo)` : t;
}

async function registerWebhook(ch) {
  if (ch.provider === 'telegram') {
    const d = await channelDriver(ch);
    await d.setWebhook(webhookUrl(ch), ch.webhook_secret);
  } else if (ch.provider === 'dialog360') {
    const d = await channelDriver(ch);
    await d.setWebhook(webhookUrl(ch));
  }
}

/** WhatsApp Embedded Signup: the SPA posts the code + WABA/phone ids from the popup. */
export async function completeEmbeddedSignup(ws, { code, wabaId, phoneNumberId, botId, pin }) {
  const cfg = await getSetting('messaging');
  const appSecret = await getSecret('messaging.meta.appSecret');
  if (!cfg.meta.appId || !appSecret)
    throw new AppError(
      'META_NOT_CONFIGURED',
      'WhatsApp signup isn’t set up on this platform yet.',
      422,
    );
  const signup = metaSignup(cfg.meta, { appId: cfg.meta.appId, appSecret });
  let token;
  try {
    token = await signup.exchangeCode(code);
    await signup.subscribeApp(wabaId, token);
    if (!cfg.meta.coexistence)
      await signup.registerPhone(
        phoneNumberId,
        token,
        pin ?? String(crypto.randomInt(100000, 999999)),
      );
  } catch (err) {
    throw new AppError('META_SIGNUP_FAILED', `WhatsApp signup didn’t finish: ${err.message}`, 422);
  }
  return connectChannel(ws, {
    type: 'whatsapp',
    provider: 'meta',
    botId,
    credentials: { accessToken: token, wabaId, phoneNumberId },
  });
}

export async function disconnectChannel(ch) {
  if (ch.provider === 'telegram') {
    await (
      await channelDriver(ch)
    )
      .deleteWebhook()
      .catch((err) => logger.warn({ err: err.message }, 'telegram deleteWebhook failed'));
  }
  await db('channels')
    .where({ id: ch.id })
    .update({
      status: 'disconnected',
      credentials_enc: null,
      external_id: `gone_${ch.public_id}`,
      webhook_secret: null,
    });
}

export async function testChannel(ch) {
  try {
    const info = await (await channelDriver(ch)).check();
    await db('channels').where({ id: ch.id }).update({ last_error: null, status: 'active' });
    return { ok: true, ...info };
  } catch (err) {
    await db('channels')
      .where({ id: ch.id })
      .update({ last_error: String(err.message).slice(0, 500), status: 'error' });
    return { ok: false, error: err.message };
  }
}

/** Demo channels: pretend a customer messaged us (shows the whole pipeline without a provider). */
export async function simulateInbound(ch, { from, name, text }) {
  if (ch.provider !== 'demo')
    throw new AppError('NOT_DEMO', 'The simulator only works on demo channels.', 422);
  const address =
    ch.type === 'telegram'
      ? String(from || '700000001')
      : (normalizePhone(from, 'NG') ?? '+2348030000001');
  await recordInbound('demo', ch.id, {
    kind: 'message',
    externalId: `sim_${newPublicId()}`,
    address: ch.address,
    from: address,
    name: name || null,
    at: new Date(),
    type: 'text',
    text,
  });
}

/** wa.me link (+ optional prefilled text) and QR code for a WhatsApp number. */
export async function clickToChat(ch, text = '') {
  if (ch.type !== 'whatsapp' || !ch.address)
    throw new AppError('NO_NUMBER', 'This channel has no WhatsApp number yet.', 422);
  const digits = String(ch.address).replace(/\D/g, '');
  const link = `https://wa.me/${digits}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
  const svg = await QRCode.toString(link, { type: 'svg', margin: 1, width: 256 });
  return { link, svg };
}

/** WhatsApp template fee estimate from the admin-maintained rate card. */
export async function estimateFees({ country, category, count }) {
  const { feeRates } = await getSetting('messaging');
  const rates = feeRates.countries[country];
  if (!rates) return { supported: false, countries: Object.keys(feeRates.countries) };
  const per = rates[category.toLowerCase()];
  return {
    supported: true,
    country,
    category,
    count,
    perMessageUsd: per,
    totalUsd: Math.round(per * count * 100) / 100,
    updatedAt: feeRates.updatedAt,
    note: feeRates.currencyNote,
  };
}
