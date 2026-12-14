/** Workspace BYOK keys: encrypted at rest, validated with a test call on save, only ever returned masked. */
import { db } from '../../db/knex.js';
import { encrypt, maskSecret } from '../../lib/crypto.js';
import { newPublicId } from '../../lib/ids.js';
import { AppError, notFound } from '../../lib/errors.js';
import { getSetting } from '../platform/settings.service.js';
import { buildDriver } from './drivers.js';

const LABEL = { openai: 'OpenAI', anthropic: 'Anthropic', voyage: 'Voyage AI' };
const SHAPE = {
  openai: /^sk-[\w-]{20,}$/,
  anthropic: /^sk-ant-[\w-]{20,}$/,
  voyage: /^(pa|al)-[\w-]{20,}$/,
};

export function publicKey(k) {
  return {
    id: k.public_id,
    provider: k.provider,
    label: LABEL[k.provider],
    hint: k.key_hint,
    status: k.status,
    lastError: k.last_error,
    validatedAt: k.validated_at,
    createdAt: k.created_at,
  };
}

export async function listKeys(repo) {
  return (await repo.table('ai_keys').orderBy('provider')).map(publicKey);
}

/** Test a key against the provider. Throws a friendly 422 when it is rejected. */
export async function validateKey(provider, key) {
  const ai = await getSetting('ai');
  try {
    return await buildDriver(provider, key, ai).validateKey();
  } catch (err) {
    const status = err.status ?? err.statusCode;
    const msg =
      status === 401 || status === 403
        ? `${LABEL[provider]} rejected this key. Check you copied all of it.`
        : `Couldn’t reach ${LABEL[provider]} to check the key (${err.message}).`;
    throw new AppError('INVALID_KEY', msg, 422, { details: { fields: { key: msg } } });
  }
}

export async function saveKey(ctx, provider, key) {
  const trimmed = key.trim();
  if (!SHAPE[provider].test(trimmed)) {
    throw new AppError('INVALID_KEY', `That doesn’t look like a ${LABEL[provider]} API key.`, 422, {
      details: { fields: { key: 'Unexpected key format' } },
    });
  }
  const check = await validateKey(provider, trimmed);
  const row = {
    key_enc: encrypt(trimmed),
    key_hint: maskSecret(trimmed, { head: provider === 'anthropic' ? 7 : 3, tail: 4 }),
    status: 'valid',
    last_error: null,
    validated_at: new Date(),
    created_by: ctx.user.id,
  };
  const existing = await ctx.repo.table('ai_keys').where({ provider }).first('id');
  if (existing) await ctx.repo.table('ai_keys').where({ id: existing.id }).update(row);
  else await ctx.repo.insert('ai_keys', { ...row, public_id: newPublicId(), provider });
  return {
    key: publicKey(await ctx.repo.table('ai_keys').where({ provider }).first()),
    detail: check.detail,
  };
}

export async function deleteKey(repo, publicId) {
  const n = await repo.table('ai_keys').where({ public_id: publicId }).delete();
  if (!n) throw notFound('Key');
}

/** Mark a workspace key invalid after the provider rejects it at runtime. */
export async function markKeyInvalid(workspaceId, provider, message) {
  const n = await db('ai_keys')
    .where({ workspace_id: workspaceId, provider })
    .whereNot({ status: 'invalid' })
    .update({ status: 'invalid', last_error: String(message).slice(0, 500) });
  // Tell the owner (text, then a call if it's still broken later, D-131).
  if (n) {
    const { aiKeyRejected } = await import('../billing/owner-alerts.js');
    await aiKeyRejected(workspaceId, provider);
  }
}
