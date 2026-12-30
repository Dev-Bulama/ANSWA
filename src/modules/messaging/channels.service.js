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
import { assertWithinLimit } from '../../lib/planLimits.js';
import { channelDriver, channelCredentials } from '../../adapters/channels/index.js';
import { metaSignup } from '../../adapters/channels/meta.js';
import { providerFetch } from '../../adapters/http.js';
import { recordInbound } from './inbound.js';

export const MESSAGING_TYPES = [
  'whatsapp',
  'sms',
  'telegram',
  'line',
  'viber',
  'messenger',
  'instagram',
];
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
    case 'gupshup':
    case 'gupshup_partner':
      return `${base()}/webhooks/gupshup/${ch.public_id}/${ch.webhook_secret}`;
    case 'telegram':
      return `${base()}/webhooks/telegram/${ch.public_id}`;
    case 'line':
      return `${base()}/webhooks/line/${ch.public_id}`;
    case 'viber':
      return `${base()}/webhooks/viber/${ch.public_id}`;
    case 'meta':
      return `${base()}/webhooks/meta`;
    default:
      return null;
  }
}

export function serializeChannel(ch, extra = {}) {
  const creds = ['manual', 'gupshup_partner'].includes(ch.provider) ? channelCredentials(ch) : {};
  const partner = ch.provider === 'gupshup_partner' ? (json(ch.config)?.partner ?? {}) : null;
  return {
    id: ch.public_id,
    type: ch.type,
    provider: ch.provider,
    name: ch.name,
    status: ch.status,
    address: ch.address,
    externalId: ch.external_id,
    lastError: ch.last_error,
    ...(ch.check_note ? { checkNote: ch.check_note } : {}),
    lastSeenAt: ch.last_seen_at,
    createdAt: ch.created_at,
    isDemo: ch.provider === 'demo' || Boolean(partner && creds.demo),
    ...(ch.provider === 'platform_sms' ? { sender: json(ch.config)?.sender ?? null } : {}),
    ...(partner
      ? {
          signup: {
            startedAt: partner.startedAt ?? null,
            liveAt: partner.liveAt ?? null,
            testMode: Boolean(creds.demo),
            enteredNumber: partner.connectedNumberDiffers ?? null,
          },
        }
      : {}),
    config: json(ch.config) ?? {},
    webhook: {
      url: webhookUrl(ch),
      // Manual WhatsApp setup: they paste this into their own Meta app.
      verifyToken: ch.provider === 'manual' ? (creds.verifyToken ?? null) : null,
      registered: [
        'dialog360',
        'telegram',
        'line',
        'viber',
        'meta',
        'demo',
        'gupshup_partner',
        'platform_sms',
      ].includes(ch.provider),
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
  const partnerKey = await getSecret('messaging.dialog360.partnerApiKey');
  const embedded = Boolean(
    cfg.providers.whatsapp.meta && cfg.meta.appId && cfg.meta.configId && appSecret,
  );
  const d360 = Boolean(cfg.providers.whatsapp.dialog360 && cfg.dialog360.partnerId && partnerKey);
  const { partnerOption } = await import('./gupshup-partner.js');
  const gupshupPartner = await partnerOption(cfg);
  const { platformSmsOption } = await import('./platform-sms.js');
  const platformSms = await platformSmsOption(cfg.platformSms ?? {});
  return {
    providers: {
      ...cfg.providers,
      sms: { ...cfg.providers.sms, platform_sms: Boolean(platformSms) },
    },
    // "Send SMS through us": the platform's Termii account, no keys (D-127).
    platformSms,
    recommended: {
      whatsapp: recommendedWhatsApp(cfg, { embedded, d360, partner: Boolean(gupshupPartner) }),
    },
    // "Enter your number": WhatsApp through the platform's Gupshup partner account (D-085).
    gupshupPartner,
    demo: demoAllowed(),
    embeddedSignup:
      cfg.providers.whatsapp.meta && cfg.meta.appId && cfg.meta.configId && appSecret
        ? { appId: cfg.meta.appId, configId: cfg.meta.configId, sdkVersion: cfg.meta.sdkVersion }
        : null,
    // One-click 360dialog: the business signs up in 360dialog's popup; we generate the API key.
    dialog360: d360
      ? {
          connectUrl: `${cfg.dialog360.hubBase.replace(/\/$/, '')}/dashboard/app/${cfg.dialog360.partnerId}/permissions`,
        }
      : null,
  };
}

/** The option the wizard puts first: the admin's choice, or the best one that's ready. */
export function recommendedWhatsApp(cfg, { embedded, d360, partner = false }) {
  const wa = cfg.providers.whatsapp;
  const choice = cfg.recommended?.whatsapp ?? 'auto';
  if (
    choice !== 'auto' &&
    wa[choice] &&
    (choice !== 'meta' || embedded) &&
    (choice !== 'gupshup_partner' || partner)
  )
    return choice;
  // The platform's own setup needs nothing from the business: it goes first when it's ready.
  if (partner) return 'gupshup_partner';
  if (embedded) return 'meta';
  if (d360) return 'dialog360';
  if (wa.gupshup) return 'gupshup';
  if (wa.twilio) return 'twilio';
  return null;
}

/**
 * 360dialog Integrated Onboarding finished: their hub redirected to our
 * callback with ?client=…&channels=[…]. Generate an API key per channel with
 * the Partner API and connect each number (D-057).
 */
export async function completeDialog360(ws, { client, channels, botId }) {
  const cfg = (await getSetting('messaging')).dialog360;
  const partnerKey = await getSecret('messaging.dialog360.partnerApiKey');
  if (!cfg.partnerId || !partnerKey)
    throw new AppError(
      'D360_NOT_CONFIGURED',
      '360dialog one-click signup isn’t set up on this platform.',
      422,
    );
  const created = [];
  for (const channelId of channels) {
    let apiKey;
    try {
      const { json } = await providerFetch(
        `${cfg.partnerApiBase.replace(/\/$/, '')}/partners/${encodeURIComponent(cfg.partnerId)}/channels/${encodeURIComponent(channelId)}/api_keys`,
        {
          method: 'POST',
          headers: { 'x-api-key': partnerKey, 'content-type': 'application/json' },
          body: '{}',
        },
      );
      apiKey = json?.api_key ?? json?.apiKey;
      if (!apiKey) throw new Error('no API key in the response');
    } catch (err) {
      throw new AppError(
        'D360_KEY_FAILED',
        `360dialog didn’t give us access to that number: ${err.message}. Make sure you allowed API access in the popup.`,
        422,
      );
    }
    created.push(
      await connectChannel(ws, {
        type: 'whatsapp',
        provider: 'dialog360',
        botId,
        credentials: { apiKey, partnerChannelId: channelId, partnerClientId: client },
      }),
    );
  }
  return created;
}

/** Admin: tell 360dialog where to send businesses after the popup. */
export async function registerDialog360Redirect() {
  const cfg = (await getSetting('messaging')).dialog360;
  const partnerKey = await getSecret('messaging.dialog360.partnerApiKey');
  if (!cfg.partnerId || !partnerKey)
    throw new AppError(
      'D360_NOT_CONFIGURED',
      'Save the partner ID and partner API key first.',
      422,
    );
  const url = `${base()}/app/connect/360dialog`;
  await providerFetch(
    `${cfg.partnerApiBase.replace(/\/$/, '')}/partners/${encodeURIComponent(cfg.partnerId)}`,
    {
      method: 'PATCH',
      headers: { 'x-api-key': partnerKey, 'content-type': 'application/json' },
      body: JSON.stringify({ partner_redirect_url: url }),
    },
  );
  return url;
}

function providerEnabled(cfg, type, provider) {
  if (provider === 'demo') return demoAllowed();
  // Has its own flow (startPartnerSignup), never pasted credentials.
  if (provider === 'gupshup_partner') return false;
  const p = cfg.providers[type];
  return typeof p === 'object'
    ? Boolean(p[provider])
    : Boolean(p) && ['telegram', 'line', 'viber', 'meta'].includes(provider);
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
  // Messaging channels count against the plan (the website widget and phone lines have their own limits).
  const used = await db('channels')
    .where({ workspace_id: ws.id })
    .whereNot('status', 'disconnected')
    .whereNotIn('type', ['web', 'voice'])
    .count({ n: '*' })
    .first();
  await assertWithinLimit(ws, 'channels', Number(used.n));

  // Pasted keys often carry a space or line break, which providers reject as an unknown key.
  const creds = Object.fromEntries(
    Object.entries(credentials ?? {}).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]),
  );
  if (provider === 'manual') creds.verifyToken = secret();
  if (provider === 'viber' && !creds.senderName) creds.senderName = String(ws.name).slice(0, 28);
  if (
    ['twilio', 'termii', 'africastalking', 'dialog360', 'telegram'].includes(provider) &&
    creds.from
  )
    creds.from = normalizePhone(creds.from, ws.country) ?? creds.from;
  if (provider === 'gupshup' && creds.source)
    creds.source = normalizePhone(creds.source, ws.country) ?? creds.source;

  let addr = address ?? null;
  let externalId;
  if (provider === 'demo') {
    addr =
      type === 'telegram'
        ? '@demo_assistant_bot'
        : type === 'line'
          ? '@demo-line'
          : type === 'viber'
            ? '@demoviber'
            : `+1555${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;
    externalId = `demo_${newPublicId()}`;
  } else {
    externalId =
      creds.phoneNumberId ??
      // Instagram DMs arrive addressed to the Instagram account, not the Page (D-124).
      (type === 'instagram' ? creds.igId : null) ??
      creds.pageId ??
      creds.accountSid ??
      creds.username ??
      creds.appName ??
      (creds.botToken ? creds.botToken.split(':')[0] : null) ??
      (creds.channelSecret ? creds.channelSecret.slice(0, 12) : null) ??
      (creds.authToken ? creds.authToken.slice(0, 16) : null) ??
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
    name: name || defaultName(type),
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
  let checkNote = null;
  if (provider !== 'demo') {
    try {
      const info = await (await channelDriver(draft)).check();
      checkNote = info?.note ?? null;
      if (info?.address) row.address = info.address;
      // LINE/Viber report their own account id: it keeps the same bot from being connected twice.
      if (info?.externalId && ['line', 'viber'].includes(provider))
        row.external_id = `${provider}:${info.externalId}`.slice(0, 191);
      if (info?.name && !name) row.name = `${defaultName(type)} · ${info.name}`.slice(0, 160);
    } catch (err) {
      throw new AppError(
        'CHANNEL_CHECK_FAILED',
        [`The provider rejected these details: ${err.message}.`, checkHint(provider, err)]
          .filter(Boolean)
          .join(' '),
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
  const saved = await db('channels').where({ id: ch.id }).first();
  // Shown once on the success screen: connected, but the provider check was partial.
  return checkNote ? { ...saved, check_note: checkNote } : saved;
}

/** What to try when a provider rejects the details (shown under the error). */
export function checkHint(provider, err) {
  const msg = String(err?.message ?? '');
  if (provider === 'gupshup' && /\b401\b|not found with api ?key|unauthori[sz]ed/i.test(msg))
    return (
      'Gupshup doesn’t recognise this API key: copy it again, whole, from Gupshup’s profile menu → API key ' +
      '(not the App ID), and check the app name matches exactly, including capitals.'
    );
  return null;
}

function defaultName(type) {
  const t = {
    whatsapp: 'WhatsApp',
    sms: 'SMS',
    telegram: 'Telegram',
    line: 'LINE',
    viber: 'Viber',
    messenger: 'Messenger',
    instagram: 'Instagram',
  }[type];
  return t;
}

async function registerWebhook(ch) {
  if (ch.provider === 'telegram') {
    const d = await channelDriver(ch);
    await d.setWebhook(webhookUrl(ch), ch.webhook_secret);
  } else if (ch.provider === 'line' || ch.provider === 'viber') {
    const d = await channelDriver(ch);
    await d.setWebhook(webhookUrl(ch));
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
  if (ch.provider === 'viber') {
    await (
      await channelDriver(ch)
    )
      .deleteWebhook()
      .catch((err) => logger.warn({ err: err.message }, 'viber webhook removal failed'));
  }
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
  if (ch.provider === 'gupshup_partner' && ch.status === 'pending') {
    const { checkPartnerSignup } = await import('./gupshup-partner.js');
    try {
      const after = await checkPartnerSignup(ch);
      return after.status === 'active'
        ? { ok: true, address: after.address }
        : { ok: false, pending: true, error: 'WhatsApp signup isn’t finished yet.' };
    } catch (err) {
      return { ok: false, pending: true, error: err.message };
    }
  }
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
export async function simulateInbound(ch, { from, name, text, voice = false }) {
  const testPartner =
    ['gupshup_partner', 'platform_sms'].includes(ch.provider) && channelCredentials(ch).demo;
  if (ch.provider !== 'demo' && !testPartner)
    throw new AppError('NOT_DEMO', 'The simulator only works on demo channels.', 422);
  const address =
    ch.type === 'line'
      ? String(from || `U${'0'.repeat(31)}1`)
      : ch.type === 'viber'
        ? String(from || 'demoViberUser01==')
        : ch.type === 'telegram'
          ? String(from || '700000001')
          : (normalizePhone(from, 'NG') ?? '+2348030000001');
  await recordInbound('demo', ch.id, {
    kind: 'message',
    externalId: `sim_${newPublicId()}`,
    address: ch.address,
    from: address,
    name: name || null,
    at: new Date(),
    ...(voice
      ? { type: 'audio', text: null, media: { ref: 'demo:voice', mime: 'audio/ogg' } }
      : { type: 'text', text }),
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
  const per = rates[category.toLowerCase()] ?? 0;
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
