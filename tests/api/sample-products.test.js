/**
 * Sample products (D-201): load a ready-made catalogue, see it on the store, edit to keep, remove the rest.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, getApp, db } from '../helpers/index.js';
import { CATALOGUES, catalogueFor, samplePrice } from '../../src/modules/commerce/samples.js';

describe('sample products', () => {
  let owner;
  let a;
  let W;
  beforeAll(async () => {
    owner = await makeUser({ name: 'Trial Boutique', plan: 'growth' });
    await db('workspaces').where({ id: owner.ws.id }).update({ industry: 'fashion' });
    a = await loginAs(owner);
    W = (p) => `/api/w/${owner.ws.public_id}${p}`;
  });

  it('has at least 10 products with categories, descriptions and pictures in every set', () => {
    for (const [key, c] of Object.entries(CATALOGUES)) {
      expect(c.items.length, key).toBeGreaterThanOrEqual(10);
      for (const [name, cat, price, , icon, desc] of c.items) {
        expect(name && cat && desc && icon, `${key}: ${name}`).toBeTruthy();
        expect(price).toBeGreaterThan(0);
      }
    }
    expect(catalogueFor('fashion')).toBe('fashion');
    expect(catalogueFor('bookstore')).toBe('books');
    expect(catalogueFor('law_firm')).toBe('general');
    expect(samplePrice(28000, 'NGN')).toBe(2800000);
    expect(samplePrice(28000, 'USD')).toBe(1799); // $17.99
  });

  it('adds the suggested set once, lists it on the store, and removes it', async () => {
    const opts = await a.get(W('/commerce/samples'));
    expect(opts.body).toMatchObject({ suggested: 'fashion', samples: 0 });
    await a.post(W('/commerce/storefront/setup')).send({});

    const r = await a.post(W('/commerce/samples')).send({});
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.added).toBe(CATALOGUES.fashion.items.length);
    // Twice doesn't double up.
    expect((await a.post(W('/commerce/samples')).send({ set: 'fashion' })).body.added).toBe(0);

    const list = await a.get(W('/products?per=50'));
    const dress = list.body.products.find((p) => p.name === 'Ankara Wrap Dress');
    expect(dress).toMatchObject({ sample: true, onStore: true, category: { name: 'Women' } });
    expect(dress.images[0]).toBe('/img/samples/shirt.jpg');
    expect(dress.variants.map((v) => v.name)).toEqual(['S', 'M', 'L', 'XL']);
    expect(dress.compareAt).toBeGreaterThan(dress.price);
    const shop = await request(await getApp()).get(`/s/${owner.ws.slug}`);
    expect(shop.text).toContain('Ankara Wrap Dress');
    expect((await request(await getApp()).get('/img/samples/shirt.jpg')).status).toBe(200);

    // Editing a sample makes it the owner's own.
    const kept = list.body.products.find((p) => p.name === 'Silk Scarf');
    await a.put(W(`/products/${kept.id}`)).send({
      ...kept,
      name: 'My Silk Scarf',
      images: kept.imageRefs,
      category: 'Accessories',
      categoryId: undefined,
    });
    // One in an order is archived, not deleted.
    const sold = list.body.products.find((p) => p.name === 'Leather Tote Bag');
    const soldRow = await db('products').where({ public_id: sold.id }).first();
    const [orderId] = await db('orders').insert({
      public_id: `01SAMPLEORDER${Date.now()}`.slice(0, 26),
      workspace_id: owner.ws.id,
      number: 1,
      token: `sample-${Date.now()}`,
      status: 'paid',
      total: 1,
      subtotal: 1,
      currency: 'NGN',
    });
    await db('order_items').insert({
      workspace_id: owner.ws.id,
      order_id: orderId,
      product_id: soldRow.id,
      name: 'Tote',
      unit_price: 1,
      qty: 1,
      total: 1,
    });

    const other = await makeUser({ name: 'Bystander', plan: 'growth' });
    await (
      await loginAs(other)
    )
      .post(`/api/w/${other.ws.public_id}/commerce/samples`)
      .send({ set: 'books' });

    const del = await a.delete(W('/commerce/samples'));
    expect(del.body).toMatchObject({ removed: CATALOGUES.fashion.items.length - 2, archived: 1 });
    const left = await db('products').where({ workspace_id: owner.ws.id });
    expect(left.map((p) => [p.name, p.status]).sort()).toEqual([
      ['Leather Tote Bag', 'archived'],
      ['My Silk Scarf', 'active'],
    ]);
    expect((await a.get(W('/commerce/samples'))).body.samples).toBe(0);
    // Other businesses keep theirs.
    expect(
      await db('products')
        .where({ workspace_id: other.ws.id, external_source: 'sample' })
        .count({ n: '*' })
        .first(),
    ).toMatchObject({ n: 12 });
  });
});
