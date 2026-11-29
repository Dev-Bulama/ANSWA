import request from 'supertest';
import { createApp } from '../../src/app.js';
import { db, probeCapabilities } from '../../src/db/knex.js';
import { createUser } from '../../src/modules/auth/service.js';
import { createWorkspace } from '../../src/modules/workspaces/service.js';
import { encrypt } from '../../src/lib/crypto.js';
import { generateSecret, totp } from '../../src/lib/totp.js';
import { resetRateLimits } from '../../src/middleware/rateLimit.js';
import { invalidateSettings } from '../../src/modules/platform/settings.service.js';

export { db };
export const PASSWORD = 'correct-horse-battery-9';

let app;
export async function getApp() {
  if (!app) {
    await probeCapabilities();
    app = createApp();
  }
  return app;
}

let counter = 0;
export const uniqueEmail = (prefix = 'user') =>
  `${prefix}.${Date.now().toString(36)}${(counter++).toString(36)}@test.example`;

/**
 * A supertest agent that keeps cookies and sends the CSRF header automatically.
 */
export async function agent() {
  const a = request.agent(await getApp());
  const res = await a.get('/api/auth/me');
  const token = res.body.csrfToken;
  const wrap = (method) => (url) => a[method](url).set('X-CSRF-Token', token);
  return {
    raw: a,
    token,
    get: (u) => a.get(u),
    post: wrap('post'),
    patch: wrap('patch'),
    put: wrap('put'),
    delete: wrap('delete'),
  };
}

/** Create a user (+ optional workspace) directly through services. */
export async function makeUser({
  name = 'Test User',
  email = uniqueEmail(),
  password = PASSWORD,
  platformRole = null,
  workspace = true,
  plan = 'growth',
  twoFactor = false,
} = {}) {
  const user = await createUser({ name, email, password, platformRole, verified: true });
  let ws = null;
  if (workspace)
    ws = await createWorkspace({ userId: user.id, name: `${name} Co`, planCode: plan });
  let secret = null;
  if (twoFactor) {
    secret = generateSecret();
    await db('two_factor').insert({
      user_id: user.id,
      secret_enc: encrypt(secret),
      enabled_at: new Date(),
    });
  }
  return { user, ws, email, password, secret };
}

/** Log a user in and return an authenticated agent (handles 2FA when a secret is given). */
export async function loginAs({ email, password = PASSWORD, secret = null }) {
  const a = await agent();
  const res = await a.post('/api/auth/login').send({ email, password });
  if (res.body.twoFactorRequired) {
    const r2 = await a.post('/api/auth/login/2fa').send({ code: totp(secret) });
    if (r2.status !== 200) throw new Error(`2FA login failed: ${JSON.stringify(r2.body)}`);
  } else if (res.status !== 200) {
    throw new Error(`login failed: ${JSON.stringify(res.body)}`);
  }
  return a;
}

export async function resetState() {
  await resetRateLimits();
  invalidateSettings();
}

/** Latest queued email job for an address (tokens are read from the button URL). */
export async function lastEmailTo(to, template) {
  const q = db('jobs').where({ name: 'mail.send' }).orderBy('id', 'desc');
  const rows = await q.limit(50);
  for (const r of rows) {
    const p = typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload;
    if (p.to === to && (!template || p.template === template)) return p;
  }
  return null;
}

export const tokenFrom = (url) => new URL(url).searchParams.get('token');

/** Wait until at least `minSeconds` remain in the current 30 s TOTP step (avoids flaky boundary crossings). */
export async function freshTotpWindow(minSeconds = 8) {
  const remaining = 30 - (Math.floor(Date.now() / 1000) % 30);
  if (remaining < minSeconds) await new Promise((r) => setTimeout(r, (remaining + 0.2) * 1000));
}

/** Run queued jobs until the queue is empty (crawl, embed, email…). */
export async function drainJobs() {
  const { createWorker } = await import('../../src/jobs/worker.js');
  await probeCapabilities();
  await createWorker({
    queues: { default: 2, ai: 2, crawl: 2, email: 2, scan: 1, campaign: 1 },
    minDelay: 1,
  }).drain(200);
}

/** Parse an SSE response body into [{event, data}]. */
export function parseSse(text) {
  return String(text)
    .split('\n\n')
    .filter(Boolean)
    .map((block) => {
      const event = block.match(/^event: (.+)$/m)?.[1];
      const data = block.match(/^data: (.+)$/m)?.[1];
      return { event, data: data ? JSON.parse(data) : null };
    });
}

/** Ask a bot in the playground and return the final `done` payload (plus all events). */
export async function ask(a, wsId, botId, message, history = []) {
  const res = await a.post(`/api/w/${wsId}/bots/${botId}/chat`).send({ message, history });
  const events = parseSse(res.text);
  const done = events.find((e) => e.event === 'done')?.data;
  const error = events.find((e) => e.event === 'error')?.data;
  return {
    status: res.status,
    events,
    done,
    error,
    text: events
      .filter((e) => e.event === 'delta')
      .map((e) => e.data.text)
      .join(''),
  };
}
