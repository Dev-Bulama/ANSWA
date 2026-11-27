import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';

describe('health + baseline middleware', () => {
  const app = createApp();

  it('GET /api/health returns ok', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.demoMode).toBe('auto');
  });

  it('sets a request id and security headers, hides x-powered-by', async () => {
    const res = await request(app).get('/api/health');
    expect(res.headers['x-request-id']).toMatch(/^[A-Za-z0-9._-]{8,64}$/);
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('reuses a valid upstream request id and rejects a malformed one', async () => {
    const ok = await request(app).get('/api/health').set('X-Request-Id', 'abc12345-xyz');
    expect(ok.headers['x-request-id']).toBe('abc12345-xyz');
    const bad = await request(app).get('/api/health').set('X-Request-Id', 'x<script>');
    expect(bad.headers['x-request-id']).not.toBe('x<script>');
  });

  it('unknown /api route returns the standard JSON error shape', async () => {
    const res = await request(app).get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
  });

  it('malformed JSON returns 400 BAD_JSON, not 500', async () => {
    const res = await request(app)
      .post('/api/health')
      .set('Content-Type', 'application/json')
      .send('{bad json');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('BAD_JSON');
  });
});
