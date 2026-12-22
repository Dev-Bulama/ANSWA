// Admin → Review leads (D-187): low-rated Google listings, contacts, and an email from the house agent.
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db, drainJobs } from '../helpers/index.js';
import { newPublicId } from '../../src/lib/ids.js';
import { setSetting } from '../../src/modules/platform/settings.service.js';
import { SETTING_DEFAULTS } from '../../src/config/defaults.js';
import { setMailDriverFactory } from '../../src/adapters/mail/index.js';
import { mockMailDriver } from '../../src/adapters/mail/providers.js';
import { getAgent } from '../../src/modules/growth/service.js';
import { complaintThemes } from '../../src/modules/growth/review-leads.js';

const sent = [];

describe('review leads', () => {
  let staff;
  let house;
  const runJobs = async () => {
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
  };

  beforeAll(async () => {
    setMailDriverFactory(() => ({
      ...mockMailDriver(),
      async send(msg) {
        sent.push(msg);
        return mockMailDriver().send(msg);
      },
    }));
    staff = await loginAs(
      await makeUser({ platformRole: 'owner', workspace: false, twoFactor: true }),
    );
    house = await makeUser({ name: 'House Co', plan: 'growth' });
  });

  afterAll(async () => {
    setMailDriverFactory();
    await setSetting('growth', SETTING_DEFAULTS.growth);
  });

  it('finds low-rated businesses with their contacts and emails one from the house agent', async () => {
    const L = '/api/admin/growth/review-leads';
    let r = await staff.post(`${L}/search`).send({ query: 'restaurants in Ikeja' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.demo).toBe(true);
    // 5 demo listings: 4.7★ is too good, "City" has only 3 reviews.
    expect(r.body.leads.map((l) => l.rating)).toEqual([2.8, 3.4, 3.6]);
    const prime = r.body.leads[0];
    expect(prime.phone).toMatch(/^\+234/);
    expect(prime.website).toMatch(/prime-demo/);
    expect(prime.badReviews[0]).toMatchObject({ rating: 1 });
    expect(prime.emailStatus).toBe('checking');
    await runJobs();
    r = await staff.get(L);
    expect(r.body.leads.find((l) => l.id === prime.id).email).toBe('hello@prime-demo.example');
    // No house workspace yet: the page says why emails can't go out.
    expect(r.body.sender.ready).toBe(false);

    // Searching again refreshes, never duplicates.
    await staff.post(`${L}/search`).send({ query: 'restaurants in Ikeja' }).expect(200);
    expect(await db('review_leads').count({ n: '*' }).first()).toMatchObject({ n: 3 });

    const draft = await staff.get(`${L}/${prime.id}/draft`);
    expect(draft.body.subject).toContain(prime.name);
    expect(draft.body.body).toContain('{{link}}');
    expect(draft.body.body).toContain('slow or missing replies');

    const noHouse = await staff
      .post(`${L}/${prime.id}/send`)
      .send({ subject: draft.body.subject, body: draft.body.body });
    expect(noHouse.status).toBe(409);

    // House workspace with a sending address.
    await setSetting('growth', { houseWorkspaceId: house.ws.public_id });
    const [domainId] = await db('email_domains').insert({
      public_id: newPublicId(),
      workspace_id: house.ws.id,
      domain: 'house-leads.example.org',
      status: 'active',
      setup_step: 5,
      sending_provider: 'mock',
      inbound_provider: 'mock',
      inbound_secret: crypto.randomBytes(24).toString('hex'),
      sending_verified_at: new Date(Date.now() - 60 * 86_400_000),
      warmup_started_at: new Date(Date.now() - 60 * 86_400_000),
    });
    const [addressId] = await db('email_addresses').insert({
      public_id: newPublicId(),
      workspace_id: house.ws.id,
      domain_id: domainId,
      local_part: 'hello',
      display_name: 'House Co',
      kind: 'shared',
    });
    const agent = await getAgent(house.ws);
    await db('growth_agents').where({ id: agent.id }).update({ address_id: addressId });
    expect((await staff.get(L)).body.sender.ready).toBe(true);

    r = await staff
      .post(`${L}/${prime.id}/send`)
      .send({ subject: draft.body.subject, body: draft.body.body });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.lead.status).toBe('emailed');
    await runJobs();
    const mail = sent.find((m) => JSON.stringify(m.to).includes('hello@prime-demo.example'));
    expect(mail).toBeTruthy();
    expect(mail.text).toMatch(/\/g\/[\w-]+\/1/);
    expect(mail.text).toMatch(/Unsubscribe/);
    const p = await db('growth_prospects')
      .where({ workspace_id: house.ws.id, email: 'hello@prime-demo.example' })
      .first();
    expect(p.status).toBe('contacting');
    // Can't be emailed twice.
    await staff
      .post(`${L}/${prime.id}/send`)
      .send({ subject: draft.body.subject, body: draft.body.body })
      .expect(409);

    // Skip / restore, and the Emailed filter.
    const royal =
      r.body.lead.id === prime.id ? (await staff.get(`${L}?status=new`)).body.leads[0] : null;
    await staff.post(`${L}/${royal.id}/skip`).expect(200);
    expect((await staff.get(`${L}?status=skipped`)).body.leads.map((l) => l.id)).toEqual([
      royal.id,
    ]);
    await staff.post(`${L}/${royal.id}/restore`).expect(200);
    expect((await staff.get(`${L}?status=emailed`)).body.leads.map((l) => l.id)).toEqual([
      prime.id,
    ]);
  });

  it('is staff-only', async () => {
    const u = await loginAs(await makeUser({ name: 'Not staff' }));
    expect((await u.get('/api/admin/growth/review-leads')).status).toBe(403);
  });

  it('names what unhappy reviewers complain about', () => {
    expect(complaintThemes([{ body: 'Rude staff and nobody answered my calls' }])).toBe(
      'slow or missing replies and how customers were spoken to',
    );
    expect(complaintThemes([{ body: 'Lovely' }])).toBe('');
  });
});
