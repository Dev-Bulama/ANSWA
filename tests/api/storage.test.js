import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { makeUser, loginAs, freshTotpWindow, db } from '../helpers/index.js';
import { setSetting, setSecret } from '../../src/modules/platform/settings.service.js';
import { SETTING_DEFAULTS } from '../../src/config/defaults.js';
import { storeUpload } from '../../src/modules/system/files.service.js';
import { localDriver, readStored } from '../../src/adapters/storage/index.js';
import { moveFilesToCloud } from '../../src/modules/system/storageCheck.js';

const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6300010000000500010d0a2db40000000049454e44ae426082',
  'hex',
);
const ENDPOINT = 'https://acct123.r2.cloudflarestorage.com';

/** A tiny in-memory S3/R2 bucket answering signed path-style requests. */
function fakeBucket() {
  const objects = new Map();
  const realFetch = globalThis.fetch;
  const fake = async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    if (!req.url.startsWith(ENDPOINT)) return realFetch(input, init);
    const key = decodeURIComponent(new URL(req.url).pathname.replace(/^\/media\//, ''));
    if (!req.headers.get('authorization')?.startsWith('AWS4-HMAC-SHA256'))
      return new Response('denied', { status: 403 });
    if (req.method === 'PUT') {
      objects.set(key, Buffer.from(await req.arrayBuffer()));
      return new Response('', { status: 200 });
    }
    if (req.method === 'DELETE') {
      objects.delete(key);
      return new Response(null, { status: 204 });
    }
    const data = objects.get(key);
    return data ? new Response(data) : new Response('NoSuchKey', { status: 404 });
  };
  return { objects, fake };
}

const useCloud = () =>
  setSetting('storage', {
    driver: 's3',
    s3: { endpoint: ENDPOINT, bucket: 'media', accessKeyId: 'AKIDTEST', region: 'auto' },
  });

describe('storage: switching to S3/R2 (D-098)', () => {
  let a;
  let bucket;
  beforeAll(async () => {
    await freshTotpWindow(3);
    a = await loginAs(await makeUser({ platformRole: 'owner', workspace: false, twoFactor: true }));
  });
  afterEach(() => vi.unstubAllGlobals());
  afterAll(async () => {
    await setSetting('storage', SETTING_DEFAULTS.storage);
    await setSecret('storage.s3.secretAccessKey', '');
  });

  it('explains an incomplete S3 setup instead of silently testing local disk', async () => {
    await useCloud();
    await setSecret('storage.s3.secretAccessKey', '');
    const res = await a.post('/api/admin/settings/storage/test');
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toMatch(/secret access key is missing/);

    await setSetting('storage', { s3: { endpoint: `${ENDPOINT}/media` } });
    await setSecret('storage.s3.secretAccessKey', 'secret');
    const bad = await a.post('/api/admin/settings/storage/test');
    expect(bad.body.ok).toBe(false);
    expect(bad.body.hint).toMatch(/Remove "\/media" from the endpoint/);
  });

  it('keeps serving files saved before the switch, then moves them to the bucket', async () => {
    await setSetting('storage', { driver: 'local' });
    const before = await storeUpload({
      buffer: PNG,
      filename: 'logo.png',
      allowed: ['image/png'],
      maxBytes: 1e6,
      visibility: 'public',
    });
    // A file whose disk copy was wiped by a redeploy.
    const gone = await storeUpload({
      buffer: PNG,
      filename: 'old.png',
      allowed: ['image/png'],
      maxBytes: 1e6,
      visibility: 'public',
    });
    await localDriver().delete(gone.key);

    bucket = fakeBucket();
    vi.stubGlobal('fetch', bucket.fake);
    await useCloud();
    await setSetting('storage', { s3: { endpoint: ENDPOINT } });
    await setSecret('storage.s3.secretAccessKey', 'secret');

    const ok = await a.post('/api/admin/settings/storage/test');
    expect(ok.body, JSON.stringify(ok.body)).toMatchObject({ ok: true, driver: 's3' });

    // Recorded as local, read through /files while the active driver is s3.
    const served = await a.get(before.url);
    expect(served.status).toBe(200);
    expect(Buffer.from(served.body).equals(PNG)).toBe(true);

    const check = (await a.get('/api/admin/system')).body.storage.check;
    expect(check.onServer).toBeGreaterThanOrEqual(2);

    let r;
    do r = await moveFilesToCloud({ batch: 500 });
    while (r.remaining > 0 && r.moved + r.missing > 0);
    expect(r.remaining).toBe(0);
    expect(bucket.objects.get(before.key)?.equals(PNG)).toBe(true);
    expect((await db('files').where({ storage_key: before.key }).first()).driver).toBe('s3');
    expect((await db('files').where({ storage_key: gone.key }).first()).driver).toBe('lost');

    // Gone from disk now: still served, from the bucket.
    await localDriver().delete(before.key);
    expect((await readStored(before.key))?.equals(PNG)).toBe(true);
    expect((await a.get(before.url)).status).toBe(200);
    expect((await a.get('/api/admin/system')).body.storage.check).toMatchObject({
      onServer: 0,
      lost: expect.any(Number),
    });

    const route = await a.post('/api/admin/system/storage/move');
    expect(route.body).toMatchObject({ moved: 0, remaining: 0 });
  });

  it('refuses to move files while storage is local', async () => {
    await setSetting('storage', { driver: 'local' });
    const res = await a.post('/api/admin/system/storage/move');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('STORAGE_NOT_CLOUD');
  });
});
