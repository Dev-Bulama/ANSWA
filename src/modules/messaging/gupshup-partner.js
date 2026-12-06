/**
 * WhatsApp through the platform's Gupshup partner account (D-085).
 *
 * The admin turns it on in Admin → Messaging (and chooses whether businesses may also paste their own
 * Gupshup keys). A business then types its WhatsApp number; we create its Gupshup app, open Gupshup's
 * signup (Facebook login + number verification) and, once Gupshup says the app is live, connect it:
 * callbacks to our webhook, AI replies, inbox, templates. The channel waits as `pending` until then.
 *
 * Every business gets a monthly cap on messages it sends this way (admin setting, 0 = no cap), so one
 * business can't drain the partner wallet.
 */
import crypto from 'node:crypto';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { SETTING_DEFAULTS } from '../../config/defaults.js';
import { encrypt } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { newPublicId } from '../../lib/ids.js';
import { normalizePhone } from '../../lib/phone.js';
import { assertWithinLimit } from '../../lib/planLimits.js';
import { getSetting, getSecret, setSecret } from '../platform/settings.service.js';
import { registerJob } from '../../jobs/registry.js';
import { emitToWorkspace } from '../../realtime/io.js';
import { channelCredentials } from '../../adapters/channels/index.js';
import { gupshupPartner, partnerReady } from '../../adapters/channels/gupshup-partner.js';
import { webhookUrl, demoAllowed } from './channels.service.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));
const DAY = 86_400_000;
/** Gupshup's signup links last 5 days; after a week we stop checking on our own. */
const CHECK_FOR_DAYS = 7;

export async function partnerSecrets() {
  const [clientSecret, universalToken, appToken, minted] = await Promise.all([
    getSecret('messaging.gupshupPartner.clientSecret'),
    getSecret('messaging.gupshupPartner.universalToken'),
    getSecret('messaging.gupshupPartner.appToken'),
    getSecret('messaging.gupshupPartner.mintedToken'),
  ]);
  let mintedToken = null;
  try {
    const m = minted ? JSON.parse(minted) : null;
    if (m?.token && m.until > Date.now() + DAY) mintedToken = m.token;
  } catch {
    /* ignore a broken value: we mint again */
  }
  return {
    clientSecret,
    appToken,
    universalToken: universalToken || mintedToken,
  };
}

/** The partner API client with the admin's saved credentials. */
export async function partnerClient() {
  const cfg = (await getSetting('messaging'))?.gupshupPartner ?? {};
  return gupshupPartner(cfg, await partnerSecrets(), {
    saveUniversalToken: (token, until) =>
      setSecret('messaging.gupshupPartner.mintedToken', JSON.stringify({ token, until })),
  });
}

/**
 * What the connect dialog needs: null when businesses can't use it, otherwise { test } (test mode:
 * no Gupshup calls, our own signup page). Live use needs the toggle and saved credentials.
 */
export async function partnerOption(cfg) {
  cfg ??= await getSetting('messaging');
  if (!cfg.providers?.whatsapp?.gupshup_partner) return null;
  const p = cfg.gupshupPartner ?? {};
  if (p.testMode) return demoAllowed() ? { test: true } : null;
  return partnerReady(p, await partnerSecrets()) ? { test: false } : null;
}

/** Gupshup app names: letters and digits, 6–150 characters, unique across Gupshup. */
export function appNameFor(businessName, prefix = '') {
  const clean = (s) => String(s ?? '').replace(/[^A-Za-z0-9]/g, '');
  const base = `${clean(prefix)}${clean(businessName)}`.slice(0, 40) || 'business';
  return `${base}${crypto.randomBytes(3).toString('hex')}`.padEnd(6, '0');
}

// Older installs keep a stored `messaging` row without this block: fall back to the defaults.
const cap = (cfg) =>
  Math.max(
    0,
    Number(
      cfg?.gupshupPartner?.monthlyMessageCap ??
        SETTING_DEFAULTS.messaging.gupshupPartner.monthlyMessageCap,
    ),
  );
const monthKey = (d = new Date()) => d.toISOString().slice(0, 7);

/** Messages this workspace sent through partner channels this month, and its cap (0 = none). */
export async function partnerUsage(workspaceId, { cfg } = {}) {
  cfg ??= await getSetting('messaging');
  const rows = await db('channels')
    .where({ workspace_id: workspaceId, provider: 'gupshup_partner' })
    .select('config');
  const month = monthKey();
  let sent = 0;
  for (const r of rows) {
    const u = json(r.config).partnerUsage;
    if (u?.month === month) sent += Number(u.sent ?? 0);
  }
  const ws = await db('workspaces').where({ id: workspaceId }).first('settings');
  const own = json(ws?.settings).whatsappCap;
  const limit = own != null ? Math.max(0, Number(own)) : cap(cfg);
  return { month, sent, limit, left: limit ? Math.max(0, limit - sent) : null };
}

/** Called by the send job before a partner channel sends: throws a permanent error over the cap. */
export async function assertPartnerQuota(channel) {
  const u = await partnerUsage(channel.workspace_id);
  if (!u.limit || u.sent < u.limit) return;
  await capNotice(channel, u);
  throw Object.assign(
    new Error(
      `This business reached its ${u.limit.toLocaleString('en')} WhatsApp messages for this month. ` +
        'Ask the platform team to raise the limit.',
    ),
    { permanent: true },
  );
}

/** Counts one sent message on the channel. */
export async function countPartnerSend(channel) {
  const fresh = await db('channels').where({ id: channel.id }).first('config');
  const config = json(fresh?.config);
  const month = monthKey();
  const u = config.partnerUsage?.month === month ? config.partnerUsage : { month, sent: 0 };
  config.partnerUsage = { ...u, sent: Number(u.sent ?? 0) + 1 };
  await db('channels')
    .where({ id: channel.id })
    .update({ config: JSON.stringify(config) });
}

async function capNotice(channel, u) {
  const config = json(channel.config);
  if (config.capNotice === u.month) return;
  config.capNotice = u.month;
  await db('channels')
    .where({ id: channel.id })
    .update({ config: JSON.stringify(config) });
  const ws = await db('workspaces').where({ id: channel.workspace_id }).first();
  const { notifyWorkspace } = await import('../notifications/service.js');
  await notifyWorkspace(ws.id, ['owner', 'admin'], {
    type: 'whatsapp_status',
    title: 'WhatsApp monthly message limit reached',
    body: `${ws.name} has sent ${u.sent.toLocaleString('en')} WhatsApp messages this month, its limit. Replies are paused until next month or until the platform team raises the limit.`,
    link: `/app/w/${ws.public_id}/channels/m/${channel.public_id}`,
  }).catch((err) => logger.warn({ err }, 'cap notice failed'));
}

/**
 * Step 1: the business typed its number. Creates (or reuses) a pending channel and its Gupshup app and
 * returns Gupshup's signup link to open.
 */
export async function startPartnerSignup(ws, { phone, businessName, botId }) {
  const cfg = await getSetting('messaging');
  const option = await partnerOption(cfg);
  if (!option)
    throw new AppError(
      'PROVIDER_DISABLED',
      'Connecting WhatsApp this way isn’t available on this platform.',
      422,
    );
  const number = normalizePhone(phone, ws.country);
  if (!number)
    throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
      details: { fields: { phone: 'Your WhatsApp number with country code, e.g. +234 803 …' } },
    });
  const name = String(businessName || ws.name)
    .trim()
    .slice(0, 100);

  // Same number already waiting? Give it a fresh link instead of a second app.
  const existing = await db('channels')
    .where({ workspace_id: ws.id, type: 'whatsapp', address: number })
    .whereNot('status', 'disconnected')
    .first();
  if (existing && existing.status !== 'pending')
    throw new AppError('CHANNEL_EXISTS', 'That number is already connected here.', 409);
  if (existing) {
    const link = await signupLinkFor(existing, { regenerate: true, option });
    return { channel: existing, link };
  }
  const elsewhere = await db('channels')
    .where({ type: 'whatsapp', provider: 'gupshup_partner', status: 'active', address: number })
    .whereNot('workspace_id', ws.id)
    .first('id');
  if (elsewhere)
    throw new AppError(
      'NUMBER_TAKEN',
      'That WhatsApp number is already connected to another business on this platform. Contact support if it’s yours.',
      409,
    );

  const used = await db('channels')
    .where({ workspace_id: ws.id })
    .whereNot('status', 'disconnected')
    .whereNotIn('type', ['web', 'voice'])
    .count({ n: '*' })
    .first();
  await assertWithinLimit(ws, 'channels', Number(used.n));

  let appId;
  let appName = appNameFor(name, cfg.gupshupPartner?.appPrefix);
  if (option.test) appId = `test_${newPublicId()}`;
  else {
    const partner = await partnerClient();
    try {
      ({ appId } = await partner.createApp(appName));
    } catch (err) {
      if (err.status !== 409) throw partnerError(err);
      appName = appNameFor(name, cfg.gupshupPartner?.appPrefix); // name taken: one more try
      ({ appId } = await partner.createApp(appName).catch((e) => {
        throw partnerError(e);
      }));
    }
  }
  const creds = {
    appId,
    appName,
    phone: number,
    businessName: name,
    ...(option.test ? { demo: true } : {}),
  };
  const publicId = newPublicId();
  try {
    await db('channels').insert({
      public_id: publicId,
      workspace_id: ws.id,
      type: 'whatsapp',
      provider: 'gupshup_partner',
      name: `WhatsApp · ${name}`.slice(0, 160),
      bot_id: botId ?? null,
      credentials_enc: encrypt(JSON.stringify(creds)),
      external_id: `gupshup_partner:${appId}`.slice(0, 191),
      address: number,
      webhook_secret: crypto.randomBytes(24).toString('base64url'),
      status: 'pending',
      config: JSON.stringify({ partner: { startedAt: new Date().toISOString() } }),
    });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY')
      throw new AppError('CHANNEL_EXISTS', 'That WhatsApp account is already connected here.', 409);
    throw err;
  }
  const channel = await db('channels').where({ public_id: publicId }).first();
  const link = await signupLinkFor(channel, { option, regenerate: false, ws });
  return { channel, link };
}

function partnerError(err) {
  return new AppError(
    'PARTNER_FAILED',
    `WhatsApp signup couldn’t start: ${String(err.message).replace(/^\d{3}\s/, '')}. Please try again in a minute, or contact support.`,
    502,
  );
}

/** Gupshup's signup link (or our own test page in test mode). */
export async function signupLinkFor(channel, { regenerate = false, option, ws } = {}) {
  const creds = channelCredentials(channel);
  option ??= await partnerOption();
  ws ??= await db('workspaces').where({ id: channel.workspace_id }).first('public_id');
  let link;
  if (creds.demo)
    link = `${env.APP_URL.replace(/\/$/, '')}/app/w/${ws.public_id}/channels/whatsapp-signup/${channel.public_id}`;
  else {
    if (!option || option.test)
      throw new AppError('PROVIDER_DISABLED', 'WhatsApp signup isn’t available right now.', 422);
    const partner = await partnerClient();
    const lang = (await getSetting('messaging'))?.gupshupPartner?.lang || 'en';
    link = await partner
      .signupLink(creds.appId, { user: creds.businessName, lang, regenerate })
      .catch((err) => {
        throw partnerError(err);
      });
  }
  const config = json(channel.config);
  config.partner = { ...(config.partner ?? {}), linkAt: new Date().toISOString() };
  await db('channels')
    .where({ id: channel.id })
    .update({ config: JSON.stringify(config) });
  return link;
}

/**
 * Has Gupshup finished the signup? When the app is live: set callbacks, mark the channel active and
 * tell the team. Returns the channel row (fresh).
 */
export async function checkPartnerSignup(channel) {
  if (channel.status !== 'pending' || channel.provider !== 'gupshup_partner') return channel;
  const creds = channelCredentials(channel);
  let status;
  if (creds.demo) status = { live: Boolean(creds.live), phone: creds.phone };
  else {
    const partner = await partnerClient();
    status = await partner.appStatus(creds.appId);
    if (!status.live) return channel;
    await partner.setCallbacks(creds.appId, webhookUrl(channel), channel.webhook_secret);
  }
  if (!status.live) return channel;
  const config = json(channel.config);
  const phone = status.phone ?? creds.phone;
  if (status.phone && creds.phone && status.phone !== creds.phone)
    config.partner = { ...(config.partner ?? {}), connectedNumberDiffers: creds.phone };
  config.partner = { ...(config.partner ?? {}), liveAt: new Date().toISOString() };
  await db('channels')
    .where({ id: channel.id })
    .update({
      status: 'active',
      address: phone,
      last_error: null,
      config: JSON.stringify(config),
    });
  const fresh = await db('channels').where({ id: channel.id }).first();
  const ws = await db('workspaces').where({ id: channel.workspace_id }).first();
  emitToWorkspace(ws.id, 'channel.updated', { channelId: fresh.public_id, status: 'active' });
  const { notifyWorkspace } = await import('../notifications/service.js');
  await notifyWorkspace(ws.id, ['owner', 'admin'], {
    type: 'whatsapp_status',
    title: 'Your WhatsApp number is live',
    body: `${phone} is connected. Your assistant now answers WhatsApp messages there.`,
    link: `/app/w/${ws.public_id}/channels/m/${fresh.public_id}`,
  }).catch((err) => logger.warn({ err }, 'whatsapp live notice failed'));
  return fresh;
}

/** Test mode only: our stand-in signup page finished (as Gupshup's would). */
export async function finishTestSignup(channel) {
  const creds = channelCredentials(channel);
  if (channel.provider !== 'gupshup_partner' || !creds.demo)
    throw new AppError('NOT_TEST', 'Only test-mode signups can be finished here.', 422);
  await db('channels')
    .where({ id: channel.id })
    .update({ credentials_enc: encrypt(JSON.stringify({ ...creds, live: true })) });
  return checkPartnerSignup(await db('channels').where({ id: channel.id }).first());
}

/** Every few minutes: pending partner signups started in the last week (people close the tab). */
export async function syncPendingPartnerSignups() {
  const since = new Date(Date.now() - CHECK_FOR_DAYS * DAY);
  const rows = await db('channels')
    .where({ provider: 'gupshup_partner', status: 'pending' })
    .where('created_at', '>', since)
    .limit(100);
  let live = 0;
  for (const ch of rows) {
    if (channelCredentials(ch).demo) continue;
    try {
      const after = await checkPartnerSignup(ch);
      if (after.status === 'active') live++;
    } catch (err) {
      logger.warn({ err: err.message, channel: ch.public_id }, 'partner signup check failed');
    }
  }
  return { checked: rows.length, live };
}

registerJob('messaging.partner.sync', async () => {
  await syncPendingPartnerSignups();
});
