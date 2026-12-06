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
  };
}
