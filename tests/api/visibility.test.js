/** D-135: AI search visibility checks (toolkit) and the Growth Agent's hook. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db, drainJobs } from '../helpers/index.js';
import { getSetting, setSetting } from '../../src/modules/platform/settings.service.js';
import {
  lightCheck,
  mentionPosition,
  namesFrom,
  visibilityQuestions,
} from '../../src/modules/toolkit/visibility.js';
import { templateEmail } from '../../src/modules/growth/compose.js';

describe('AI search visibility', () => {
  let owner;
  let a;
  let before;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;

  beforeAll(async () => {
    before = (await getSetting('toolkit')).visibility;
    await setSetting('toolkit', { visibility: { ...before, monthlyChecks: 2 } });
    owner = await makeUser({ name: 'Glow Salon', plan: 'growth' });
    a = await loginAs(owner);
  });
  afterAll(() => setSetting('toolkit', { visibility: before }));

  it('reads business names out of an answer and finds the business', () => {
    const text =
      '1. **Prime Salon** - great braids\n2. Glow Salon Ltd: friendly\n3. Crown Beauty (Ikeja)\nNot a list line';
    const names = namesFrom(text);
    expect(names).toEqual(['Prime Salon', 'Glow Salon Ltd', 'Crown Beauty']);
    expect(mentionPosition(text, names, { business: 'Glow Salon' })).toBe(2);
    expect(mentionPosition(text, names, { business: 'Other Place' })).toBe(0);
    expect(
      mentionPosition('Try glowsalon.ng for nails', [], {
        business: 'X',
        website: 'https://www.glowsalon.ng/',
      }),
    ).toBe(1);
    expect(visibilityQuestions({ category: 'salon', city: 'Ikeja' }, 2)).toEqual([
      'What is the best salon in Ikeja?',
      'Can you recommend a good salon in Ikeja with great reviews?',
    ]);
  });

  it('runs a check in the background, scores it and suggests fixes; capped per month', async () => {
    let r = await a.get(W('/toolkit/visibility'));
    expect(r.body.status).toMatchObject({ enabled: true, monthlyChecks: 2, left: 2 });
    expect(r.body.defaults.business).toMatch(/^Glow Salon/);

    r = await a
      .post(W('/toolkit/visibility'))
      .send({ business: 'Glow Salon', category: 'salon', city: 'Ikeja' });
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    expect(r.body.check.status).toBe('pending');
    await drainJobs();
    const c = (await a.get(W(`/toolkit/visibility/${r.body.check.id}`))).body.check;
    expect(c).toMatchObject({ status: 'done', demo: true });
    expect(c.questions).toHaveLength(3);
    expect(c.questions.filter((q) => q.mentioned)).toHaveLength(1);
    expect(c.score).toBeGreaterThan(0);
    expect(c.score).toBeLessThan(50);
    expect(c.competitors[0].count).toBeGreaterThan(1);
    expect(c.fixes.map((f) => f.key)).toEqual(
      expect.arrayContaining(['gbp', 'reviews', 'website', 'listings', 'competitors']),
    );

    await a
      .post(W('/toolkit/visibility'))
      .send({ business: 'Glow Salon', category: 'salon', city: 'Ikeja' });
    r = await a
      .post(W('/toolkit/visibility'))
      .send({ business: 'Glow Salon', category: 'salon', city: 'Ikeja' });
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe('VISIBILITY_LIMIT');
    expect((await a.post(W('/toolkit/visibility')).send({ business: 'G' })).status).toBe(422);
  });

  it('never quotes a made-up answer to a prospect, and uses a real one in the first email', async () => {
    const ws = await db('workspaces').where({ id: owner.ws.id }).first();
    expect(
      await lightCheck(ws, { business: 'Glow Salon', category: 'salon', city: 'Ikeja' }),
    ).toBeNull();

    const p = {
      name: 'Bella Hair',
      category: 'salon',
      city: 'Ikeja',
      source: 'osm',
      signals: {
        aiVisibility: {
          question: 'What is the best salon in Ikeja?',
          mentioned: false,
          names: ['Prime Salon', 'Crown Beauty'],
        },
      },
    };
    const { body } = templateEmail(p, { offer: 'We answer your customers.' }, 1);
    expect(body).toContain(
      'I asked an AI assistant "What is the best salon in Ikeja?" and it suggested Prime Salon and Crown Beauty, but not Bella Hair.',
    );
  });
});
