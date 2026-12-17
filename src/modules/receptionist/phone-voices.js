/**
 * Which voice the AI receptionist speaks with on Voicebip lines (D-154). Voicebip does the speech itself
 * (Deepgram, ElevenLabs or Inworld voices from its catalogue), so the choice is per agent: we list the
 * catalogue with plain labels (female / male, Nigerian or African accent first) and set `tts_voice` on
 * every Voicebip line of the workspace when the business picks one. New lines are created with it.
 */
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { numberDriver } from './voicebip.js';
import { voiceDriver } from '../../adapters/voice/index.js';
import { receptionistSettings } from './settings.js';

// Deepgram Aura names (Aura 1 and 2); other providers usually say it in the display name.
const FEMALE =
  /\b(asteria|luna|stella|athena|hera|amalthea|andromeda|aurora|callista|cora|cordelia|delia|electra|harmonia|helena|iris|juno|minerva|ophelia|pandora|phoebe|selene|thalia|theia|vesta|female|woman|girl|lady|feminine)\b/i;
const MALE =
  /\b(orion|arcas|perseus|angus|orpheus|helios|zeus|apollo|aries|atlas|draco|hermes|hyperion|janus|jupiter|mars|neptune|odysseus|pluto|saturn|male|man|boy|gentleman|masculine)\b/i;
const NIGERIAN = /nigeria|naija|yoruba|igbo|hausa|lagos|abuja|\bng\b|-ng\b/i;
const AFRICAN = /africa|ghana|kenya|west african/i;

/** { gender: 'female'|'male'|null, accent: 'nigerian'|'african'|null } from a voice's id and name. */
export function describeVoice(v) {
  const text = `${v.name} ${v.id}`.replace(/[_-]/g, ' ');
  const female = FEMALE.test(text);
  const male = MALE.test(text) && !/\bfemale\b/i.test(text);
  const raw = `${v.name} ${v.id}`;
  return {
    gender: female && !male ? 'female' : male && !female ? 'male' : null,
    accent: NIGERIAN.test(raw) ? 'nigerian' : AFRICAN.test(raw) ? 'african' : null,
  };
}

const rank = (v) => (v.accent === 'nigerian' ? 0 : v.accent === 'african' ? 1 : 2);

const cache = new Map();
const TTL = 60 * 60 * 1000;

async function voicebipLines(wsId) {
  return db('phone_numbers')
    .where({ workspace_id: wsId, provider: 'voicebip', status: 'active' })
    .orderBy('id');
}

/** The driver to ask: one of the workspace's own lines, else the platform's Voicebip account. */
async function driverFor(wsId) {
  const [line] = await voicebipLines(wsId);
  if (line) return { driver: await numberDriver(line), own: Boolean(line.own_account) };
  return { driver: await voiceDriver('voicebip').catch(() => null), own: false };
}

/**
 * Voices for the picker: { available, voices: [{ id, name, gender, accent, isDefault }] }, Nigerian and
 * African voices first, then female, then male. `available` is false when Voicebip isn't set up.
 */
export async function phoneVoices(ws) {
  const { driver, own } = await driverFor(ws.id);
  if (!driver?.listVoices) return { available: false, voices: [] };
  const key = own ? `ws:${ws.id}` : 'platform';
  const hit = cache.get(key);
  let list = hit && hit.at > Date.now() - TTL ? hit.voices : null;
  if (!list) {
    try {
      list = await driver.listVoices();
      cache.set(key, { at: Date.now(), voices: list });
    } catch (err) {
      logger.warn({ err: err.message }, 'voicebip voice list failed');
      return { available: true, voices: [], error: 'We couldn’t load the voices just now.' };
    }
  }
  const voices = list
    .map((v) => ({ ...v, ...describeVoice(v) }))
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        ['female', 'male', null].indexOf(a.gender) - ['female', 'male', null].indexOf(b.gender) ||
        a.name.localeCompare(b.name),
    );
  return { available: true, voices };
}

/**
 * The voice a line must speak with (D-161): the business's choice, else a fixed pick from the catalogue
 * (Nigerian female, African female, any female, Voicebip's default, first). Pinning it means Voicebip never
 * falls back to its "platform default", which can differ between turns.
 */
export async function wantedVoice(ws) {
  const chosen = receptionistSettings(ws).phoneVoice;
  if (chosen) return chosen;
  const { voices = [] } = await phoneVoices(ws).catch(() => ({ voices: [] }));
  const female = voices.filter((v) => v.gender === 'female');
  const pick =
    female.find((v) => v.accent === 'nigerian') ??
    female.find((v) => v.accent === 'african') ??
    voices.find((v) => v.isDefault) ??
    female[0] ??
    voices[0];
  return pick?.id ?? null;
}

const metaOf = (line) =>
  typeof line.provider_meta === 'string'
    ? JSON.parse(line.provider_meta)
    : (line.provider_meta ?? {});

/**
 * Make sure a Voicebip line's agent has the wanted voice set explicitly. Runs after calls (never during
 * one, so a call never changes voice halfway) and remembers what it set in `provider_meta.voice`.
 * Never throws.
 */
export async function ensureLineVoice(ws, line) {
  try {
    if (line.provider !== 'voicebip' || line.status !== 'active') return false;
    const want = await wantedVoice(ws);
    const meta = metaOf(line);
    if (!want || meta.voice === want) return false;
    const driver = await numberDriver(line);
    if (!driver?.setVoice || !(await driver.setVoice(line, want))) return false;
    await db('phone_numbers')
      .where({ id: line.id })
      .update({ provider_meta: JSON.stringify({ ...meta, voice: want }) });
    return true;
  } catch (err) {
    logger.warn({ err: err.message, line: line.public_id }, 'voicebip voice pin failed');
    return false;
  }
}

/** Tests: forget the cached catalogue. */
export const clearVoiceCache = () => cache.clear();

/** Put the chosen voice on every Voicebip line of the workspace. Throws a plain-words error on refusal. */
export async function applyPhoneVoice(ws, voiceId) {
  const lines = await voicebipLines(ws.id);
  let updated = 0;
  for (const line of lines) {
    const driver = await numberDriver(line);
    if (!driver?.setVoice) continue;
    try {
      if (await driver.setVoice(line, voiceId)) {
        updated++;
        await db('phone_numbers')
          .where({ id: line.id })
          .update({ provider_meta: JSON.stringify({ ...metaOf(line), voice: voiceId || null }) });
      }
    } catch (err) {
      logger.warn({ err: err.message, line: line.public_id }, 'voicebip voice change failed');
      throw new AppError(
        'VOICE_REJECTED',
        err.status === 400
          ? 'Voicebip didn’t accept that voice. Pick another one from the list.'
          : 'We couldn’t change the voice on your phone line just now. Please try again.',
        422,
      );
    }
  }
  return { updated };
}
