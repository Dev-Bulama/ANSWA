/** D-125: HubSpot two-way contact sync over OAuth. */
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db, drainJobs, getApp } from '../helpers/index.js';
import { setProviderFetch } from '../../src/adapters/http.js';
import { setSecret, setSetting } from '../../src/modules/platform/settings.service.js';
import { decrypt, encrypt } from '../../src/lib/crypto.js';
import { signState, syncIntegration, tick } from '../../src/modules/integrations/hubspot.js';

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

/** Fake HubSpot: records calls; `contacts` is what search returns (one page). */
function fakeHubspot(state) {
  const calls = [];
  setProviderFetch(async (url, init = {}) => {
    const u = String(url);
    const raw = init.body ? String(init.body) : '';
    calls.push({ url: u, body: raw, headers: init.headers ?? {} });
    if (u.endsWith('/oauth/v3/token')) {
      const form = new URLSearchParams(raw);
      if (state.rejectRefresh && form.get('grant_type') === 'refresh_token')
        return json(400, { status: 'BAD_REFRESH_TOKEN', message: 'invalid_grant' });
      return json(200, {
        access_token: `at-${form.get('grant_type')}`,
        refresh_token: 'rt-1',
        expires_in: 1800,
        hub_id: 4242,
      });
    }
    if (u.includes('/contacts/search')) {
      const b = JSON.parse(raw);
      const since = Number(b.filterGroups[0].filters[0].value);
      return json(200, {
        results: (state.contacts ?? [])
          .filter((c) => new Date(c.lastmodifieddate).getTime() > since)
          .map((c, i) => ({ id: String(i + 1), properties: c })),
      });
    }
    if (u.includes('/contacts/batch/upsert')) {
      const b = JSON.parse(raw);
      return json(200, { results: b.inputs.map((x, i) => ({ id: String(i) })) });
    }
    return json(404, { message: `unexpected ${u}` });
  });
  return calls;
}

describe('hubspot', () => {
  let owner;
  let a;
  let pub;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
  const row = () =>
    db('integrations').where({ workspace_id: owner.ws.id, provider: 'hubspot' }).first();

  beforeAll(async () => {
    owner = await makeUser({ name: 'Hub Shop', plan: 'pro' });
    a = await loginAs(owner);
    pub = request(await getApp());
  });
  afterEach(() => setProviderFetch(null));
  afterAll(async () => {
    await setSetting('integrations', {});
    await setSecret('integrations.hubspot.clientSecret', '');
  });

  it('offers only the demo until the admin sets up the app; the demo pulls and pushes', async () => {
    let r = await a.get(W('/integrations/hubspot'));
    expect(r.body).toMatchObject({ available: false, demo: true, integration: null });
    r = await a.post(W('/integrations/hubspot/connect')).send({});
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('HUBSPOT_NOT_SET_UP');

    r = await a.post(W('/integrations/hubspot/connect')).send({ demo: true });
    expect(r.status).toBe(200);
    expect(r.body.integration).toMatchObject({ status: 'connected', demo: true });
    await drainJobs();
    const contacts = await db('contacts').where({ workspace_id: owner.ws.id, source: 'hubspot' });
    expect(contacts.map((c) => c.email).sort()).toEqual([
      'amina.bello@example.com',
      'chidi.okafor@example.com',
    ]);
    r = await a.get(W('/integrations'));
    expect(r.body.integrations.find((i) => i.key === 'hubspot').status).toBe('connected');
    expect(r.body.hubspot.integration.lastRun).toMatchObject({ created: 2 });

    r = await a.patch(W('/integrations/hubspot')).send({ direction: 'pull' });
    expect(r.body.integration.direction).toBe('pull');
    r = await a.delete(W('/integrations/hubspot'));
    expect(r.body.ok).toBe(true);
    expect(await row()).toBeUndefined();
  });

  it('connects over OAuth, refreshes tokens, pulls (fills blanks) and pushes by email', async () => {
    await setSetting('integrations', { hubspot: { clientId: 'cid-1' } });
    await setSecret('integrations.hubspot.clientSecret', 'csecret');
    let r = await a.post(W('/integrations/hubspot/connect')).send({});
    const url = new URL(r.body.url);
    expect(url.origin + url.pathname).toBe('https://app.hubspot.com/oauth/authorize');
    expect(url.searchParams.get('client_id')).toBe('cid-1');
    expect(url.searchParams.get('scope')).toBe(
      'oauth crm.objects.contacts.read crm.objects.contacts.write',
    );
    expect(url.searchParams.get('redirect_uri')).toMatch(/\/oauth\/hubspot$/);

    // A tampered state is refused; a cancelled consent goes back to the page.
    r = await pub.get('/oauth/hubspot?code=x&state=bogus');
    expect(r.status).toBe(400);
    const state = url.searchParams.get('state');
    r = await pub.get(`/oauth/hubspot?error=access_denied&state=${state}`);
    expect(r.headers.location).toBe(`/app/w/${owner.ws.public_id}/integrations?hubspot=cancelled`);

    // An existing contact with no name gets it filled from HubSpot; nothing is overwritten.
    await a.post(W('/contacts')).send({ email: 'tobi@example.com', phone: '+2348031110000' });
    await a.post(W('/contacts')).send({ name: 'Kemi Here', email: 'kemi@example.com' });
    const hs = {
      contacts: [
        {
          email: 'tobi@example.com',
          firstname: 'Tobi',
          lastname: 'Ade',
          lastmodifieddate: '2026-12-01T10:00:00.000Z',
        },
        {
          email: 'kemi@example.com',
          firstname: 'Other',
          lastname: 'Name',
          lastmodifieddate: '2026-12-01T11:00:00.000Z',
        },
        {
          email: 'NEW.Lead@Example.com',
          firstname: 'New',
          lastname: 'Lead',
          company: 'Lead Co',
          lastmodifieddate: '2026-12-01T12:00:00.000Z',
        },
      ],
    };
    const calls = fakeHubspot(hs);
    r = await pub.get(`/oauth/hubspot?code=the-code&state=${state}`);
    expect(r.headers.location).toBe(`/app/w/${owner.ws.public_id}/integrations?hubspot=connected`);
    const tokenCall = new URLSearchParams(calls[0].body);
    expect(tokenCall.get('grant_type')).toBe('authorization_code');
    expect(tokenCall.get('code')).toBe('the-code');
    expect(tokenCall.get('client_secret')).toBe('csecret');

    await drainJobs();
    let i = await row();
    expect(i.status).toBe('connected');
    expect(JSON.parse(decrypt(i.credentials_enc)).accessToken).toBe('at-authorization_code');
    const byEmail = async (email) =>
      db('contacts').where({ workspace_id: owner.ws.id, email }).first();
    expect((await byEmail('tobi@example.com')).name).toBe('Tobi Ade');
    expect((await byEmail('kemi@example.com')).name).toBe('Kemi Here');
    expect(await byEmail('new.lead@example.com')).toMatchObject({
      name: 'New Lead',
      company: 'Lead Co',
      source: 'hubspot',
    });
    const search = calls.find((c) => c.url.includes('/crm/objects/2026-09/contacts/search'));
    expect(search.headers.authorization).toBe('Bearer at-authorization_code');
    const push = calls.find((c) => c.url.endsWith('/crm/objects/2026-09/contacts/batch/upsert'));
    const inputs = JSON.parse(push.body).inputs;
    expect(inputs.find((x) => x.id === 'kemi@example.com')).toEqual({
      id: 'kemi@example.com',
      idProperty: 'email',
      properties: { firstname: 'Kemi', lastname: 'Here' },
    });
    const cfg = typeof i.config === 'string' ? JSON.parse(i.config) : i.config;
    expect(cfg).toMatchObject({
      hubId: 4242,
      lastPullAt: '2026-12-01T12:00:00.000Z',
    });

    // Next run: the token has expired → refreshed; only newer HubSpot changes are asked for.
    await db('integrations')
      .where({ id: i.id })
      .update({
        credentials_enc: encrypt(
          JSON.stringify({ accessToken: 'old', refreshToken: 'rt-1', expiresAt: Date.now() - 1 }),
        ),
      });
    calls.length = 0;
    const run = await syncIntegration(i.id);
    expect(run).toMatchObject({ created: 0, updated: 0 });
    expect(new URLSearchParams(calls[0].body).get('grant_type')).toBe('refresh_token');
    const since = JSON.parse(calls.find((c) => c.url.includes('/search')).body).filterGroups[0]
      .filters[0].value;
    expect(since).toBe(String(Date.parse('2026-12-01T12:00:00.000Z')));

    // A revoked refresh token marks the connection for reconnecting.
    hs.rejectRefresh = true;
    await db('integrations')
      .where({ id: i.id })
      .update({
        credentials_enc: encrypt(
          JSON.stringify({ accessToken: 'old', refreshToken: 'rt-1', expiresAt: Date.now() - 1 }),
        ),
      });
    expect(await syncIntegration(i.id)).toBeNull();
    i = await row();
    expect(i.status).toBe('error');
    expect(i.last_error).toMatch(/Connect it again/);

    // The scheduler retries errored connections when due.
    await db('integrations')
      .where({ id: i.id })
      .update({ last_synced_at: new Date(0) });
    expect(await tick()).toBeGreaterThanOrEqual(1);
  });

  it('only owners and admins of the workspace can finish a connection', async () => {
    const other = await makeUser({ name: 'Other Biz' });
    const state = signState({ ws: owner.ws.public_id, user: other.user.public_id });
    const r = await pub.get(`/oauth/hubspot?code=x&state=${state}`);
    expect(r.headers.location).toMatch(/hubspot=error/);
  });
});
