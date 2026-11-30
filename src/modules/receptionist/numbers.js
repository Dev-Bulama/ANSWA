/**
 * Phone numbers: search and buy (Twilio via the platform account, with the
 * admin's markup), connect them to the receptionist (voice) and to SMS, set
 * up forwarding from a business's existing number, release.
 */
import crypto from 'node:crypto';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { encrypt } from '../../lib/crypto.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { formatMoney } from '../../lib/money.js';
import { normalizePhone } from '../../lib/phone.js';
import { getSetting, getSecret } from '../platform/settings.service.js';
import { voiceDriver } from '../../adapters/voice/index.js';

const base = () => env.APP_URL.replace(/\/$/, '');
export const voiceUrls = (n) => ({
  voiceUrl: `${base()}/voice/incoming/${n.public_id}`,
  statusCallback: `${base()}/voice/number-status/${n.public_id}`,
});

export async function priceFor(type) {
  const p = (await getSetting('voice')).pricing;
  const cost = p.numberCost[type] ?? p.numberCost.local;
  return {
    cost,
    price: Math.ceil((cost * (100 + p.markupPercent)) / 100 / 5) * 5,
    currency: p.currency,
  };
}

export async function searchNumbers(query) {
  const driver = await voiceDriver();
  if (!driver)
    throw new AppError(
      'VOICE_NOT_CONFIGURED',
      'Phone numbers aren’t available on this platform yet.',
      422,
    );
  const results = await driver.searchNumbers(query);
  const { price, currency } = await priceFor(query.type ?? 'local');
  return {
    demo: Boolean(driver.isMock),
    numbers: results.map((n) => ({
      ...n,
      monthlyPrice: price,
      priceLabel: `${formatMoney(price, currency)}/mo`,
    })),
  };
}

export function serializeNumber(n) {
  return {
    id: n.public_id,
    e164: n.e164,
    type: n.type,
    country: n.country,
    locality: n.locality,
    provider: n.provider,
    isDemo: n.provider === 'demo',
    capabilities: typeof n.capabilities === 'string' ? JSON.parse(n.capabilities) : n.capabilities,
    monthlyPrice: Number(n.monthly_price),
    priceLabel: `${formatMoney(n.monthly_price, n.currency)}/mo`,
    forwardedFrom: n.forwarded_from,
    status: n.status,
    createdAt: n.created_at,
  };
}

/** Buy a number and wire it up: a voice channel for the receptionist and an SMS channel for text-backs. */
export async function buyNumber(
  ws,
  { e164, type = 'local', country = 'US', locality = null },
  { botId = null } = {},
) {
  const driver = await voiceDriver();
  if (!driver)
    throw new AppError(
      'VOICE_NOT_CONFIGURED',
      'Phone numbers aren’t available on this platform yet.',
      422,
    );
  const number = normalizePhone(e164, country) ?? e164;
  if (
    await db('phone_numbers').where({ e164: number }).whereNot({ status: 'released' }).first('id')
  )
    throw new AppError('NUMBER_TAKEN', 'That number is already in use.', 409);
  const { price, cost, currency } = await priceFor(type);
  const publicId = newPublicId();
  const row = {
    public_id: publicId,
    workspace_id: ws.id,
    e164: number,
    provider: driver.provider,
    type,
    country,
    locality,
    capabilities: JSON.stringify({ voice: true, sms: true }),
    monthly_price: price,
    cost_price: cost,
    currency,
  };
  const urls = voiceUrls(row);
  let sid;
  try {
    ({ sid } = await driver.buyNumber(number, { ...urls, smsUrl: null }));
  } catch (err) {
    throw new AppError(
      'NUMBER_PURCHASE_FAILED',
      `We couldn’t get that number: ${err.message}`,
      422,
    );
  }
  // Channels: voice for calls, SMS on the same number for text-backs and speed-to-lead.
  const cfg = await getSetting('voice');
  const smsCreds = driver.isMock
    ? null
    : encrypt(
        JSON.stringify({
          accountSid: cfg.twilio.accountSid,
          authToken: await getSecret('voice.twilio.authToken'),
          from: number,
        }),
      );
  const voiceCh = newPublicId();
  const smsCh = newPublicId();
  await db('channels').insert([
    {
      public_id: voiceCh,
      workspace_id: ws.id,
      type: 'voice',
      provider: driver.isMock ? 'demo' : 'twilio',
      name: `Phone ${number}`,
      bot_id: botId,
      external_id: `voice:${number}`,
      address: number,
      status: 'active',
      config: JSON.stringify({}),
    },
    {
      public_id: smsCh,
      workspace_id: ws.id,
      type: 'sms',
      provider: driver.isMock ? 'demo' : 'twilio',
      name: `SMS ${number}`,
      bot_id: botId,
      credentials_enc: smsCreds,
      external_id: `twilio:${number}`,
      address: number,
      status: 'active',
      webhook_secret: crypto.randomBytes(24).toString('base64url'),
      config: JSON.stringify({ platformNumber: true }),
    },
  ]);
  const [vc, sc] = await Promise.all([
    db('channels').where({ public_id: voiceCh }).first('id'),
    db('channels').where({ public_id: smsCh }).first('id'),
  ]);
  await db('phone_numbers').insert({
    ...row,
    provider_sid: sid,
    voice_channel_id: vc.id,
    sms_channel_id: sc.id,
  });
  // Inbound SMS on this number goes to the normal Twilio SMS webhook for the new SMS channel.
  if (!driver.isMock)
    await driver.updateNumber(sid, { ...urls, smsUrl: `${base()}/webhooks/twilio/${smsCh}` });
  return db('phone_numbers').where({ public_id: publicId }).first();
}

export async function releaseNumber(n) {
  const driver = await voiceDriver();
  if (driver && n.provider_sid && n.provider !== 'demo') await driver.releaseNumber(n.provider_sid);
  await db('phone_numbers')
    .where({ id: n.id })
    .update({ status: 'released', released_at: new Date() });
  await db('channels')
    .whereIn('id', [n.voice_channel_id, n.sms_channel_id].filter(Boolean))
    .update({ status: 'disconnected', credentials_enc: null });
}

export async function getNumber(repo, publicId) {
  const n = await repo
    .table('phone_numbers')
    .where({ public_id: publicId })
    .whereNot({ status: 'released' })
    .first();
  if (!n) throw notFound('Phone number');
  return n;
}

/** Carrier codes for "forward when busy / unanswered" (GSM standard + common US carriers). */
export const FORWARDING_GUIDES = [
  {
    carrier: 'Most GSM networks (MTN, Airtel, Glo, 9mobile, T-Mobile, AT&T)',
    noAnswer: '**61*{number}#',
    busy: '**67*{number}#',
    unreachable: '**62*{number}#',
    cancel: '##002#',
  },
  {
    carrier: 'Verizon',
    noAnswer: '*71{number}',
    busy: '*71{number}',
    unreachable: '*71{number}',
    cancel: '*73',
  },
  {
    carrier: 'Landline / VoIP / PBX',
    note: 'Set “forward on no answer” to {number} in your phone system’s settings or ask your provider.',
  },
];
