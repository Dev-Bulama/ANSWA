import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  localDriver,
  signedUrl,
  verifySignedUrl,
  parseFilesPath,
  assertKey,
} from '../../src/adapters/storage/index.js';

describe('storage adapter', () => {
  it('local driver puts, gets and deletes', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'store-'));
    const s = localDriver(dir);
    await s.put('w1/docs/a.txt', Buffer.from('hello'));
    expect((await s.get('w1/docs/a.txt')).toString()).toBe('hello');
    await s.delete('w1/docs/a.txt');
    expect(await s.get('w1/docs/a.txt')).toBeNull();
  });

  it('rejects path traversal and odd keys', () => {
    for (const k of ['../etc/passwd', 'a/../../b', '/abs', 'a//b', 'a\\b', ''])
      expect(() => assertKey(k), k).toThrow();
  });

  it('signs private URLs with expiry; public keys need no signature', () => {
    const url = signedUrl('w1/x.png', 60);
    // The signature is in the path (CDNs may drop query strings on images, D-119).
    expect(url).toMatch(/^\/files\/s\/\d+-[0-9a-f]{32}\/w1\/x\.png$/);
    const { key, e, s } = parseFilesPath(url.replace('/files/', ''));
    expect(key).toBe('w1/x.png');
    expect(verifySignedUrl(key, e, s)).toBe(true);
    expect(verifySignedUrl(key, e, 'x'.repeat(32))).toBe(false);
    expect(verifySignedUrl(key, String(Math.floor(Date.now() / 1000) - 5), s)).toBe(false);
    // Old query-string links keep working.
    expect(parseFilesPath('w1/x.png', { e, s })).toEqual({ key: 'w1/x.png', e, s });
    expect(signedUrl('public/logo.png')).toBe('/files/public/logo.png');
  });
});
