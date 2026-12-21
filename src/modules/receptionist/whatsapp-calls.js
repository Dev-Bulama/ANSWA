/**
 * WhatsApp calls answered by the AI receptionist (D-178).
 *
 * Meta's Calling API lets WhatsApp users call a business number (business-initiated calls are not
 * allowed in Nigeria, the US, Canada, Egypt or Vietnam). We don't run WebRTC/SIP ourselves: the
 * platform's Telnyx account does. Our Meta app is linked to Telnyx as a Multi-Partner Solution,
 * so a number signed up through it is in Telnyx's WhatsApp list; we then
 *   1. create a TeXML app whose voice URL is /voice/incoming/:line (a `phone_numbers` row with
 *      line_kind 'whatsapp'),
 *   2. turn calling on (PATCH calling_settings) and
 *   3. route the number's WhatsApp calls to that app (PATCH calling_routing, BYON numbers).
 * From there the call is an ordinary receptionist call: AI, booking, transfer, transcript, text-back
 * (on WhatsApp instead of SMS).
 *
 * A number that isn't in Telnyx's list yet gets a Telnyx-hosted Meta signup link first.
 */
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { normalizePhone } from '../../lib/phone.js';
import { logger } from '../../lib/logger.js';
import { voiceDriver } from '../../adapters/voice/index.js';
import { getSetting } from '../platform/settings.service.js';
import { voiceUrls } from './numbers.js';
import { registerJob } from '../../jobs/registry.js';

/** Countries where Meta lets businesses take WhatsApp calls but not place them. */
export const NO_OUTBOUND_COUNTRIES = ['NG', 'US', 'CA', 'EG', 'VN'];

async function driverFor() {
  const d = await voiceDriver('telnyx');
  if (d?.whatsapp) return d;
  const demo = await voiceDriver('demo');
  return demo?.whatsapp ? demo : null;
}

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));

async function whatsappChannel(ws, channelId) {
  const ch = await db('channels')
    .where({ workspace_id: ws.id, public_id: channelId, type: 'whatsapp' })
    .whereNot({ status: 'disconnected' })
    .first();
  if (!ch) throw new AppError('NOT_FOUND', 'WhatsApp channel not found.', 404);
  if (!ch.address)
    throw new AppError(
      'NO_NUMBER',
      'This WhatsApp channel has no phone number yet. Finish connecting it first.',
      422,
    );
  return ch;
}

async function lineFor(ws, ch) {
  return db('phone_numbers')
    .where({ workspace_id: ws.id, whatsapp_channel_id: ch.id, line_kind: 'whatsapp' })
    .whereNot({ status: 'released' })
    .first();
}

/** What the dashboard shows on a WhatsApp channel. */
export async function whatsappCallStatus(ws, channelId) {
  const cfg = (await getSetting('voice')).whatsappCalling ?? {};
  const ch = await whatsappChannel(ws, channelId);
  const line = await lineFor(ws, ch);
  const meta = json(line?.provider_meta);
  const country = (ws.country ?? '').toUpperCase();
  return {
    available: cfg.enabled !== false && Boolean(await driverFor()),
    on: Boolean(line && line.status === 'active' && meta.routed),
    state: !line ? 'off' : meta.routed ? 'on' : meta.signupUrl ? 'signup' : 'activating',
    lineId: line?.public_id ?? null,
    number: ch.address,
    signupUrl: line ? (meta.signupUrl ?? null) : null,
    // Meta: in these countries customers can call you, but you can't call them on WhatsApp.
    outboundAllowed: !NO_OUTBOUND_COUNTRIES.includes(country),
    isDemo: line?.provider === 'demo',
    lastError: meta.lastError ?? null,
  };
}

/**
 * Turn WhatsApp calls on. Idempotent: safe to press again ("Check again") while Telnyx is still
 * provisioning the number or the business is finishing Meta's signup.
 */
export async function startWhatsappCalls(ws, channelId) {
  const cfg = (await getSetting('voice')).whatsappCalling ?? {};
  if (cfg.enabled === false)
    throw new AppError('NOT_AVAILABLE', 'WhatsApp calls aren’t available yet.', 422);
  const driver = await driverFor();
  if (!driver)
    throw new AppError(
      'VOICE_NOT_CONFIGURED',
      'WhatsApp calls aren’t set up on this platform yet. Please contact support.',
      422,
    );
  const ch = await whatsappChannel(ws, channelId);
  const e164 = normalizePhone(ch.address, ws.country) ?? ch.address;
  let line = await lineFor(ws, ch);
  if (!line) {
    const taken = await db('phone_numbers')
      .where({ e164 })
      .whereNot({ status: 'released' })
      .first('id', 'workspace_id', 'line_kind');
    if (taken)
      throw new AppError(
        'NUMBER_TAKEN',
        'This number is already used as a phone line. Release that line first.',
        409,
      );
    const publicId = newPublicId();
    await db('phone_numbers').insert({
      public_id: publicId,
      workspace_id: ws.id,
      e164,
      provider: driver.provider === 'demo' ? 'demo' : 'telnyx',
      type: 'mobile',
      country: (ws.country ?? 'NG').slice(0, 2).toUpperCase(),
      capabilities: JSON.stringify({ voice: true, sms: false, whatsapp: true }),
      monthly_price: 0,
      cost_price: 0,
      currency: 'USD',
      line_kind: 'whatsapp',
      whatsapp_channel_id: ch.id,
      voice_channel_id: null,
      provider_meta: JSON.stringify({ routed: false }),
    });
    line = await db('phone_numbers').where({ public_id: publicId }).first();
  }
  const meta = json(line.provider_meta);
  const save = (patch) =>
    db('phone_numbers')
      .where({ id: line.id })
      .update({ provider_meta: JSON.stringify(Object.assign(meta, patch)) });

  try {
    // 1. Is the number in the platform's Telnyx WhatsApp account?
    const found = await driver.whatsapp.number(e164);
    if (!found) {
      const s = await getSetting('messaging');
      const appId = cfg.metaAppId || s.meta?.appId;
      if (!appId)
        throw new AppError(
          'VOICE_NOT_CONFIGURED',
          'WhatsApp calls need the platform’s Meta app linked to the calling provider. Please contact support.',
          422,
        );
      const expired = meta.signupExpiresAt && new Date(meta.signupExpiresAt) < new Date();
      if (!meta.signupUrl || expired) {
        const link = await driver.whatsapp.hostedSignup({
          appId,
          coexistence: Boolean(json(ch.config).coexistence),
        });
        await save({ signupUrl: link.url, signupExpiresAt: link.expiresAt, lastError: null });
      }
      return whatsappCallStatus(ws, channelId);
    }
    // 2. A TeXML app pointing at our webhook, 3. calling on, 4. routed to the app.
    if (!meta.appId) {
      const urls = voiceUrls(line);
      const appId = await driver.whatsapp.createApp({
        voiceUrl: urls.voiceUrl,
        statusCallback: urls.statusCallback,
        name: `whatsapp ${e164}`,
      });
      await save({ appId });
      await db('phone_numbers').where({ id: line.id }).update({ provider_sid: appId });
    }
    const calling = await driver.whatsapp.setCalling(e164, true);
    if (!calling.enabled) {
      await save({
        lastError:
          'Meta hasn’t allowed calling on this number yet (it needs a messaging limit of at least 2,000 people a day and a verified number).',
      });
      return whatsappCallStatus(ws, channelId);
    }
    await driver.whatsapp.setRouting(e164, meta.appId);
    const routed = await driver.whatsapp.routing(e164);
    await save({
      routed: routed.connectionId === meta.appId,
      signupUrl: null,
      lastError: null,
    });
  } catch (err) {
    if (err instanceof AppError) throw err;
    logger.warn({ err: err.message, ws: ws.id }, 'whatsapp calls: setup failed');
    await save({ lastError: String(err.message ?? err).slice(0, 300) });
    throw new AppError(
      'PROVIDER_ERROR',
      `The calling provider said: ${String(err.message ?? err).slice(0, 200)}`,
      502,
    );
  }
  return whatsappCallStatus(ws, channelId);
}

/** Turn WhatsApp calls off: calling disabled, routing cleared, the TeXML app removed. */
export async function stopWhatsappCalls(ws, channelId) {
  const ch = await whatsappChannel(ws, channelId);
  const line = await lineFor(ws, ch);
  if (!line) return whatsappCallStatus(ws, channelId);
  const meta = json(line.provider_meta);
  const driver = line.provider === 'demo' ? await voiceDriver('demo') : await voiceDriver('telnyx');
  if (driver?.whatsapp && meta.routed) {
    await driver.whatsapp.setCalling(line.e164, false).catch(() => {});
    await driver.whatsapp.setRouting(line.e164, null).catch(() => {});
  }
  if (driver?.whatsapp && meta.appId) await driver.whatsapp.deleteApp(meta.appId).catch(() => {});
  await db('phone_numbers')
    .where({ id: line.id })
    .update({ status: 'released', released_at: new Date() });
  return whatsappCallStatus(ws, channelId);
}

/** Job: finish setups that were waiting for Telnyx to provision a number (hourly via scheduler). */
export async function resumeWhatsappCalls() {
  const rows = await db('phone_numbers')
    .where({ line_kind: 'whatsapp', status: 'active' })
    .whereRaw("JSON_EXTRACT(provider_meta, '$.routed') = false")
    .limit(50);
  for (const r of rows) {
    const ws = await db('workspaces').where({ id: r.workspace_id }).first();
    const ch = await db('channels').where({ id: r.whatsapp_channel_id }).first('public_id');
    if (!ws || !ch) continue;
    await startWhatsappCalls(ws, ch.public_id).catch(() => {});
  }
  return rows.length;
}

registerJob('voice.whatsapp.resume', async () => resumeWhatsappCalls());
