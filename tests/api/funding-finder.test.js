/** Funding Finder for NGOs and charities (D-211): reading grant calls, search, tracker, drafts, reminders. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db, drainJobs } from '../helpers/index.js';
import {
  amountIn,
  deadlineIn,
  fundingQueries,
  judgeCall,
  remindDeadlines,
  setFundingSearch,
} from '../../src/modules/growth/funding.js';
import { causesIn, fundsIn, FUNDERS } from '../../src/modules/growth/funders.js';

const runJobs = async () => {
  await db('jobs')
    .where({ status: 'pending' })
    .update({ run_at: new Date(Date.now() - 1000) });
  await drainJobs();
};

const year = new Date().getUTCFullYear() + 1;
const profile = { causes: ['education', 'women'], country: 'NG', countryName: 'Nigeria' };

afterAll(() => setFundingSearch(null));

describe('reading grant calls', () => {
  it('finds deadlines, amounts and causes', () => {
    expect(deadlineIn(`Deadline: 30 March ${year}`)?.toISOString().slice(0, 10)).toBe(
      `${year}-03-30`,
    );
    expect(deadlineIn(`Applications close May 15, ${year}.`)?.toISOString().slice(0, 10)).toBe(
      `${year}-05-15`,
    );
    expect(deadlineIn('No date here')).toBeNull();
    expect(amountIn('Grants of up to $25,000 for NGOs')).toBe('up to $25,000');
    expect(causesIn('We support girls’ education and literacy for women')).toEqual(
      expect.arrayContaining(['education', 'women']),
    );
  });

  it('keeps open calls that fit and drops jobs, closed calls and other causes', () => {
    const good = judgeCall(
      {
        title: 'Call for Proposals: girls’ education grants',
        description: `Registered NGOs in Nigeria. Up to $20,000. Deadline 30 March ${year}.`,
      },
      profile,
    );
    expect(good.score).toBeGreaterThanOrEqual(70);
    expect(good.reasons.join(' ')).toMatch(/Nigeria/);
    expect(
      judgeCall({ title: 'Hiring: grants officer', description: 'Vacancy for NGO staff' }, profile),
    ).toBeNull();
    expect(
      judgeCall(
        { title: 'Education grants', description: 'This call is closed. Winners announced.' },
        profile,
      ),
    ).toBeNull();
    expect(
      judgeCall(
        { title: 'Call for proposals', description: 'Grants for renewable solar energy projects' },
        profile,
      ),
    ).toBeNull();
    expect(
      judgeCall({ title: 'Education grant call', description: 'Deadline 3 January 2020' }, profile),
    ).toBeNull();
  });

  it('builds searches from causes and country, and filters funders by region', () => {
    const qs = fundingQueries(profile);
    expect(qs.length).toBeGreaterThan(2);
    expect(qs[0]).toMatch(/education.*Nigeria/i);
    const tyd = FUNDERS.find((f) => f.key === 'tydanjuma');
    expect(fundsIn(tyd, 'NG')).toBe(true);
    expect(fundsIn(tyd, 'KE')).toBe(false);
    expect(
      fundsIn(
        FUNDERS.find((f) => f.key === 'mastercard'),
        'KE',
      ),
    ).toBe(true);
  });
});

describe('Funding Finder API', () => {
  let ngo;
  let a;
  let base;
  beforeAll(async () => {
    ngo = await makeUser({ name: 'Hope Foundation' });
    await db('workspaces').where({ id: ngo.ws.id }).update({ industry: 'ngo', country: 'NG' });
    a = await loginAs(ngo);
    base = `/api/w/${ngo.ws.public_id}/growth`;
  });

  it('is only for NGOs and charities', async () => {
    const shop = await makeUser({ name: 'Shop' });
    const s = await loginAs(shop);
    const r = await s.get(`/api/w/${shop.ws.public_id}/growth/funding`);
    expect(r.status).toBe(403);
    expect((await s.get(`/api/w/${shop.ws.public_id}/growth`)).body.ngo).toBe(false);
    expect((await a.get(base)).body.ngo).toBe(true);
  });

  it('saves causes, searches, and tracks an opportunity to a draft', async () => {
    const saved = await a.put(`${base}/funding/profile`).send({
      causes: ['education', 'women'],
      about: 'We keep girls in school in Kano.',
    });
    expect(saved.status).toBe(200);
    expect(saved.body.profile.causes).toEqual(['education', 'women']);

    setFundingSearch(async () => [
      {
        title: 'Call for Proposals: girls’ education small grants in Nigeria',
        url: 'https://funder.example/girls-education',
        description: `Up to $25,000 for Nigerian NGOs. Deadline: 30 March ${year}.`,
      },
      { title: 'Grants officer vacancy', url: 'https://jobs.example/1', description: 'Hiring' },
    ]);
    const started = await a.post(`${base}/funding/search`);
    expect(started.status).toBe(200);
    await runJobs();
    expect((await a.post(`${base}/funding/search`)).status).toBe(429); // not twice in 30 minutes

    const list = await a.get(`${base}/funding`);
    const calls = list.body.opportunities.filter((o) => o.kind === 'call');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ deadline: `${year}-03-30`, amount: 'Up to $25,000' });
    const funders = list.body.opportunities.filter((o) => o.kind === 'funder');
    expect(funders.map((f) => f.title)).toEqual(
      expect.arrayContaining(['TY Danjuma Foundation', 'African Women’s Development Fund']),
    );
    expect(funders.map((f) => f.title)).not.toContain('The Global Fund'); // health only

    const id = calls[0].id;
    const upd = await a
      .patch(`${base}/funding/${id}`)
      .send({ status: 'preparing', notes: 'Ask Ada' });
    expect(upd.body.opportunity).toMatchObject({ status: 'preparing', notes: 'Ask Ada' });
    const draft = await a.post(`${base}/funding/${id}/draft`).send({ kind: 'loi' });
    expect(draft.status).toBe(200);
    expect(draft.body.draft).toMatch(/Hope Foundation/);
    expect(draft.body.draft).toMatch(/\[amount\]/); // never invents figures

    const mine = await a.post(`${base}/funding`).send({
      title: 'Embassy community grant',
      url: 'https://embassy.example/grants',
      deadline: `${year}-01-10`,
    });
    expect(mine.status).toBe(201);
    expect(mine.body.opportunity.status).toBe('preparing');
  });

  it('reminds owners 7 and 2 days before a deadline, once each', async () => {
    const id = (await a.get(`${base}/funding`)).body.opportunities.find(
      (o) => o.kind === 'call',
    ).id;
    const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    await a.patch(`${base}/funding/${id}`).send({ deadline: day(6) });
    const count = () =>
      db('notifications')
        .where({ user_id: ngo.user.id, type: 'funding_deadline' })
        .count({ n: '*' });
    await remindDeadlines();
    await remindDeadlines();
    expect(Number((await count())[0].n)).toBe(1);
    await a.patch(`${base}/funding/${id}`).send({ deadline: day(2) });
    await remindDeadlines();
    expect(Number((await count())[0].n)).toBe(2);
  });
});
