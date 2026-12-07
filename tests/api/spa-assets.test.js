import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { getApp } from '../helpers/index.js';

describe('dashboard files', () => {
  it('answers a missing script with 404, never the HTML page (blank dashboard after deploys)', async () => {
    const app = request(await getApp());
    const js = await app.get('/app/assets/index-OLDHASH.js');
    expect(js.status).toBe(404);
    expect(js.headers['content-type']).toMatch(/text\/plain/);
    expect((await app.get('/app/assets/Page-OLD.css')).status).toBe(404);
    const page = await app.get('/app/admin/users');
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toMatch(/text\/html/);
  });
});
