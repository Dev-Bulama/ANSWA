/**
 * Database backups (D-077): a gzipped SQL dump written in JavaScript, so it works on hosts without
 * `mysqldump` (shared hPanel). Files live in storage/backups (outside the web root); the newest N are
 * kept. Restore: `gunzip < file.sql.gz | mysql -u USER -p DB_NAME` (DEPLOY.md).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import mysql from 'mysql2';
import { db } from '../../db/knex.js';
import { logger } from '../../lib/logger.js';
import { registerJob } from '../../jobs/registry.js';

export const BACKUP_DIR = path.resolve(process.env.BACKUP_DIR || 'storage/backups');
export const NAME = /^backup-\d{8}-\d{6}\.sql\.gz$/;
const KEEP = 7;
/** Schema only: transient or regenerable data. */
const SKIP_DATA = new Set([
  'user_sessions',
  'jobs',
  'job_failures',
  'cron_runs',
  'rate_limits',
  'inbound_events',
  'billing_events',
]);

const value = (v) => {
  if (v === null || v === undefined) return 'NULL';
  if (Buffer.isBuffer(v)) return `X'${v.toString('hex')}'`;
  if (v instanceof Date) return mysql.escape(v.toISOString().slice(0, 23).replace('T', ' '));
  if (typeof v === 'object') return mysql.escape(JSON.stringify(v));
  if (typeof v === 'boolean') return v ? '1' : '0';
  return mysql.escape(v);
};

async function* dump() {
  const [tables] = await db.raw(
    "SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE' ORDER BY table_name",
  );
  yield `-- Database backup ${new Date().toISOString()}\nSET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS=0;\nSET time_zone = '+00:00';\n\n`;
  for (const { t } of tables.map((r) => ({ t: r.t ?? r.TABLE_NAME }))) {
    const [[create]] = await db.raw('SHOW CREATE TABLE ??', [t]);
    yield `DROP TABLE IF EXISTS \`${t}\`;\n${create['Create Table']};\n\n`;
    if (SKIP_DATA.has(t)) continue;
    const hasId = await db.schema.hasColumn(t, 'id');
    let offset = 0;
    let lastId = 0;
    for (;;) {
      const rows = hasId
        ? await db(t).where('id', '>', lastId).orderBy('id').limit(500)
        : await db(t).limit(500).offset(offset);
      if (!rows.length) break;
      const cols = Object.keys(rows[0])
        .map((c) => `\`${c}\``)
        .join(',');
      yield `INSERT INTO \`${t}\` (${cols}) VALUES\n${rows.map((r) => `(${Object.values(r).map(value).join(',')})`).join(',\n')};\n`;
      if (hasId) lastId = rows.at(-1).id;
      offset += rows.length;
      if (rows.length < 500) break;
    }
    yield '\n';
  }
  yield 'SET FOREIGN_KEY_CHECKS=1;\n';
}

export async function createBackup() {
  await fsp.mkdir(BACKUP_DIR, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const name = `backup-${stamp}.sql.gz`;
  const file = path.join(BACKUP_DIR, name);
  const tmp = `${file}.part`;
  await pipeline(
    Readable.from(dump()),
    zlib.createGzip({ level: 6 }),
    fs.createWriteStream(tmp, { mode: 0o600 }),
  );
  await fsp.rename(tmp, file);
  await prune();
  const { size } = await fsp.stat(file);
  logger.info({ name, size }, 'database backup written');
  return { name, size };
}

export async function listBackups() {
  const files = await fsp.readdir(BACKUP_DIR).catch(() => []);
  const out = [];
  for (const name of files.filter((f) => NAME.test(f))) {
    const st = await fsp.stat(path.join(BACKUP_DIR, name));
    out.push({ name, size: st.size, createdAt: st.mtime });
  }
  return out.sort((a, b) => b.name.localeCompare(a.name));
}

async function prune() {
  const all = await listBackups();
  for (const b of all.slice(KEEP)) await fsp.unlink(path.join(BACKUP_DIR, b.name)).catch(() => {});
}

export function backupPath(name) {
  if (!NAME.test(String(name))) return null;
  return path.join(BACKUP_DIR, name);
}

registerJob('system.backup', async () => {
  await createBackup();
});
