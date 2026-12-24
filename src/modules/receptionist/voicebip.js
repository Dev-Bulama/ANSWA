/**
 * Voicebip lines on the business's own account (D-128). The platform's Voicebip
 * account is a normal voice provider (Admin → Voice, plan limits apply). A
 * business can instead paste its own Voicebip API key: we check it, create a
 * webhook signing secret through their API when they don't paste one, keep both
 * encrypted in `integrations` (provider `voicebip`), and their lines are marked
 * `phone_numbers.own_account` (their bill: no phone-line or minute limits).
 */
import { db } from '../../db/knex.js';
import { encrypt, decrypt } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import { getSetting } from '../platform/settings.service.js';
import { voiceDriver, voicebipVoiceDriver } from '../../adapters/voice/index.js';

export const PROVIDER = 'voicebip';

let factory = null;
/** Tests: build the business's driver from its saved credentials (`(creds) => driver`). */
export function setOwnVoicebipFactory(fn) {
  factory = fn;
}

const row = (wsId) =>
  db('integrations')
    .where({ workspace_id: wsId, provider: PROVIDER })
    .whereNot('status', 'disconnected')
    .first();

async function buildOwn(creds) {
  if (factory) return factory(creds);
  const cfg = (await getSetting('voice')).voicebip ?? {};
  return voicebipVoiceDriver({ ...cfg, ...creds, own: true });
}

/** The business's own provider driver (Voicebip by default, Twilio D-195), or null when not connected. */
export async function ownDriver(wsId, provider = PROVIDER) {
  if (provider === 'twilio') return (await import('./own-twilio.js')).ownTwilioDriver(wsId);
  const r = await row(wsId);
  if (!r?.credentials_enc) return null;
  return buildOwn(JSON.parse(decrypt(r.credentials_enc)));
}

/** The driver that owns this number: the business's own account (Voicebip or Twilio), or the platform's. */
export async function numberDriver(number) {
  if (!number) return null;
  if (number.own_account) return ownDriver(number.workspace_id, number.provider);
  return voiceDriver(number.provider);
}

export async function ownStatus(ws) {
  const cfg = (await getSetting('voice')).voicebip ?? {};
  const r = await row(ws.id);
  const lines = await db('phone_numbers')
    .where({ workspace_id: ws.id, own_account: true })
    .whereNot({ status: 'released' })
    .count({ n: '*' })
    .first();
  return {
    allowed: cfg.allowOwnAccount !== false,
    connected: Boolean(r),
    status: r?.status ?? null,
    lastError: r?.last_error ?? null,
    lines: Number(lines.n),
    connectedAt: r?.created_at ?? null,
  };
}

/** Check the key, get a signing secret (theirs or a fresh one), save both encrypted. */
export async function connectOwn(ws, { apiKey, signingSecret = '' }) {
  const cfg = (await getSetting('voice')).voicebip ?? {};
  if (cfg.allowOwnAccount === false)
    throw new AppError('NOT_ALLOWED', 'Connecting your own Voicebip account isn’t available.', 403);
  const creds = { apiKey: apiKey.trim(), signingSecret: signingSecret.trim() };
  const driver = await buildOwn(creds);
  let balance;
  try {
    ({ balance = null } = await driver.testConnection());
  } catch (err) {
    throw new AppError(
      'VOICEBIP_KEY_REJECTED',
      err.status === 401 || err.status === 403
        ? 'Voicebip didn’t accept that API key. Copy it again from your Voicebip dashboard → API keys.'
        : `We couldn’t reach Voicebip: ${String(err.message).slice(0, 200)}`,
      422,
      { details: { fields: { apiKey: 'Voicebip didn’t accept this key' } } },
    );
  }
  let generated = false;
  if (!creds.signingSecret) {
    try {
      creds.signingSecret = await driver.rotateSigningSecret();
      generated = true;
    } catch (err) {
      throw new AppError(
        'VOICEBIP_SECRET_FAILED',
        `Voicebip accepted the key but we couldn’t create a webhook signing secret (${String(err.message).slice(0, 160)}). Paste your signing secret from the Voicebip dashboard instead.`,
        422,
        { details: { fields: { signingSecret: 'Paste it from Voicebip → Workspace' } } },
      );
    }
  }
  const data = {
    status: 'connected',
    credentials_enc: encrypt(JSON.stringify(creds)),
    config: JSON.stringify({ generatedSecret: generated }),
    last_error: null,
  };
  const existing = await db('integrations')
    .where({ workspace_id: ws.id, provider: PROVIDER })
    .first();
  if (existing) await db('integrations').where({ id: existing.id }).update(data);
  else await db('integrations').insert({ workspace_id: ws.id, provider: PROVIDER, ...data });
  return { ...(await ownStatus(ws)), balance, generatedSecret: generated };
}

export async function disconnectOwn(ws) {
  const s = await ownStatus(ws);
  if (s.lines)
    throw new AppError(
      'LINES_ACTIVE',
      'Release the phone lines on your Voicebip account first, then disconnect it.',
      409,
    );
  await db('integrations').where({ workspace_id: ws.id, provider: PROVIDER }).delete();
  return ownStatus(ws);
}

// ---------------- live-test diagnostics (D-129) ----------------
// The last few webhook requests (in memory, this process only): event, status and how long
// our reply took. Voicebip waits for each reply, so slow turns mean silence on the call.
const RECENT = [];
export function noteWebhook(entry) {
  RECENT.unshift({ ...entry, at: new Date().toISOString() });
  RECENT.length = Math.min(RECENT.length, 25);
}
export const recentWebhooks = () => RECENT.slice();
