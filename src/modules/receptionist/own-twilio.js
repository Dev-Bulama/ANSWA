/**
 * Phone lines on the business's own Twilio account (D-195). The platform's providers don't cover every
 * country, so a business anywhere Twilio sells numbers can paste its Account SID + Auth Token, then
 * either use a number it already has on Twilio (we only point its webhooks at us) or get a new one in
 * its country on its own bill. Credentials are encrypted in `integrations` (provider `twilio_voice`);
 * lines are `phone_numbers.own_account` with provider `twilio` (no plan line or minute limits).
 */
import { db } from '../../db/knex.js';
import { encrypt, decrypt } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import { normalizePhone } from '../../lib/phone.js';
import { getSetting } from '../platform/settings.service.js';
import { twilioVoiceDriver } from '../../adapters/voice/index.js';

export const PROVIDER = 'twilio_voice';

let factory = null;
/** Tests: build the business's Twilio driver from its saved credentials (`(creds) => driver`). */
export function setOwnTwilioFactory(fn) {
  factory = fn;
}

const row = (wsId) =>
  db('integrations')
    .where({ workspace_id: wsId, provider: PROVIDER })
    .whereNot('status', 'disconnected')
    .first();

async function build(creds) {
  const d = factory
    ? await factory(creds)
    : twilioVoiceDriver({
        apiBase: (await getSetting('voice')).twilio?.apiBase ?? 'https://api.twilio.com/2010-04-01',
        ...creds,
      });
  return d ? { ...d, own: true } : null;
}

/** The business's own Twilio driver, or null when it hasn't connected one. */
export async function ownTwilioDriver(wsId) {
  const r = await row(wsId);
  if (!r?.credentials_enc) return null;
  return build(JSON.parse(decrypt(r.credentials_enc)));
}

export async function twilioStatus(ws) {
  const r = await row(ws.id);
  const lines = await db('phone_numbers')
    .where({ workspace_id: ws.id, own_account: true, provider: 'twilio' })
    .whereNot({ status: 'released' })
    .count({ n: '*' })
    .first();
  const cfg = (await getSetting('voice')).ownTwilio ?? {};
  return {
    allowed: cfg.allowed !== false,
    connected: Boolean(r),
    accountSid: r ? JSON.parse(decrypt(r.credentials_enc)).accountSid : null,
    lines: Number(lines.n),
    connectedAt: r?.created_at ?? null,
  };
}

/** Check the SID + token against Twilio, then save them encrypted. */
export async function connectTwilio(ws, { accountSid, authToken }) {
  const cfg = (await getSetting('voice')).ownTwilio ?? {};
  if (cfg.allowed === false)
    throw new AppError('NOT_ALLOWED', 'Connecting your own Twilio account isn’t available.', 403);
  const creds = { accountSid: accountSid.trim(), authToken: authToken.trim() };
  const driver = await build(creds);
  try {
    await driver.testConnection();
  } catch (err) {
    throw new AppError(
      'TWILIO_KEY_REJECTED',
      err.status === 401 || err.status === 403 || err.status === 404
        ? 'Twilio didn’t accept that Account SID and Auth Token. Copy both again from the Twilio Console home page.'
        : `We couldn’t reach Twilio: ${String(err.message).slice(0, 200)}`,
      422,
      { details: { fields: { authToken: 'Twilio didn’t accept these details' } } },
    );
  }
  const data = {
    status: 'connected',
    credentials_enc: encrypt(JSON.stringify(creds)),
    config: JSON.stringify({}),
    last_error: null,
  };
  const existing = await db('integrations')
    .where({ workspace_id: ws.id, provider: PROVIDER })
    .first();
  if (existing) await db('integrations').where({ id: existing.id }).update(data);
  else await db('integrations').insert({ workspace_id: ws.id, provider: PROVIDER, ...data });
  return twilioStatus(ws);
}

export async function disconnectTwilio(ws) {
  const s = await twilioStatus(ws);
  if (s.lines)
    throw new AppError(
      'LINES_ACTIVE',
      'Remove the phone lines on your Twilio account first, then disconnect it.',
      409,
    );
  await db('integrations').where({ workspace_id: ws.id, provider: PROVIDER }).delete();
  return twilioStatus(ws);
}

async function driverOrThrow(ws) {
  const d = await ownTwilioDriver(ws.id);
  if (!d) throw new AppError('TWILIO_NOT_CONNECTED', 'Connect your Twilio account first.', 409);
  return d;
}

const twilioError = (err) => {
  if (err instanceof AppError) return err;
  if (err.status === 401 || err.status === 403)
    return new AppError(
      'TWILIO_KEY_REJECTED',
      'Twilio rejected your details. Connect your account again with a current Auth Token.',
      422,
    );
  return new AppError('TWILIO_FAILED', `Twilio said: ${String(err.message).slice(0, 300)}`, 502);
};

/** Numbers already on their Twilio account that can take calls (and whether one is in use here). */
export async function listTwilioNumbers(ws) {
  const driver = await driverOrThrow(ws);
  let list;
  try {
    list = await driver.listOwnNumbers();
  } catch (err) {
    throw twilioError(err);
  }
  const used = new Set(
    await db('phone_numbers').whereNot({ status: 'released' }).pluck('provider_sid'),
  );
  return list
    .filter((n) => n.capabilities.voice)
    .map((n) => ({
      sid: n.sid,
      e164: n.e164,
      name: n.friendlyName,
      inUse: used.has(n.sid),
      // Already answering somewhere else: say so before they move it.
      elsewhere: Boolean(n.voiceUrl) && !/\/voice\/incoming\//.test(n.voiceUrl),
    }));
}

/**
 * A line on their Twilio account: an existing number (`sid`) or a new one in `country`. Same wiring as
 * platform lines (voice channel + SMS channel on their credentials); no plan line limit.
 */
export async function connectTwilioLine(
  ws,
  { sid = null, country = 'US', areaCode = null },
  { botId },
) {
  const driver = await driverOrThrow(ws);
  const { buyNumber, lineError } = await import('./numbers.js');
  try {
    if (sid) {
      const n = (await driver.listOwnNumbers()).find((x) => x.sid === sid);
      if (!n) throw new AppError('NOT_FOUND', 'That number isn’t on your Twilio account.', 404);
      const c = countryOf(n.e164) ?? country;
      return await buyNumber(
        ws,
        { e164: n.e164, country: c, locality: n.friendlyName ?? null },
        { botId, driver, existing: { sid } },
      );
    }
    let found = await driver.searchNumbers({ country, type: 'local', areaCode, limit: 5 });
    if (!found.length && areaCode)
      found = await driver.searchNumbers({ country, type: 'local', limit: 5 });
    if (!found.length)
      throw new AppError(
        'NO_NUMBERS',
        'Twilio has no free local numbers there right now. Try another area code, or buy one in the Twilio Console and pick it under “A number I already have”.',
        409,
      );
    let last;
    for (const n of found.slice(0, 3)) {
      try {
        return await buyNumber(
          ws,
          { e164: n.e164, country, locality: n.locality },
          { botId, found: n, driver },
        );
      } catch (err) {
        last = err;
      }
    }
    throw last;
  } catch (err) {
    if (err instanceof AppError && err.code !== 'NUMBER_PURCHASE_FAILED') throw err;
    // Twilio often needs an address or ID document (regulatory bundle) before it sells a number.
    const msg = String(err.details?.provider ?? err.message ?? '');
    if (/address|bundle|regulat|identity|document/i.test(msg))
      throw new AppError(
        'TWILIO_REGULATORY',
        'Twilio needs your business address or ID before it sells a number in that country. Add it in the Twilio Console (Phone Numbers → Regulatory Compliance), buy the number there, then pick it under “A number I already have”.',
        422,
      );
    throw err instanceof AppError ? err : lineError(twilioError(err), country);
  }
}

/** Country of an E.164 number (best effort, for numbers they bring). */
function countryOf(e164) {
  const n = normalizePhone(e164, 'US');
  if (!n) return null;
  if (n.startsWith('+1')) return null; // US/CA share +1: keep what they picked
  const map = {
    '+44': 'GB',
    '+234': 'NG',
    '+27': 'ZA',
    '+254': 'KE',
    '+61': 'AU',
    '+64': 'NZ',
    '+353': 'IE',
  };
  return Object.entries(map).find(([p]) => n.startsWith(p))?.[1] ?? null;
}
