/**
 * Storage adapter: local disk (default) or S3-compatible (AWS S3, Cloudflare R2).
 * Keys under "public/" are served without a signature (logos, avatars); all
 * other keys need an HMAC-signed, expiring URL.
 *
 * @typedef {object} StorageDriver
 * @property {string} name
 * @property {(key: string, data: Buffer, opts?: {contentType?: string}) => Promise<void>} put
 * @property {(key: string) => Promise<Buffer|null>} get
 * @property {(key: string) => Promise<void>} delete
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { AwsClient } from 'aws4fetch';
import { env } from '../../config/env.js';
import { hmac, safeEqual } from '../../lib/crypto.js';
import { getSetting, getSecret } from '../../modules/platform/settings.service.js';

const SAFE_KEY = /^[a-zA-Z0-9][a-zA-Z0-9/_.-]{0,400}$/;

export function assertKey(key) {
  if (!SAFE_KEY.test(key) || key.includes('..') || key.includes('//')) throw new Error('Invalid storage key');
  return key;
}

export function localDriver(root = path.resolve(env.STORAGE_LOCAL_PATH)) {
  const full = (key) => path.join(root, assertKey(key));
  return {
    name: 'local',
    async put(key, data) {
      await fs.mkdir(path.dirname(full(key)), { recursive: true });
      await fs.writeFile(full(key), data);
    },
    async get(key) {
      try {
        return await fs.readFile(full(key));
      } catch (err) {
        if (err.code === 'ENOENT') return null;
        throw err;
      }
    },
    async delete(key) {
      await fs.rm(full(key), { force: true });
    },
  };
}

export function s3Driver({ endpoint, region, bucket, accessKeyId, secretAccessKey, forcePathStyle = true }, fetchImpl = fetch) {
  const aws = new AwsClient({ accessKeyId, secretAccessKey, region: region || 'auto', service: 's3' });
  const base = endpoint.replace(/\/+$/, '');
  const urlFor = (key) => {
    const k = assertKey(key).split('/').map(encodeURIComponent).join('/');
    if (forcePathStyle) return `${base}/${bucket}/${k}`;
    const u = new URL(base);
    return `${u.protocol}//${bucket}.${u.host}/${k}`;
  };
  const call = async (key, init) => fetchImpl(await aws.sign(urlFor(key), init));
  return {
    name: 's3',
    async put(key, data, { contentType = 'application/octet-stream' } = {}) {
      const res = await call(key, { method: 'PUT', body: data, headers: { 'content-type': contentType } });
      if (!res.ok) throw new Error(`S3 put failed: ${res.status} ${await res.text()}`);
    },
    async get(key) {
      const res = await call(key, { method: 'GET' });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`S3 get failed: ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    },
    async delete(key) {
      const res = await call(key, { method: 'DELETE' });
      if (!res.ok && res.status !== 404) throw new Error(`S3 delete failed: ${res.status}`);
    },
  };
}

/** The S3/R2 driver when it's fully configured (whatever the active driver is), else null. */
async function configuredS3() {
  const cfg = await getSetting('storage');
  if (!cfg.s3?.bucket || !cfg.s3?.endpoint) return null;
  const secretAccessKey = await getSecret('storage.s3.secretAccessKey');
  return secretAccessKey ? s3Driver({ ...cfg.s3, secretAccessKey }) : null;
}

/** @returns {Promise<StorageDriver>} The driver new files are written to. */
export async function resolveStorage() {
  const cfg = await getSetting('storage');
  if (cfg.driver === 's3') {
    const s3 = await configuredS3();
    if (s3) return s3;
  }
  return localDriver();
}

/** A specific driver by name ('local' | 's3'), or null when it isn't configured. */
export async function storageDriver(name) {
  if (name === 's3') return configuredS3();
  return name === 'local' ? localDriver() : null; // 'lost': gone before it could be moved
}

/**
 * Read a stored file wherever it is. Each upload records the driver it was written to (`files.driver`);
 * switching drivers in Admin doesn't move existing files, so read from the recorded driver first, then
 * from the other one (files copied over by "Move files to cloud storage", or recorded before the switch).
 * @param {string} key
 * @param {string|null} [recorded] files.driver, when the caller already has it
 */
export async function readStored(key, recorded) {
  let driverName = recorded;
  if (driverName === undefined) {
    const { db } = await import('../../db/knex.js');
    driverName = (await db('files').where({ storage_key: key }).first('driver'))?.driver ?? null;
  }
  const active = await resolveStorage();
  const order = [...new Set([driverName, active.name, 'local', 's3'].filter(Boolean))];
  let lastError = null;
  for (const name of order) {
    const driver = name === active.name ? active : await storageDriver(name);
    if (!driver) continue;
    try {
      const data = await driver.get(key);
      if (data) return data;
    } catch (err) {
      lastError = err;
    }
  }
  if (lastError) throw lastError;
  return null;
}

/** Delete a stored file from every configured driver (it may have been copied between them). */
export async function deleteStored(key) {
  for (const name of ['local', 's3']) {
    const driver = await storageDriver(name);
    if (driver) await driver.delete(key).catch(() => {});
  }
}

const signSecret = () => `files:${env.SESSION_SECRET || 'dev-insecure-session-secret'}`;

/**
 * Signed URL served by GET /files/s/<expiry>-<sig>/<key> (works for every driver). The signature is in
 * the path, not the query string: CDNs in front of the app (Hostinger's among them) may drop or ignore
 * query strings on .png/.jpg requests, which turned every private image into a 403 (D-119).
 */
export function signedUrl(key, ttlSeconds = 900) {
  assertKey(key);
  if (key.startsWith('public/')) return `/files/${key}`;
  const e = Math.floor(Date.now() / 1000) + ttlSeconds;
  const s = hmac(signSecret(), `${key}:${e}`).slice(0, 32);
  return `/files/s/${e}-${s}/${key}`;
}

/**
 * Split the path after /files/ into the storage key and its signature: `s/<e>-<sig>/<key>` (current
 * links) or `<key>` with `?e=&s=` (links handed out before D-119).
 */
export function parseFilesPath(rest, query = {}) {
  const m = /^s\/(\d{1,12})-([0-9a-f]{32})\/(.+)$/.exec(rest);
  if (m) return { key: m[3], e: m[1], s: m[2] };
  return { key: rest, e: query.e, s: query.s };
}

export function verifySignedUrl(key, e, s) {
  if (key.startsWith('public/')) return true;
  if (!e || !s || Number(e) < Date.now() / 1000) return false;
  return safeEqual(s, hmac(signSecret(), `${key}:${e}`).slice(0, 32));
}
