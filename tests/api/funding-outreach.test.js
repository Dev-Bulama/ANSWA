/** Funding outreach (D-212): off by default, published addresses only, approval, follow-ups, stop on reply. */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db, drainJobs } from '../helpers/index.js';
import { newPublicId } from '../../src/lib/ids.js';
import { setMailDriverFactory } from '../../src/adapters/mail/index.js';
import {
  bestFunderEmail,
  parseLetter,
  runOutreach,
  setContactFinder,
} from '../../src/modules/growth/funding-outreach.js';

const runJobs = async () => {
  await db('jobs')
    .where({ status: 'pending' })
    .update({ run_at: new Date(Date.now() - 1000) });
  await drainJobs();
};
const DAY = 86_400_000;

afterAll(() => {
  setContactFinder(null);
  setMailDriverFactory();
});

describe('choosing the funder address', () => {
  it('uses only the funder’s own published address, grants first', () => {
    expect(
      bestFunderEmail(
        ['careers@fund.org', 'info@fund.org', 'grants@fund.org', 'someone@gmail.com'],
        'fund.org',
      ),
    ).toBe('grants@fund.org');
    expect(bestFunderEmail(['press@fund.org', 'x@other.org'], 'fund.org')).toBeNull();
    expect(bestFunderEmail([], 'fund.org')).toBeNull();
  });

  it('reads SUBJECT lines from the AI answer', () => {
    expect(parseLetter('SUBJECT: Girls in Kano\n\nDear team,\nHello')).toEqual({
      subject: 'Girls in Kano',
      body: 'Dear team,\nHello',
    });
  });
});

describe('Funding outreach API', () => {
  let ngo;
  let a;
  let base;
  let addressId;
  let oppId;
  let funderId;
  beforeAll(async () => {
    ngo = await makeUser({ name: 'Bright Girls Initiative' });
    await db('workspaces').where({ id: ngo.ws.id }).update({ industry: 'ngo', country: 'NG' });
    a = await loginAs(ngo);
    base = `/api/w/${ngo.ws.public_id}/growth/funding`;
    const [domainId] = await db('email_domains').insert({
      public_id: newPublicId(),
      workspace_id: ngo.ws.id,
      domain: 'brightgirls.example.org',
      status: 'active',
      setup_step: 5,
      sending_provider: 'mock',
      inbound_provider: 'mock',
      inbound_secret: crypto.randomBytes(24).toString('hex'),
      sending_verified_at: new Date(Date.now() - 60 * DAY),
      warmup_started_at: new Date(Date.now() - 60 * DAY),
    });
    addressId = newPublicId();
    await db('email_addresses').insert({
      public_id: addressId,
      workspace_id: ngo.ws.id,
      domain_id: domainId,
      local_part: 'hello',
      display_name: 'Bright Girls',
      kind: 'shared',
    });
    await a.put(`${base}/profile`).send({
      causes: ['education', 'women'],
      about: 'We keep girls in school in Kano with fees, books and mentors.',
    });
    oppId = (
      await a
        .post(base)
        .send({ title: 'Girls education fund', funder: 'Hope Fund', url: 'https://hope.example/' })
    ).body.opportunity.id;
    // An invitation-only starter funder.
    funderId = newPublicId();
    await db('funding_opportunities').insert({
      public_id: funderId,
      workspace_id: ngo.ws.id,
      kind: 'funder',
      title: 'Closed Foundation',
      funder: 'Closed Foundation',
      url: 'https://closed.example/',
      url_hash: crypto.randomBytes(8).toString('hex'),
      invite_only: true,
      score: 50,
    });
    setContactFinder(async (url) =>
      url.includes('hope.example')
        ? { emails: ['careers@hope.example', 'grants@hope.example'] }
        : { emails: [] },
    );
  });

  it('is off by default and needs a sender to turn on', async () => {
    const r = await a.get(`${base}/outreach`);
    expect(r.status).toBe(200);
    expect(r.body.settings).toMatchObject({ enabled: false, autopilot: false });
    expect(r.body.addresses.map((x) => x.address)).toContain('hello@brightgirls.example.org');
    expect((await a.put(`${base}/outreach`).send({ enabled: true })).status).toBe(422);
    expect(
      (await a.post(`${base}/${oppId}/outreach`).send({ action: 'start' })).body.error.code,
    ).toBe('FUNDING_OUTREACH_OFF');
    const on = await a
      .put(`${base}/outreach`)
      .send({ enabled: true, addressId, senderName: 'Amina Bello', gapDays: 7, maxFollowUps: 2 });
    expect(on.status).toBe(200);
    expect(on.body.settings).toMatchObject({ enabled: true, gapDays: 7 });
  });

  it('never writes to invitation-only funders on its own', async () => {
    const r = await a.post(`${base}/${funderId}/outreach`).send({ action: 'start' });
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/invitation/);
  });

  it('finds the published address, waits for approval, sends, follows up and stops on reply', async () => {
    expect((await a.post(`${base}/${oppId}/outreach`).send({ action: 'start' })).status).toBe(200);
    await runJobs();
    let o = await db('funding_opportunities').where({ public_id: oppId }).first();
    expect(o).toMatchObject({ contact_email: 'grants@hope.example', outreach: 'queued' });

    await runOutreach(new Date(), { ignoreHours: true });
    const list = await a.get(base);
    const mine = list.body.opportunities.find((x) => x.id === oppId);
    expect(mine.outreach.state).toBe('waiting_approval');
    expect(mine.outreach.pendingBody).toMatch(/Dear Hope Fund team/);
    expect(mine.outreach.pendingBody).toMatch(/Amina Bello/);
    expect(mine.outreach.pendingBody).not.toMatch(/\[/);

    // Bracketed placeholders can't be sent.
    const bad = await a
      .post(`${base}/${oppId}/outreach`)
      .send({ action: 'approve', body: 'Dear team, we reached [number] girls.' });
    expect(bad.body.error.code).toBe('FUNDING_PLACEHOLDERS');

    const ok = await a.post(`${base}/${oppId}/outreach`).send({ action: 'approve' });
    expect(ok.status).toBe(200);
    o = await db('funding_opportunities').where({ public_id: oppId }).first();
    expect(o).toMatchObject({ outreach: 'sent', outreach_step: 1, status: 'preparing' });
    const first = await db('email_messages').where({ thread_id: o.thread_id }).first();
    expect(JSON.stringify(first.to)).toMatch(/grants@hope\.example/);
    expect(first.text).toMatch(/no thanks/);

    // Autopilot: the follow-up goes out by itself once the gap has passed.
    await a.put(`${base}/outreach`).send({ autopilot: true });
    await runOutreach(new Date(Date.now() + 8 * DAY), { ignoreHours: true });
    o = await db('funding_opportunities').where({ public_id: oppId }).first();
    expect(o.outreach_step).toBe(2);
    const msgs = await db('email_messages').where({ thread_id: o.thread_id, direction: 'out' });
    expect(msgs).toHaveLength(2);
    expect(msgs[1].subject).toMatch(/^Re:/);

    // An out-of-office doesn't stop it; a person writing back does.
    const inbound = (text, subject = 'Re: x') =>
      db('email_messages').insert({
        public_id: newPublicId(),
        workspace_id: ngo.ws.id,
        thread_id: o.thread_id,
        direction: 'in',
        status: 'received',
        from_addr: 'grants@hope.example',
        to: '[]',
        subject,
        text,
        html: '',
        created_at: new Date(Date.now() + 60_000),
      });
    await inbound('I am out of the office until Monday.', 'Automatic reply: out of office');
    await runOutreach(new Date(), { ignoreHours: true });
    expect((await db('funding_opportunities').where({ public_id: oppId }).first()).outreach).toBe(
      'sent',
    );
    await inbound('Thank you, Amina. Could you send us a short concept note?');
    await runOutreach(new Date(), { ignoreHours: true });
    o = await db('funding_opportunities').where({ public_id: oppId }).first();
    expect(o.outreach).toBe('replied');
    expect(
      await db('notifications')
        .where({ workspace_id: ngo.ws.id, type: 'funding_outreach' })
        .first(),
    ).toBeTruthy();
    await runOutreach(new Date(Date.now() + 30 * DAY), { ignoreHours: true });
    expect(
      await db('email_messages').where({ thread_id: o.thread_id, direction: 'out' }),
    ).toHaveLength(2);
  });

  it('says so when a funder publishes no address, and accepts one typed in', async () => {
    const id = (await a.post(base).send({ title: 'Quiet fund', url: 'https://quiet.example/' }))
      .body.opportunity.id;
    await a.post(`${base}/${id}/outreach`).send({ action: 'start' });
    await runJobs();
    let o = await db('funding_opportunities').where({ public_id: id }).first();
    expect(o.outreach).toBe('no_email');
    await a
      .post(`${base}/${id}/outreach`)
      .send({ action: 'start', contactEmail: 'Director@Quiet.example' });
    o = await db('funding_opportunities').where({ public_id: id }).first();
    expect(o).toMatchObject({
      outreach: 'queued',
      contact_email: 'director@quiet.example',
      contact_source: 'you',
    });
    await a.post(`${base}/${id}/outreach`).send({ action: 'stop' });
    expect((await db('funding_opportunities').where({ public_id: id }).first()).outreach).toBe(
      'stopped',
    );
  });
});
