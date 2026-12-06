import { describe, expect, it } from 'vitest';
import { insideApp } from '../../src/modules/system/storageCheck.js';

describe('storage location check (D-086)', () => {
  it('flags folders inside the app folder', () => {
    expect(insideApp('storage/files', '/srv/app')).toBe(true);
    expect(insideApp('/srv/app/storage/backups', '/srv/app')).toBe(true);
    expect(insideApp('/srv/app', '/srv/app')).toBe(true);
    expect(insideApp('/srv/data/files', '/srv/app')).toBe(false);
    expect(insideApp('/srv/app-data/files', '/srv/app')).toBe(false);
  });
});
