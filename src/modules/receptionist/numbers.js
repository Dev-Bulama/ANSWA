/**
 * Phone lines for the AI receptionist (D-063, D-067). Numbers come from the
 * platform's own provider accounts (Telnyx by default, Signals for Nigeria,
 * Twilio) and are included in the business's plan: businesses never see a
 * price or a provider. One call connects a line: pick the first free number in
 * their country, wire it to the receptionist, show how to forward their
 * existing number.
 */
import crypto from 'node:crypto';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { encrypt } from '../../lib/crypto.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import { normalizePhone } from '../../lib/phone.js';
import { assertWithinLimit } from '../../lib/planLimits.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { getSetting, getSecret } from '../platform/settings.service.js';
import { voiceDriver, providerStatus } from '../../adapters/voice/index.js';
import { numberDriver, ownDriver } from './voicebip.js';
import { receptionistSettings } from './settings.js';

const base = () => env.APP_URL.replace(/\/$/, '');
export const voiceUrls = (n) => ({
  voiceUrl: `${base()}/voice/incoming/${n.public_id}`,
  statusCallback: `${base()}/voice/number-status/${n.public_id}`,
  // Voicebip (D-128): every caller turn and call event comes here.
  byomUrl: `${base()}/voice/byom/${n.public_id}`,
});

const notAvailable = () =>
  new AppError(
    'VOICE_NOT_CONFIGURED',
    'Phone lines aren’t available on this platform yet. Please contact support.',
    422,
  );

/** Provider cost of a number (what the platform pays; never shown to businesses). */
async function costFor(type, found) {
  if (found?.cost?.monthly)
    return { cost: Math.round(found.cost.monthly * 100), currency: found.cost.currency ?? 'USD' };
  const p = (await getSetting('voice')).pricing;
  return { cost: p.numberCost[type] ?? p.numberCost.local, currency: p.currency };
}

/** A provider refusal because the platform's provider account has too little money. */
export const lowBalance = (err) =>
  err?.status === 402 ||
  /insufficient (funds|balance)|balance (is )?too low|top ?up your (balance|account)|more than your current balance/i.test(
    String(err?.message ?? ''),
  );

const staffAlerted = new Map();
/** Tell platform staff (in-app + email) once an hour per provider that the voice account needs a top-up. */
async function alertStaffLowBalance(provider, detail) {
  const last = staffAlerted.get(provider) ?? 0;
  if (Date.now() - last < 3600_000) return;
  staffAlerted.set(provider, Date.now());
  const { notifyStaff } = await import('../notifications/service.js');
  const name =
    { voicebip: 'Voicebip', telnyx: 'Telnyx', twilio: 'Twilio', signals: 'Signals' }[provider] ??
    provider;
  await notifyStaff({
    type: 'billing',
    title: `Top up the ${name} account: businesses can’t get phone lines`,
    body: `A business tried to get a phone line and ${name} refused for low balance: ${String(detail).slice(0, 240)}`,
    link: '/app/admin/voice',
  });
}

export async function searchNumbers({
  country = 'US',
  type = 'local',
  areaCode,
  contains,
  limit = 8,
}) {
  const driver = await voiceDriver(null, { country });
  if (!driver) throw notAvailable();
  const results = await driver.searchNumbers({ country, type, areaCode, contains, limit });
  return {
    demo: Boolean(driver.isMock),
    // Providers don't always answer in strict E.164 ("1 905…", "+1 (905) …"): fix it here, drop the rest.
    numbers: results
      .map(({ cost: _cost, block: _block, ...n }) => ({
        ...n,
        e164: normalizePhone(n.e164, country),
      }))
      .filter((n) => n.e164),
  };
}

/**
 * D-195: what a business in `country` can do for a phone line: a line from us (a real provider covers the
 * country), or its own account (Twilio anywhere, Voicebip for Nigeria).
 */
export async function lineOptions(ws, country) {
  const driver = await voiceDriver(null, { country }).catch(() => null);
  const configured = Object.values(await providerStatus()).some((p) => p.configured);
  const { twilioStatus } = await import('./own-twilio.js');
  const { ownStatus } = await import('./voicebip.js');
  const [twilio, voicebip] = await Promise.all([twilioStatus(ws), ownStatus(ws)]);
  return {
    country,
    // A real line from the platform in this country (not demo numbers).
    platform: Boolean(driver && !driver.isMock),
    // Demo numbers only because nothing real covers this country while real providers exist elsewhere.
    uncovered: Boolean(configured && (!driver || driver.isMock)),
    demo: Boolean(driver?.isMock),
    own: {
      twilio,
      voicebip: { ...voicebip, fits: country === 'NG' },
    },
  };
}

export function serializeNumber(n) {
  return {
    id: n.public_id,
    e164: n.e164,
    type: n.type,
    country: n.country,
    locality: n.locality,
    isDemo: n.provider === 'demo',
    ownAccount: Boolean(n.own_account),
    provider: n.own_account ? n.provider : undefined,
    lineKind: n.line_kind ?? 'phone',
    // D-217: answered by ElevenLabs over SIP (see receptionist/ai-phone.js).
    aiEngine: n.ai_engine ?? 'builtin',
    paused: Boolean(n.paused),
    capabilities: typeof n.capabilities === 'string' ? JSON.parse(n.capabilities) : n.capabilities,
    forwardedFrom: n.forwarded_from,
    status: n.status,
    setup:
      (typeof n.provider_meta === 'string' ? JSON.parse(n.provider_meta) : n.provider_meta)
        ?.routed === false
        ? 'activating'
        : 'ready',
    createdAt: n.created_at,
  };
}

/**
 * Take a number and wire it up: a Phone channel for the receptionist, and an
 * SMS channel on the same number where the provider can text from it (Twilio).
 */
export async function buyNumber(
  ws,
  { e164, type = 'local', country = 'US', locality = null },
  { botId = null, found = null, driver: chosen = null, existing = null } = {},
) {
  const own = Boolean(chosen?.own);
  // Lines on the business's own provider account are on their bill: no plan limit.
  if (!own) {
    const active = await db('phone_numbers')
      .where({ workspace_id: ws.id, own_account: false, line_kind: 'phone' })
      .whereNot({ status: 'released' })
      .count({ n: '*' })
      .first();
    await assertWithinLimit(ws, 'phone_numbers', Number(active.n));
  }
  const driver = chosen ?? (await voiceDriver(null, { country }));
  if (!driver) throw notAvailable();
  const number = normalizePhone(e164, country) ?? e164;
  if (
    await db('phone_numbers').where({ e164: number }).whereNot({ status: 'released' }).first('id')
  )
    throw new AppError('NUMBER_TAKEN', 'That number is already in use.', 409);
  const { cost, currency } = await costFor(type, found);
  const publicId = newPublicId();
  const row = {
    public_id: publicId,
    workspace_id: ws.id,
    e164: number,
    provider: driver.provider,
    type,
    country,
    locality,
    capabilities: JSON.stringify({
      voice: true,
      sms: driver.provider === 'twilio' || Boolean(driver.isMock),
    }),
    monthly_price: 0, // included in the plan
    cost_price: own ? 0 : cost,
    currency,
    own_account: own,
  };
  // Voicebip lines get an explicit voice from the start (D-161).
  const pinned =
    driver.provider === 'voicebip'
      ? await (await import('./phone-voices.js')).wantedVoice(ws).catch(() => null)
      : null;
  let bought;
  try {
    // D-195: a number the business already has on its own account: point it at us, don't buy one.
    if (existing?.sid) {
      await driver.updateNumber(existing.sid, { ...voiceUrls(row), smsUrl: null });
      bought = { sid: existing.sid, meta: { attached: true } };
    } else
      bought = await driver.buyNumber(number, {
        ...voiceUrls(row),
        smsUrl: null,
        name: `${ws.name} · ${number}`,
        providerId: found?.providerId ?? null,
        greeting: `Hello, this is ${ws.name}.`,
        voice: pinned || receptionistSettings(ws).phoneVoice || undefined,
      });
  } catch (err) {
    logger.warn({ err: err.message, provider: driver.provider }, 'number purchase failed');
    // The business's own account: let the caller explain a bad key or low balance.
    if (own && [401, 402, 403].includes(err.status)) throw err;
    // The platform's provider account is out of money: not the business's problem to solve.
    if (!own && lowBalance(err)) {
      await alertStaffLowBalance(driver.provider, err.message).catch(() => {});
      throw new AppError(
        'LINES_UNAVAILABLE',
        'Phone lines are briefly unavailable. We’ve told our team and they’re sorting it out. Please try again a little later.',
        503,
      );
    }
    // Telnyx 85000/85001: the number came from our search moments ago, so its account can't order it.
    const refused = /search for the number|don.t recognize the number|no longer available/i.test(
      String(err.message),
    );
    throw new AppError(
      'NUMBER_PURCHASE_FAILED',
      refused
        ? `The phone provider wouldn’t sell that number. Usually its account can’t buy numbers yet (it needs to be verified and have a balance). The platform admin can check by buying a number in the ${driver.provider === 'telnyx' ? 'Telnyx' : 'provider’s'} portal. (${err.message})`
        : `We couldn’t set up that number: ${err.message}`,
      502,
      { details: { provider: String(err.message).slice(0, 300) } },
    );
  }
  const finalE164 = bought.e164 ?? number;
  const textable = driver.provider === 'twilio' || driver.isMock;
  const cfg = await getSetting('voice');
  const smsCreds =
    driver.provider === 'twilio'
      ? encrypt(
          JSON.stringify({
            accountSid: driver.accountSid ?? cfg.twilio.accountSid,
            authToken: driver.authToken ?? (await getSecret('voice.twilio.authToken')),
            from: number,
          }),
        )
      : null;
  const voiceCh = newPublicId();
  const smsCh = newPublicId();
  await db('channels').insert([
    {
      public_id: voiceCh,
      workspace_id: ws.id,
      type: 'voice',
      provider: driver.isMock ? 'demo' : driver.provider,
      name: `Phone ${finalE164}`,
      bot_id: botId,
      external_id: `voice:${finalE164}`,
      address: finalE164,
      status: 'active',
      config: JSON.stringify({}),
    },
    ...(textable
      ? [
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
        ]
      : []),
  ]);
  const vc = await db('channels').where({ public_id: voiceCh }).first('id');
  const sc = textable ? await db('channels').where({ public_id: smsCh }).first('id') : null;
  await db('phone_numbers').insert({
    ...row,
    // Voicebip can hand out a different number than the one listed (auto-provision).
    e164: finalE164,
    provider_sid: bought.sid,
    provider_meta: JSON.stringify({ ...(bought.meta ?? {}), ...(pinned ? { voice: pinned } : {}) }),
    voice_channel_id: vc.id,
    sms_channel_id: sc?.id ?? null,
  });
  // Twilio: inbound SMS on this number goes to the normal Twilio SMS webhook for the new SMS channel.
  if (driver.provider === 'twilio')
    await driver.updateNumber(bought.sid, {
      ...voiceUrls(row),
      smsUrl: `${base()}/webhooks/twilio/${smsCh}`,
    });
  // Signals: the number is routed once the purchase settles.
  if (bought.meta?.routed === false)
    await enqueue(
      'voice.route',
      { publicId },
      { workspaceId: ws.id, delayMs: 20_000, maxAttempts: 10 },
    );
  return db('phone_numbers').where({ public_id: publicId }).first();
}

/** One click: the first free number in the business's country (near an area code if given). */
/**
 * Provider failures (bad key, unsupported country, missing regulatory documents…) arrive as plain errors,
 * which the error middleware would show as "Something went wrong". Say what happened instead.
 */
export function lineError(err, country) {
  if (err instanceof AppError) return err;
  const name = (() => {
    try {
      return new Intl.DisplayNames(['en'], { type: 'region' }).of(country) ?? country;
    } catch {
      return country;
    }
  })();
  const detail = String(err?.message ?? err).slice(0, 300);
  const status = err?.status;
  let message;
  if (status === 401 || status === 403)
    message =
      'The phone provider rejected the platform’s API key. The platform admin needs to check Admin → Voice.';
  else if (/account id/i.test(detail)) message = detail;
  else if (status === 400 || status === 404 || status === 422)
    message = `Phone numbers in ${name} can’t be set up automatically right now (some countries need documents first). Try another country, or forward your existing line.`;
  else message = `The phone provider didn’t respond. Please try again in a minute.`;
  logger.warn({ err: detail, status, country }, 'connect line failed');
  return new AppError('VOICE_PROVIDER_ERROR', message, 502, { details: { provider: detail } });
}

export async function connectLine(ws, params = {}, opts = {}) {
  const c = params.country ?? ws.country ?? (await getSetting('voice')).defaultCountry;
  // The admin routes this country to a provider that has no keys yet: the fallback would fail confusingly.
  const rule = (await getSetting('voice')).countryProviders?.[c];
  if (
    rule &&
    rule !== 'default' &&
    !(await providerStatus())[rule]?.configured &&
    env.DEMO_MODE !== 'on'
  )
    throw new AppError(
      'VOICE_NOT_CONFIGURED',
      `Phone lines in this country come from ${rule === 'signals' ? 'Signals (PressOne)' : rule}, which isn’t connected yet. The platform admin can add its keys in Admin → Voice.`,
      503,
    );
  try {
    return await connectLineIn(ws, { ...params, country: c }, opts);
  } catch (err) {
    throw lineError(err, c);
  }
}

/** A line on the business's own Voicebip account (D-128): their bill, no plan line limit. */
export async function connectOwnLine(ws, { areaCode = null } = {}, { botId = null } = {}) {
  const driver = await ownDriver(ws.id);
  if (!driver)
    throw new AppError('VOICEBIP_NOT_CONNECTED', 'Connect your Voicebip account first.', 409);
  try {
    return await connectLineIn(ws, { country: 'NG', areaCode }, { botId, driver });
  } catch (err) {
    if (err.status === 401 || err.status === 403)
      throw new AppError(
        'VOICEBIP_KEY_REJECTED',
        'Voicebip rejected your API key. Connect your account again with a current key.',
        422,
      );
    if (err.status === 402)
      throw new AppError(
        'VOICEBIP_NO_BALANCE',
        'Your Voicebip balance is too low for a new number. Top up in your Voicebip dashboard, then try again.',
        402,
      );
    throw lineError(err, 'NG');
  }
}

async function connectLineIn(
  ws,
  { country: c, areaCode = null, type = 'local' },
  { botId = null, driver: chosen = null },
) {
  const driver = chosen ?? (await voiceDriver(null, { country: c }));
  if (!driver) throw notAvailable();
  let found = await driver.searchNumbers({ country: c, type, areaCode, limit: 5 });
  if (!found.length && areaCode) found = await driver.searchNumbers({ country: c, type, limit: 5 });
  if (!found.length)
    throw new AppError(
      'NO_NUMBERS',
      'No numbers are free in that area right now. Try another area code, or leave it empty.',
      409,
    );
  let lastErr;
  for (const n of found.slice(0, 3)) {
    try {
      return await buyNumber(
        ws,
        { e164: n.e164, type, country: c, locality: n.locality },
        { botId, found: n, driver: chosen },
      );
    } catch (err) {
      if (err.code === 'PLAN_LIMIT' || err.code === 'VOICE_NOT_CONFIGURED') throw err;
      lastErr = err;
    }
  }
  throw lastErr;
}

registerJob('voice.route', async ({ publicId }) => {
  const n = await db('phone_numbers').where({ public_id: publicId, status: 'active' }).first();
  if (!n) return;
  const driver = await numberDriver(n);
  if (!driver?.routeNumber) return;
  if (!(await driver.routeNumber(n))) throw new Error('Number not active yet');
  const meta =
    typeof n.provider_meta === 'string' ? JSON.parse(n.provider_meta) : (n.provider_meta ?? {});
  await db('phone_numbers')
    .where({ id: n.id })
    .update({ provider_meta: JSON.stringify({ ...meta, routed: true }) });
});

export async function releaseNumber(n) {
  if (n.ai_engine === 'elevenlabs') {
    const { releaseAiLine } = await import('./ai-phone.js');
    return releaseAiLine(n);
  }
  const driver = await numberDriver(n);
  const meta =
    typeof n.provider_meta === 'string'
      ? JSON.parse(n.provider_meta || '{}')
      : (n.provider_meta ?? {});
  // D-195: a number the business brought from its own account stays theirs: we only unhook it.
  if (meta?.attached) {
    if (driver?.updateNumber && n.provider_sid)
      await driver
        .updateNumber(n.provider_sid, { voiceUrl: '', statusCallback: '', smsUrl: '' })
        .catch((err) => logger.warn({ err: err.message }, 'unhooking own number failed'));
  } else if (driver && n.provider_sid && n.provider !== 'demo') await driver.releaseNumber(n);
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
    carrier:
      'Most mobile networks (MTN, Airtel, Glo, 9mobile, Safaricom, Vodacom, Rogers, Bell, Telus, Fido, T-Mobile, AT&T, EE, Vodafone)',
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
    carrier: 'Home phone in Canada (Bell, Telus, Rogers)',
    note: 'Dial *92 then {number} for calls you don’t answer, and *90 then {number} when the line is busy. *93 and *91 turn them off.',
  },
  {
    carrier: 'Landline / VoIP / PBX',
    note: 'Set “forward on no answer” to {number} in your phone system’s settings or ask your provider.',
  },
];
