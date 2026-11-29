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

/** @returns {Promise<StorageDriver>} */
export async function resolveStorage() {
  const cfg = await getSetting('storage');
  if (cfg.driver === 's3' && cfg.s3.bucket && cfg.s3.endpoint) {
    const secretAccessKey = await getSecret('storage.s3.secretAccessKey');
    if (secretAccessKey) return s3Driver({ ...cfg.s3, secretAccessKey });
  }
  return localDriver();
}

const signSecret = () => `files:${env.SESSION_SECRET || 'dev-insecure-session-secret'}`;

/** Signed URL served by GET /files/<key>?e=<expiry>&s=<sig> (works for every driver). */
export function signedUrl(key, ttlSeconds = 900) {
  assertKey(key);
  if (key.startsWith('public/')) return `/files/${key}`;
  const e = Math.floor(Date.now() / 1000) + ttlSeconds;
  const s = hmac(signSecret(), `${key}:${e}`).slice(0, 32);
  return `/files/${key}?e=${e}&s=${s}`;
}

export function verifySignedUrl(key, e, s) {
  if (key.startsWith('public/')) return true;
  if (!e || !s || Number(e) < Date.now() / 1000) return false;
  return safeEqual(s, hmac(signSecret(), `${key}:${e}`).slice(0, 32));
}
