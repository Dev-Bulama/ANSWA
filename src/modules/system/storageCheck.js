/**
 * Are uploaded files and backups somewhere a redeploy won't wipe? (D-086)
 *
 * With the local driver, files live in STORAGE_LOCAL_PATH (default `storage/files`, relative to the app
 * folder). Hosts that rebuild the app folder on every deploy (Hostinger's Node.js apps among them) delete
 * it, so logos, product photos and generated images break while their database rows remain.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { getSetting } from '../platform/settings.service.js';
import { BACKUP_DIR } from './backup.js';
import { AppError } from '../../lib/errors.js';

/** True when `p` is the app folder or inside it. */
export function insideApp(p, root = process.cwd()) {
  const rel = path.relative(path.resolve(root), path.resolve(root, p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export async function storageCheck({ sample = 25 } = {}) {
  const driver = (await getSetting('storage'))?.driver ?? 'local';
  const localPath = path.resolve(env.STORAGE_LOCAL_PATH);
  // The newest files on local disk: are they still there?
  const rows = await db('files')
    .where({ driver: 'local' })
    .orderBy('id', 'desc')
    .limit(sample)
    .select('storage_key');
  let missing = 0;
  for (const r of rows)
    await fsp.access(path.join(localPath, r.storage_key)).catch(() => {
      missing++;
    });
  return {
    driver,
    localPath,
    backupDir: BACKUP_DIR,
    filesInsideApp: driver === 'local' && insideApp(localPath),
    backupsInsideApp: insideApp(BACKUP_DIR),
    checked: rows.length,
    missing,
    lost: Number((await db('files').where({ driver: 'lost' }).count({ n: '*' }).first()).n),
    // After switching to S3/R2, files uploaded earlier are still recorded on the server's disk.
    onServer:
      driver === 's3'
        ? Number((await db('files').where({ driver: 'local' }).count({ n: '*' }).first()).n)
        : 0,
  };
}

/**
 * Copy files recorded on local disk to the active S3/R2 bucket, a batch at a time (the admin's
 * "Move files to cloud storage" button calls this until `remaining` is 0). Files that are no longer
 * on disk (wiped by a redeploy) can't be recovered: they're counted as `missing` and marked
 * `driver = 'lost'` so they aren't retried; they need uploading or generating again.
 */
export async function moveFilesToCloud({ batch = 100 } = {}) {
  const { resolveStorage, localDriver } = await import('../../adapters/storage/index.js');
  const target = await resolveStorage();
  if (target.name !== 's3')
    throw new AppError(
      'STORAGE_NOT_CLOUD',
      'Switch storage to S3-compatible (and save working keys) first.',
      409,
    );
  const local = localDriver();
  const rows = await db('files')
    .where({ driver: 'local' })
    .orderBy('id')
    .limit(batch)
    .select('id', 'storage_key', 'mime');
  let moved = 0;
  let missing = 0;
  for (const f of rows) {
    const data = await local.get(f.storage_key).catch(() => null);
    if (!data) {
      missing++;
      await db('files').where({ id: f.id }).update({ driver: 'lost' });
      continue;
    }
    await target.put(f.storage_key, data, { contentType: f.mime || 'application/octet-stream' });
    await db('files').where({ id: f.id }).update({ driver: 's3' });
    moved++;
  }
  const remaining = Number(
    (await db('files').where({ driver: 'local' }).count({ n: '*' }).first()).n,
  );
  const lost = Number((await db('files').where({ driver: 'lost' }).count({ n: '*' }).first()).n);
  return { moved, missing, remaining, lost };
}
