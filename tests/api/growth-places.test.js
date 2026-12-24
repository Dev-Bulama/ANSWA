import { beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db } from '../helpers/index.js';

describe('POST /growth/places/suggest (D-196)', () => {
  let a;
  let W;
  beforeAll(async () => {
    const owner = await makeUser({ name: 'Maple Care', plan: 'growth' });
    await db('workspaces').where({ id: owner.ws.id }).update({ country: 'CA' });
    a = await loginAs(owner);
    W = (p) => `/api/w/${owner.ws.public_id}${p}`;
  });

  it('suggests cities in the business’s own country and points out wrong entries', async () => {
    const r = await a
      .post(W('/growth/places/suggest'))
      .send({ existing: ['Hamilton, Canada', 'Ohio, Canada'], count: 4 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.area).toBe('Canada');
    expect(r.body.places).toHaveLength(4);
    expect(r.body.places.every((p) => p.endsWith(', Canada'))).toBe(true);
    expect(r.body.places.some((p) => p.startsWith('Hamilton'))).toBe(false);
    expect(r.body.fixes).toEqual([
      expect.objectContaining({ from: 'Ohio, Canada', to: 'Ohio, USA' }),
    ]);
  });

  it('uses the area the owner types', async () => {
    const r = await a
      .post(W('/growth/places/suggest'))
      .send({ area: 'British Columbia', count: 3 });
    expect(r.body.places[0]).toBe('Vancouver, British Columbia, Canada');
  });
});
