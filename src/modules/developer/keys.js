/**
 * Developer API keys (Phase 11). A key is shown once at creation; we store its SHA-256 only.
 * Keys are scoped (contacts:read, orders:read…) and belong to one workspace.
 */
import crypto from 'node:crypto';
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';

export const SCOPES = {
  'contacts:read': 'Read contacts',
  'contacts:write': 'Create and update contacts / send leads',
  'conversations:read': 'Read conversations and messages',
  'orders:read': 'Read orders',
  'products:read': 'Read products',
  'bookings:read': 'Read bookings',
  'analytics:read': 'Read analytics',
};

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

export function serializeKey(k) {
  return {
    id: k.public_id,
    name: k.name,
    prefix: k.prefix,
    scopes: json(k.scopes) ?? [],
    lastUsedAt: k.last_used_at,
    requests: Number(k.requests ?? 0),
    revokedAt: k.revoked_at,
    createdAt: k.created_at,
  };
}

export async function listKeys(repo) {
  const rows = await repo.table('api_keys').whereNull('revoked_at').orderBy('id', 'desc');
  return rows.map(serializeKey);
}

export async function createKey(repo, { name, scopes }, userId) {
  const active = await repo.table('api_keys').whereNull('revoked_at').count({ n: '*' }).first();
  if (Number(active.n) >= 20)
    throw new AppError(
      'TOO_MANY_KEYS',
      'You can have up to 20 active keys. Revoke one first.',
      409,
    );
  const secret = `sk_live_${crypto.randomBytes(24).toString('base64url')}`;
  const publicId = newPublicId();
  await repo.insert('api_keys', {
    public_id: publicId,
    name,
    prefix: secret.slice(0, 12),
    key_hash: sha(secret),
    scopes: JSON.stringify([...new Set(scopes)]),
    created_by: userId ?? null,
  });
  const row = await repo.table('api_keys').where({ public_id: publicId }).first();
  return { key: serializeKey(row), secret };
}

export async function revokeKey(repo, publicId) {
  const n = await repo
    .table('api_keys')
    .where({ public_id: publicId })
    .whereNull('revoked_at')
    .update({ revoked_at: new Date() });
  if (!n) throw new AppError('NOT_FOUND', 'Key not found', 404);
}

/** The active key row for a presented secret, or null. Counts the request. */
export async function authenticate(secret) {
  if (!secret || !/^sk_live_[A-Za-z0-9_-]{20,}$/.test(secret)) return null;
  const row = await db('api_keys')
    .where({ key_hash: sha(secret) })
    .whereNull('revoked_at')
    .first();
  if (!row) return null;
  await db('api_keys')
    .where({ id: row.id })
    .update({ last_used_at: new Date(), requests: db.raw('requests + 1') });
  return { ...row, scopes: json(row.scopes) ?? [] };
}
