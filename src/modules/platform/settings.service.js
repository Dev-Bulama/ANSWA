/**
 * Platform settings: typed defaults (src/config/defaults.js) merged with DB
 * values, cached in memory, refreshed every 60 s and on every write.
 * Secret keys are encrypted at rest and only ever returned masked to clients.
 */
import { db } from '../../db/knex.js';
import { SETTING_DEFAULTS, SECRET_KEYS } from '../../config/defaults.js';
import { encrypt, decrypt, maskSecret } from '../../lib/crypto.js';
import { env } from '../../config/env.js';

let cache = null;
let loadedAt = 0;
const TTL_MS = 60_000;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function deepMerge(base, over) {
  if (!isPlainObject(base) || !isPlainObject(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = deepMerge(base[k], v);
  return out;
}

function parse(value) {
  if (value == null) return null;
  return typeof value === 'string' ? JSON.parse(value) : value;
}

export async function loadSettings(force = false) {
  if (!force && cache && Date.now() - loadedAt < TTL_MS) return cache;
  const rows = await db('platform_settings').where({ is_secret: false }).select('key', 'value');
  const merged = {};
  for (const [key, def] of Object.entries(SETTING_DEFAULTS)) merged[key] = def;
  for (const row of rows) merged[row.key] = deepMerge(SETTING_DEFAULTS[row.key], parse(row.value));
  cache = merged;
  loadedAt = Date.now();
  return cache;
}

export function invalidateSettings() {
  cache = null;
}

/** Get one top-level settings group (e.g. "branding"), merged with defaults. */
export async function getSetting(key) {
  const all = await loadSettings();
  return all[key] ?? SETTING_DEFAULTS[key] ?? null;
}

/** Brand name with a neutral fallback (never a hardcoded brand). */
export async function brandName() {
  const b = await getSetting('branding');
  return b?.name || new URL(env.APP_URL).hostname;
}

export async function setSetting(key, value, userId = null) {
  if (SECRET_KEYS.includes(key)) throw new Error(`${key} is a secret; use setSecret()`);
  const current = await getSetting(key);
  const next = isPlainObject(current) && isPlainObject(value) ? deepMerge(current, value) : value;
  await db('platform_settings')
    .insert({ key, value: JSON.stringify(next), is_secret: false, updated_by: userId })
    .onConflict('key')
    .merge(['value', 'updated_by', 'updated_at']);
  invalidateSettings();
  return next;
}

export async function setSecret(key, plaintext, userId = null) {
  if (!SECRET_KEYS.includes(key)) throw new Error(`Unknown secret key ${key}`);
  if (!plaintext) {
    await db('platform_settings').where({ key }).delete();
    return;
  }
  await db('platform_settings')
    .insert({
      key,
      value: null,
      is_secret: true,
      value_enc: encrypt(plaintext),
      updated_by: userId,
    })
    .onConflict('key')
    .merge(['value_enc', 'updated_by', 'updated_at']);
}

/** Decrypted secret value, or '' if unset. Server-side use only. */
export async function getSecret(key) {
  const row = await db('platform_settings').where({ key, is_secret: true }).first('value_enc');
  if (!row?.value_enc) return '';
  try {
    return decrypt(row.value_enc);
  } catch {
    return '';
  }
}

/** { key: { set: bool, masked: 'abc…wxyz' } } for the admin UI. */
export async function secretStatuses(prefix = '') {
  const rows = await db('platform_settings')
    .where({ is_secret: true })
    .select('key', 'value_enc', 'updated_at');
  const out = {};
  for (const key of SECRET_KEYS.filter((k) => k.startsWith(prefix))) {
    const row = rows.find((r) => r.key === key);
    let masked = '';
    if (row?.value_enc) {
      try {
        masked = maskSecret(decrypt(row.value_enc));
      } catch {
        masked = '(unreadable: re-enter)';
      }
    }
    out[key] = { set: Boolean(row), masked, updatedAt: row?.updated_at ?? null };
  }
  return out;
}

/** Feature flags as { key: { enabled, comingSoon, label } } (global scope, plus plan overrides). */
export async function getFeatureFlags(planId = null) {
  const rows = await db('feature_flags').select();
  const out = {};
  for (const r of rows.filter((r) => r.scope === 'global')) {
    out[r.key] = {
      enabled: Boolean(r.enabled),
      comingSoon: Boolean(r.coming_soon),
      label: r.label,
    };
  }
  if (planId) {
    for (const r of rows.filter(
      (r) => r.scope === 'plan' && Number(r.scope_id) === Number(planId),
    )) {
      if (out[r.key]) out[r.key].enabled = out[r.key].enabled && Boolean(r.enabled);
    }
  }
  // Domains & Hosting stops being "coming soon" the moment the admin opens sales (D-116).
  if (out.domains?.comingSoon && (await getSetting('domains'))?.selling)
    out.domains.comingSoon = false;
  return out;
}
