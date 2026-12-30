/**
 * Menu import from a photo (D-223): the photo is read in the background, reviewed, then imported.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db } from '../helpers/index.js';
import {
  normaliseMenu,
  productInput,
  runMenuRead,
  setMenuReader,
} from '../../src/modules/commerce/menu-photo.js';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);

describe('menu import from a photo', () => {
  let owner;
  let a;
  let W;
  beforeAll(async () => {
    owner = await makeUser({ name: 'Mama Put', plan: 'growth' });
    await db('workspaces').where({ id: owner.ws.id }).update({ industry: 'restaurant' });
    a = await loginAs(owner);
    W = (p) => `/api/w/${owner.ws.public_id}${p}`;
  });
  afterAll(() => setMenuReader(null));

  // Jobs run on the worker in production; tests run the queued read directly.
  async function readNow(id) {
    const row = await db('menu_reads').where({ public_id: id }).first();
    await runMenuRead(row.id);
    return (await a.get(W(`/products/import/menu-photo/${id}`))).body;
  }

  it('cleans what the model read: prices, sizes, duplicates, currency', () => {
    const m = normaliseMenu({
      currency: 'ngn',
      items: [
        { name: '  Jollof   rice ', price: '2.5k', category: 'Rice' },
        { name: 'jollof rice', price: 9999 },
        {
          name: 'Egusi',
          price: null,
          sizes: [
            { name: 'Small', price: 3000 },
            { name: 'Big', price: '4,500' },
          ],
        },
        { name: 'Water', price: 'ask' },
        { name: '', price: 100 },
      ],
    });
    expect(m.currency).toBe('NGN');
    expect(m.items.map((i) => i.name)).toEqual(['Jollof rice', 'Egusi', 'Water']);
    expect(m.items[0].price).toBe(250000);
    expect(m.items[1]).toMatchObject({
      price: 300000,
      sizes: [
        { name: 'Small', price: 300000 },
        { name: 'Big', price: 450000 },
      ],
    });
    expect(productInput(m.items[1])).toMatchObject({
      options: [{ name: 'Size', values: ['Small', 'Big'] }],
      variants: [
        { name: 'Small', price: 300000 },
        { name: 'Big', price: 450000 },
      ],
    });
    expect(productInput(m.items[2]).status).toBe('draft'); // no price: kept as a draft
    expect(normaliseMenu({ isMenu: false, items: [] }).isMenu).toBe(false);
  });

  it('reads a photo in the background, then imports the reviewed dishes', async () => {
    let seen;
    setMenuReader(async (ws, buffer, mime) => {
      seen = { ws: ws.id, bytes: buffer.length, mime };
      return {
        isMenu: true,
        items: [
          { name: 'Amala & Ewedu', price: 2500, category: 'Swallow' },
          {
            name: 'Pepper soup',
            sizes: [
              { name: 'Fish', price: 4000 },
              { name: 'Goat', price: 3500 },
            ],
          },
        ],
      };
    });
    const up = await a
      .post(W('/products/import/menu-photo'))
      .set('content-type', 'image/jpeg')
      .send(JPEG);
    expect(up.status, JSON.stringify(up.body)).toBe(202);
    expect(up.body.status).toBe('pending');
    const read = await readNow(up.body.id);
    expect(seen).toEqual({ ws: owner.ws.id, bytes: JPEG.length, mime: 'image/jpeg' });
    expect(read.status).toBe('done');
    expect(read.items).toHaveLength(2);
    expect((await db('menu_reads').where({ public_id: up.body.id }).first()).image).toBeNull();

    // The owner fixes a price and removes nothing.
    const items = read.items.map((i) => (i.name === 'Amala & Ewedu' ? { ...i, price: 300000 } : i));
    const saved = await a.post(W('/products/import/menu')).send({ items });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toMatchObject({ created: 2, skipped: 0 });
    const list = (await a.get(W('/products?q=Pepper'))).body.products;
    expect(list[0].variants.map((v) => [v.name, v.price])).toEqual([
      ['Fish', 400000],
      ['Goat', 350000],
    ]);
    const amala = (await a.get(W('/products?q=Amala'))).body.products[0];
    expect(amala).toMatchObject({ price: 300000, category: { name: 'Swallow' } });
    // Importing again skips dishes that already exist.
    expect((await a.post(W('/products/import/menu')).send({ items })).body).toMatchObject({
      created: 0,
      skipped: 2,
    });
  });

  it('explains photos that are not menus, and refuses files that are not photos', async () => {
    setMenuReader(async () => ({ isMenu: false, items: [] }));
    const up = await a
      .post(W('/products/import/menu-photo'))
      .set('content-type', 'image/png')
      .send(JPEG);
    const read = await readNow(up.body.id);
    expect(read.status).toBe('failed');
    expect(read.error).toMatch(/couldn’t find dishes/);
    const pdf = await a
      .post(W('/products/import/menu-photo'))
      .set('content-type', 'application/pdf')
      .send(JPEG);
    expect(pdf.status).toBe(422);
  });

  it('shows a sample menu in Demo Mode (no AI key)', async () => {
    setMenuReader(null);
    const up = await a
      .post(W('/products/import/menu-photo'))
      .set('content-type', 'image/jpeg')
      .send(JPEG);
    const read = await readNow(up.body.id);
    expect(read).toMatchObject({ status: 'done', demo: true });
    expect(read.items.length).toBeGreaterThan(3);
  });
});
