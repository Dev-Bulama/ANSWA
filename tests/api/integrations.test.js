import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import { makeUser, loginAs, resetState, drainJobs, db } from '../helpers/index.js';
import {
  setWebhookFetcher,
  signature,
  DISABLE_AFTER,
} from '../../src/modules/integrations/webhooks.js';
import { hmac } from '../../src/lib/crypto.js';
import { mockRows } from '../../src/adapters/sheets/index.js';
import { googleSheetsDriver } from '../../src/adapters/sheets/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { setPushSender } from '../../src/adapters/push/index.js';

/** Run queued jobs now, including ones scheduled for a retry. */
async function runAll() {
  for (let i = 0; i < 8; i++) {
    await db('jobs')
      .where('status', 'pending')
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  }
}

describe('outgoing webhooks', () => {
  let owner;
  let a;
  let ws;
  const calls = [];
  beforeAll(async () => {
    owner = await makeUser({ name: 'Hook Owner', plan: 'growth' });
    a = await loginAs(owner);
    ws = owner.ws.public_id;
  });
  beforeEach(async () => {
    await resetState();
    calls.length = 0;
  });
  afterEach(() => setWebhookFetcher(null));

  it('signs deliveries for subscribed events and logs them', async () => {
    setWebhookFetcher(async (url, opts) => {
      calls.push({ url, ...opts });
      return { status: 200, text: () => 'ok' };
    });
    const bad = await a
      .post(`/api/w/${ws}/webhooks`)
      .send({ url: 'http://127.0.0.1:9/hook', events: ['lead.captured'] });
    expect(bad.status).toBe(422);
    const r = await a.post(`/api/w/${ws}/webhooks`).send({
      url: 'https://hooks.example.com/abc',
      events: ['lead.captured', 'deal.won'],
      description: 'Zapier',
    });
    expect(r.status).toBe(201);
    expect(r.body.secret).toMatch(/^whsec_/);
    await a
      .post(`/api/w/${ws}/contacts`)
      .send({ name: 'Hooked Lead', email: 'hooked@mail.example' });
    await runAll();
    const lead = calls.find((c) => c.headers['x-webhook-event'] === 'lead.captured');
    expect(lead).toBeTruthy();
    const body = JSON.parse(lead.body);
    expect(body).toMatchObject({
      event: 'lead.captured',
      workspace: { id: ws },
      data: { contact: { name: 'Hooked Lead', email: 'hooked@mail.example' } },
    });
    const ts = lead.headers['x-webhook-timestamp'];
    expect(lead.headers['x-webhook-signature']).toBe(
      `t=${ts},v1=${hmac(r.body.secret, `${ts}.${lead.body}`)}`,
    );
    expect(signature('s', 1, 'b')).toBe(
      `t=1,v1=${crypto.createHmac('sha256', 's').update('1.b').digest('hex')}`,
    );
    // Not subscribed → not sent.
    expect(calls.some((c) => c.headers['x-webhook-event'] === 'contact.created')).toBe(false);
    const log = await a.get(`/api/w/${ws}/webhooks/${r.body.webhook.id}/deliveries`);
    expect(log.body.deliveries[0]).toMatchObject({
      event: 'lead.captured',
      status: 'succeeded',
      responseStatus: 200,
    });
    const test = await a.post(`/api/w/${ws}/webhooks/${r.body.webhook.id}/test`).send({});
    expect(test.status).toBe(202);
    await runAll();
    expect(calls.some((c) => c.headers['x-webhook-event'] === 'test')).toBe(true);
    const rot = await a.post(`/api/w/${ws}/webhooks/${r.body.webhook.id}/rotate-secret`).send({});
    expect(rot.body.secret).not.toBe(r.body.secret);
    await a.delete(`/api/w/${ws}/webhooks/${r.body.webhook.id}`);
  });

  it('retries failures, then disables a webhook that keeps failing', async () => {
    let n = 0;
    setWebhookFetcher(async () => {
      n += 1;
      return { status: 500, text: () => 'boom' };
    });
    const r = await a
      .post(`/api/w/${ws}/webhooks`)
      .send({ url: 'https://broken.example.com/hook', events: ['contact.created'] });
    await db('webhooks')
      .where({ public_id: r.body.webhook.id })
      .update({ failure_count: DISABLE_AFTER - 1 });
    await a.post(`/api/w/${ws}/contacts`).send({ name: 'Fails' });
    await runAll();
    expect(n).toBe(6);
    const w = await db('webhooks').where({ public_id: r.body.webhook.id }).first();
    expect(w.enabled).toBe(0);
    const d = await db('webhook_deliveries').where({ webhook_id: w.id }).first();
    expect(d).toMatchObject({ status: 'failed', attempts: 6, response_status: 500 });
    expect(
      await db('notifications').where({ user_id: owner.user.id, type: 'webhook_disabled' }).first(),
    ).toBeTruthy();
    const re = await a.patch(`/api/w/${ws}/webhooks/${r.body.webhook.id}`).send({ enabled: true });
    expect(re.body.webhook).toMatchObject({ enabled: true, failureCount: 0 });
  });
});

describe('Google Sheets', () => {
  let owner;
  let a;
  let ws;
  beforeAll(async () => {
    owner = await makeUser({ name: 'Sheet Owner', plan: 'growth' });
    a = await loginAs(owner);
    ws = owner.ws.public_id;
  });
  afterEach(() => setProviderFetch(null));

  it('demo sheet receives a row for new leads', async () => {
    const r = await a.put(`/api/w/${ws}/integrations/google-sheets`).send({
      demo: true,
      spreadsheetId: 'demoSheet123456',
      sheetName: 'Leads',
      events: ['lead.captured'],
    });
    expect(r.status).toBe(200);
    expect(r.body.integration).toMatchObject({
      status: 'connected',
      demo: true,
      spreadsheetTitle: 'Demo spreadsheet',
    });
    expect(mockRows.at(-1).row[0]).toBe('Time (UTC)');
    await a.post(`/api/w/${ws}/contacts`).send({ name: 'Sheet Lead', phone: '08035550222' });
    await runAll();
    expect(mockRows.at(-1)).toMatchObject({ spreadsheetId: 'demoSheet123456', sheetName: 'Leads' });
    expect(mockRows.at(-1).row.slice(1, 5)).toEqual([
      'New lead',
      'Sheet Lead',
      '',
      '+2348035550222',
    ]);
    const list = await a.get(`/api/w/${ws}/integrations`);
    expect(list.body.integrations.find((i) => i.key === 'google_sheets').status).toBe('connected');
    // Built modules aren't "coming soon": they link to their setup page.
    const byKey = Object.fromEntries(list.body.integrations.map((i) => [i.key, i]));
    for (const k of ['whatsapp', 'paystack', 'flutterwave', 'stripe', 'google_calendar']) {
      expect(byKey[k].status).not.toBe('coming_soon');
      expect(byKey[k].to).toBeTruthy();
    }
    expect(list.body.upcomingEvents).toEqual([]);
    expect(list.body.webhookEvents.map((e) => e.key)).toEqual(
      expect.arrayContaining(['booking.created', 'order.paid', 'call.completed']),
    );
    expect(
      (
        await a.put(`/api/w/${ws}/integrations/google-sheets`).send({
          serviceAccount: '{"nope":1}',
          spreadsheetId: 'demoSheet123456',
          events: ['lead.captured'],
        })
      ).status,
    ).toBe(422);
  });

  it('the Google driver signs a JWT, exchanges it and appends with RAW input', async () => {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const seen = [];
    setProviderFetch(async (url, init) => {
      seen.push({ url, init });
      if (url.includes('/token'))
        return new Response(JSON.stringify({ access_token: 'ya29.test', expires_in: 3600 }), {
          status: 200,
        });
      return new Response('{}', { status: 200 });
    });
    const d = googleSheetsDriver(
      { client_email: 'bot@proj.iam.example', private_key: pem },
      {
        tokenUrl: 'https://oauth2.example/token',
        baseUrl: 'https://sheets.example/v4',
        scope: 'https://www.googleapis.com/auth/spreadsheets',
      },
    );
    await d.append('SHEET_ID_12345', 'Leads', [['=1+1', 'x']]);
    const tok = new URLSearchParams(seen[0].init.body);
    expect(tok.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const [h, claims] = tok
      .get('assertion')
      .split('.')
      .slice(0, 2)
      .map((p) => JSON.parse(Buffer.from(p, 'base64url').toString()));
    expect(h).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(claims).toMatchObject({
      iss: 'bot@proj.iam.example',
      aud: 'https://oauth2.example/token',
      scope: 'https://www.googleapis.com/auth/spreadsheets',
    });
    expect(claims.exp - claims.iat).toBe(3600);
    expect(seen[1].url).toBe(
      'https://sheets.example/v4/spreadsheets/SHEET_ID_12345/values/Leads!A1:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS'.replace(
        'Leads!A1',
        encodeURIComponent('Leads!A1'),
      ),
    );
    expect(seen[1].init.headers.authorization).toBe('Bearer ya29.test');
  });
});

describe('notification preferences and push', () => {
  let owner;
  let a;
  let ws;
  beforeAll(async () => {
    owner = await makeUser({ name: 'Pref Owner', plan: 'growth' });
    a = await loginAs(owner);
    ws = owner.ws.public_id;
  });
  afterEach(() => setPushSender(null));

  it('routes notifications by per-user preferences to email and push', async () => {
    const p = await a.get(`/api/w/${ws}/notification-prefs`);
    expect(p.body.prefs.handoff).toEqual({ in_app: true, email: true, push: true });
    expect(p.body.prefs.new_lead).toEqual({ in_app: true, email: false, push: false });
    const key = await a.get('/api/auth/push/public-key');
    expect(key.status, JSON.stringify(key.body)).toBe(200);
    expect(key.body.publicKey.length).toBeGreaterThan(40);
    const sub = {
      endpoint: 'https://push.example.com/send/abc123',
      keys: {
        p256dh:
          'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
        auth: 'tBHItJI5svbpez7KI4CCXg',
      },
    };
    expect((await a.post('/api/auth/push/subscriptions').send(sub)).status).toBe(201);
    const pushed = [];
    setPushSender(async (s, payload) => {
      pushed.push(payload);
      return { ok: true };
    });
    await a
      .put(`/api/w/${ws}/notification-prefs`)
      .send({ prefs: { new_lead: { push: true }, handoff: { email: false } } });
    await a.post(`/api/w/${ws}/contacts`).send({ name: 'Pushy Lead', email: 'pushy@mail.example' });
    await runAll();
    expect(pushed.some((x) => /Pushy Lead/.test(x.title))).toBe(true);
    const prefs = (await a.get(`/api/w/${ws}/notification-prefs`)).body.prefs;
    expect(prefs.handoff.email).toBe(false);
    // A gone subscription is cleaned up.
    setPushSender(async () => ({ ok: false, gone: true }));
    await a
      .post(`/api/w/${ws}/contacts`)
      .send({ name: 'Second Lead', email: 'second@mail.example' });
    await runAll();
    expect(
      await db('push_subscriptions').where({ user_id: owner.user.id }).first(),
    ).toBeUndefined();
  });

  it('serves a branded PWA manifest', async () => {
    const r = await a.raw.get('/app/manifest.webmanifest');
    expect(r.headers['content-type']).toContain('application/manifest+json');
    expect(r.body).toMatchObject({ start_url: '/app', display: 'standalone' });
    expect(r.body.icons.map((i) => i.sizes)).toEqual(['192x192', '512x512', '512x512']);
  });
});
