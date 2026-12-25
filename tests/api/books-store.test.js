/**
 * Bookstore formats + downloads (D-197) and the AI-built store with product sync (D-198).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, getApp, db } from '../helpers/index.js';
import { buildSystemPrompt } from '../../src/modules/ai/guardrails.js';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

describe('bookstore and AI store setup', () => {
  let owner;
  let a;
  let pub;
  let W;
  let S;
  let book;
  beforeAll(async () => {
    owner = await makeUser({ name: 'Page Turners', plan: 'growth' });
    await db('workspaces').where({ id: owner.ws.id }).update({ industry: 'bookstore' });
    a = await loginAs(owner);
    pub = request(await getApp());
    W = (p) => `/api/w/${owner.ws.public_id}${p}`;
    S = (p) => `/s/${owner.ws.slug}${p}`;
  });

  async function buy(variantId) {
    const cart = (await pub.post(S('/api/cart'))).body.token;
    const add = await pub
      .post(S(`/api/cart/${cart}/items`))
      .send({ productId: book.id, variantId, qty: 1 });
    expect(add.status, JSON.stringify(add.body)).toBeLessThan(300);
    return { cart, quote: add.body };
  }

  it('sells a book as paperback (delivered) and eBook (downloaded after payment)', async () => {
    const r = await a.post(W('/products')).send({
      name: 'The River Between',
      price: 500000,
      trackStock: true,
      options: [{ name: 'Format', values: ['Paperback', 'eBook'] }],
      variants: [
        { name: 'Paperback', values: { Format: 'Paperback' }, stock: 3, format: 'paperback' },
        { name: 'eBook', values: { Format: 'eBook' }, price: 250000, stock: 0, format: 'ebook' },
      ],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    book = r.body.product;
    const ebook = book.variants.find((v) => v.format === 'ebook');
    expect(ebook.inStock).toBe(true); // downloads never run out
    // The eBook file (only digital formats take one).
    const paper = book.variants.find((v) => v.format === 'paperback');
    const refused = await a
      .post(W(`/products/${book.id}/download?variantId=${paper.id}`))
      .set('content-type', 'application/octet-stream')
      .send(PDF);
    expect(refused.status).toBe(422);
    const up = await a
      .post(W(`/products/${book.id}/download?variantId=${ebook.id}`))
      .set('content-type', 'application/octet-stream')
      .set('x-filename', 'river.pdf')
      .send(PDF);
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    expect(up.body.product.variants.find((v) => v.id === ebook.id).file).toMatchObject({
      name: 'river.pdf',
    });

    // eBook only: no delivery address needed.
    const { cart, quote } = await buy(ebook.id);
    expect(quote.needsDelivery ?? quote.totals?.needsDelivery).toBe(false);
    const out = await pub
      .post(S(`/api/cart/${cart}/checkout`))
      .send({ name: 'Ada', phone: '08031112222' });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    const order = await db('orders')
      .where({ workspace_id: owner.ws.id })
      .orderBy('id', 'desc')
      .first();
    expect(order.fulfilment).toBe('none');
    // Not paid: no download.
    const item = await db('order_items').where({ order_id: order.id }).first();
    expect((await pub.get(`/o/${order.token}/download/${item.id}`)).status).toBe(403);
    const ref = out.body.redirect.split('/').pop();
    await pub.post(`/pay/demo/${ref}`).type('form').send({ action: 'pay' });
    const page = await pub.get(`/o/${order.token}`);
    expect(page.text).toContain('Your downloads');
    const dl = await pub.get(`/o/${order.token}/download/${item.id}`);
    expect(dl.status).toBe(200);
    expect(dl.headers['content-disposition']).toContain('river.pdf');
    expect(Buffer.from(dl.body).subarray(0, 4).toString()).toBe('%PDF');
    expect((await db('order_items').where({ id: item.id }).first()).downloads).toBe(1);
    const detail = await a.get(W(`/orders/${order.public_id}`));
    expect(detail.body.order.items[0]).toMatchObject({ download: true, downloads: 1 });

    // Paperback still needs an address.
    const p2 = await buy(paper.id);
    expect(p2.quote.needsDelivery ?? p2.quote.totals?.needsDelivery).toBe(true);
  });

  it('tells the assistant how book formats work for a bookstore', async () => {
    const ws = await db('workspaces').where({ id: owner.ws.id }).first();
    const bot = await db('bots').where({ workspace_id: ws.id }).first();
    if (!bot) return;
    expect(await buildSystemPrompt({ workspace: ws, bot })).toMatch(/paperback, eBook, audiobook/);
  });

  it('sets the store up, lists every product, and holds new ones until Sync', async () => {
    let s = (await a.get(W('/commerce/storefront'))).body.store;
    expect(s).toMatchObject({ setup: false, products: 1 });
    const r = await a
      .post(W('/commerce/storefront/setup'))
      .send({ tagline: 'Stories for every reader', color: '#0f766e' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.store).toMatchObject({
      setup: true,
      name: expect.stringContaining('Page Turners'),
      tagline: 'Stories for every reader',
      listed: 1,
      waiting: 0,
      added: 1,
    });
    expect(r.body.store.about).toBeTruthy(); // written for them
    const shop = await pub.get(S(''));
    expect(shop.text).toContain('Stories for every reader');
    expect(shop.text).toContain('The River Between');

    // A product added later waits for Sync.
    await a.post(W('/products')).send({ name: 'Poems at Dusk', price: 300000 });
    s = (await a.get(W('/commerce/storefront'))).body.store;
    expect(s).toMatchObject({ waiting: 1, waitingNames: ['Poems at Dusk'] });
    expect((await pub.get(S(''))).text).not.toContain('Poems at Dusk');
    const sync = await a.post(W('/commerce/storefront/sync'));
    expect(sync.body).toMatchObject({ added: 1, store: { waiting: 0, listed: 2 } });
    expect((await pub.get(S(''))).text).toContain('Poems at Dusk');

    // Auto-sync: straight on.
    await a.patch(W('/commerce/storefront')).send({ autoSync: true });
    await a.post(W('/products')).send({ name: 'Short Tales', price: 200000 });
    expect((await a.get(W('/commerce/storefront'))).body.store.waiting).toBe(0);
    expect((await pub.get(S(''))).text).toContain('Short Tales');
  });

  it('assigns the chat assistant, shows product pages, closes and deletes the store', async () => {
    const bot = (await a.post(W('/bots')).send({ name: 'Book Helper' })).body.bot;
    const stranger = await makeUser({ name: 'Elsewhere Ltd', plan: 'growth' });
    const theirBot = (
      await (
        await loginAs(stranger)
      )
        .post(`/api/w/${stranger.ws.public_id}/bots`)
        .send({ name: 'Not yours' })
    ).body.bot;
    // Only this workspace's own assistants.
    expect((await a.patch(W('/commerce/storefront')).send({ botId: theirBot.id })).status).toBe(
      422,
    );
    const set = await a.patch(W('/commerce/storefront')).send({ botId: bot.id });
    expect(set.body.store).toMatchObject({
      botId: bot.id,
      bot: { id: bot.id, name: 'Book Helper' },
    });
    let shop = await pub.get(S(''));
    expect(shop.text).toContain(`data-bot="${bot.id}"`);
    expect(shop.text).not.toContain(theirBot.id);
    await a.patch(W('/commerce/storefront')).send({ botId: 'none' });
    shop = await pub.get(S(''));
    expect(shop.text).not.toContain('data-bot=');
    expect(shop.text).not.toContain('href="/c/');

    // One product's own page, with the full description; unlisted products have none.
    const listed = await db('products')
      .where({ workspace_id: owner.ws.id, name: 'The River Between' })
      .first();
    await db('products')
      .where({ id: listed.id })
      .update({ description: 'A classic novel.\nSecond line.' });
    const page = await pub.get(S(`/p/${listed.public_id}`));
    expect(page.status).toBe(200);
    expect(page.text).toContain('A classic novel.');
    expect(page.text).toContain(`data-add="${listed.public_id}"`);
    const hidden = (await a.post(W('/products')).send({ name: 'Unlisted Diary', price: 1000 })).body
      .product;
    await a.patch(W('/commerce/storefront')).send({ autoSync: false });
    const hidden2 = (await a.post(W('/products')).send({ name: 'Unlisted Notes', price: 1000 }))
      .body.product;
    expect((await pub.get(S(`/p/${hidden2.id}`))).status).toBe(404);
    expect(hidden.onStore).toBe(true); // auto-sync was still on
    expect((await pub.get(`/s/${stranger.ws.slug}/p/${listed.public_id}`)).status).toBe(404);

    // Closed: the store page says so, but carts (chat checkouts) still work.
    await a.patch(W('/commerce/storefront')).send({ offline: true });
    shop = await pub.get(S(''));
    expect(shop.text).toContain('closed for now');
    expect(shop.text).not.toContain('The River Between');
    expect((await pub.get(S(`/p/${listed.public_id}`))).status).toBe(302);
    const cart = await pub.post(S('/api/cart'));
    expect(cart.status).toBe(201);
    await a.patch(W('/commerce/storefront')).send({ offline: false });

    // Delete: store settings and listing go, products stay, the plain shop shows everything.
    const del = await a.delete(W('/commerce/storefront'));
    expect(del.body.store).toMatchObject({
      setup: false,
      offline: false,
      botId: null,
      logoUrl: null,
    });
    expect(
      await db('products')
        .where({ workspace_id: owner.ws.id })
        .whereNotNull('store_listed_at')
        .count({ n: '*' })
        .first(),
    ).toMatchObject({ n: 0 });
    shop = await pub.get(S(''));
    expect(shop.text).toContain('Unlisted Notes');
    expect(shop.text).not.toContain('Stories for every reader');
    expect((await a.get(W('/products'))).body.products.length).toBeGreaterThan(3);
  });

  it('searches the store, shares products and offers the right button for each kind', async () => {
    await a.post(W('/commerce/storefront/setup')).send({});
    const house = (
      await a
        .post(W('/products'))
        .send({ name: 'Three Bedroom Duplex, Lekki', kind: 'listing', price: 0 })
    ).body.product;
    expect(house).toMatchObject({ buyMode: 'auto', action: 'enquire' });
    const quote = (await a.post(W('/products')).send({ name: 'Custom Bookshelf', price: 0 })).body
      .product;
    expect(quote.action).toBe('enquire'); // no price: ask
    const consult = (
      await a
        .post(W('/products'))
        .send({ name: 'Reading Consult', kind: 'service', price: 5000, buyMode: 'book' })
    ).body.product;
    expect(consult.action).toBe('book');
    await a.post(W('/commerce/storefront/sync'));

    let shop = await pub.get(S(''));
    const card = (name) => {
      // The full grid (the rows above it are compact cards without buttons).
      const i = shop.text.indexOf(`>${name}</a>`, shop.text.indexOf('id="products"'));
      return shop.text.slice(i, shop.text.indexOf('</article>', i));
    };
    expect(card('Three Bedroom Duplex, Lekki')).toContain('Ask about this');
    expect(card('Three Bedroom Duplex, Lekki')).not.toContain('data-add');
    expect(card('Three Bedroom Duplex, Lekki')).toContain('Price on request');
    expect(card('Reading Consult')).toContain(`href="/book/${owner.ws.slug}"`);
    // With the booking page off, "book" falls back to asking.
    await a.put(W('/bookings-settings')).send({ pageEnabled: false });
    shop = await pub.get(S(''));
    expect(card('Reading Consult')).toContain('Ask about this');
    await a.put(W('/bookings-settings')).send({ pageEnabled: true });
    expect(card('The River Between')).toContain('Add to cart');
    // Not for the cart, even through the API.
    const cart = (await pub.post(S('/api/cart'))).body;
    const refused = await pub
      .post(S(`/api/cart/${cart.token}/items`))
      .send({ productId: house.id, qty: 1, add: true });
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('NOT_FOR_CART');

    // The owner can switch a listing to the cart (e.g. a deposit).
    const full = (await a.get(W(`/products/${house.id}`))).body.product;
    const sw = await a.put(W(`/products/${house.id}`)).send({
      name: full.name,
      kind: 'listing',
      price: 250000,
      buyMode: 'cart',
    });
    expect(sw.body.product.action).toBe('cart');

    // Search: words match name or description.
    shop = await pub.get(S('?q=river'));
    expect(shop.text).toContain('The River Between');
    expect(shop.text).not.toContain('Custom Bookshelf');
    expect(shop.text).toContain('value="river"');
    shop = await pub.get(S('?q=zzzz%25'));
    expect(shop.text).toContain('Nothing matches');

    // Product page: share buttons.
    const page = await pub.get(S(`/p/${quote.id}`));
    expect(page.text).toContain('Share on WhatsApp');
    expect(page.text).toContain('https://wa.me/?text=');
    expect(page.text).toContain('Ask about this');
  });

  it('suggests other products from the same store on a product page', async () => {
    const novels = (
      await a
        .post(W('/products'))
        .send({ name: 'Purple Hibiscus Novel', price: 7000, category: 'Novels' })
    ).body.product;
    const sameCat = (
      await a
        .post(W('/products'))
        .send({ name: 'Americanah Novel', price: 9000, category: 'Novels' })
    ).body.product;
    const sold = (
      await a.post(W('/products')).send({
        name: 'Sold Out Novel',
        price: 5000,
        category: 'Novels',
        trackStock: true,
        stock: 0,
      })
    ).body.product;
    await a.post(W('/products')).send({ name: 'MTN Airtime', kind: 'utility', price: 100 });
    const stranger = await makeUser({ name: 'Other Shop', plan: 'growth' });
    await (
      await loginAs(stranger)
    )
      .post(`/api/w/${stranger.ws.public_id}/products`)
      .send({ name: 'Stranger Novel', price: 1000 });
    await a.post(W('/commerce/storefront/sync'));

    const page = await pub.get(S(`/p/${novels.id}`));
    expect(page.status).toBe(200);
    const rel = page.text.slice(page.text.indexOf('You may also like'));
    expect(rel).toContain('Americanah Novel');
    expect(rel).not.toContain('Purple Hibiscus Novel'); // not itself
    expect(rel).not.toContain('MTN Airtime');
    expect(rel).not.toContain('Stranger Novel');
    // Same category first, in stock before sold out.
    expect(rel.indexOf(`/p/${sameCat.id}`)).toBeLessThan(rel.indexOf(`/p/${sold.id}`));
    const cards = (rel.match(/class="mk-card prod rail"/g) ?? []).length;
    expect(cards).toBeGreaterThan(0);
    expect(cards).toBeLessThanOrEqual(8);
  });

  it('lets paying buyers review products, shows them on the product page, owner moderates', async () => {
    const guide = (
      await a.post(W('/products')).send({ name: 'Reading Guide', price: 150000, kind: 'digital' })
    ).body.product;
    const other = (
      await a.post(W('/products')).send({ name: 'Bookmark Pack', price: 50000, kind: 'digital' })
    ).body.product;
    await a.post(W('/commerce/storefront/sync'));
    const order = async (name) => {
      const cart = (await pub.post(S('/api/cart'))).body.token;
      await pub.post(S(`/api/cart/${cart}/items`)).send({ productId: guide.id, qty: 1 });
      const out = await pub
        .post(S(`/api/cart/${cart}/checkout`))
        .send({ name, phone: '08035550000' });
      expect(out.status, JSON.stringify(out.body)).toBe(200);
      const o = await db('orders')
        .where({ workspace_id: owner.ws.id })
        .orderBy('id', 'desc')
        .first();
      return { o, ref: out.body.redirect.split('/').pop() };
    };
    const review = (token, body) => pub.post(`/o/${token}/review`).type('form').send(body);

    // Not paid yet: no form, and posting is refused.
    const first = await order('Chiamaka Obi 0803');
    expect((await pub.get(`/o/${first.o.token}`)).text).not.toContain('Rate what you bought');
    let r = await review(first.o.token, { productId: guide.id, rating: 5 });
    expect(r.status).toBe(303);
    expect(decodeURIComponent(r.headers.location)).toContain('once it’s paid');
    expect(
      await db('product_reviews').where({ workspace_id: owner.ws.id }).count({ n: '*' }).first(),
    ).toMatchObject({ n: 0 });

    await pub.post(`/pay/demo/${first.ref}`).type('form').send({ action: 'pay' });
    const page = await pub.get(`/o/${first.o.token}`);
    expect(page.text).toContain('Rate what you bought');
    expect(page.text).toContain('Reading Guide');
    // Only products in this order.
    r = await review(first.o.token, { productId: other.id, rating: 1 });
    expect(decodeURIComponent(r.headers.location)).toContain('isn’t in this order');
    r = await review(first.o.token, { productId: guide.id, rating: 9 });
    expect(decodeURIComponent(r.headers.location)).toContain('1 to 5 stars');
    r = await review(first.o.token, {
      productId: guide.id,
      rating: 4,
      body: 'Helpful <b>guide</b>',
    });
    expect(r.headers.location).toContain('reviewed=1');
    // Again = an edit, not a second review.
    await review(first.o.token, {
      productId: guide.id,
      rating: 5,
      body: 'Very helpful <b>guide</b>',
    });
    let rows = await db('product_reviews').where({ workspace_id: owner.ws.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ rating: 5, name: 'Chiamaka O.', status: 'published' });

    // Product page: average, count, escaped text, JSON-LD rating; star on the shop card.
    let pp = (await pub.get(S(`/p/${guide.id}`))).text;
    expect(pp).toContain('Very helpful &lt;b&gt;guide&lt;/b&gt;');
    expect(pp).toContain('Verified buyer');
    expect(pp).toContain(
      '"aggregateRating":{"@type":"AggregateRating","ratingValue":5,"reviewCount":1}',
    );
    expect((await pub.get(S(''))).text).toContain(`/p/${guide.id}#reviews`);
    expect((await pub.get(S(`/p/${other.id}`))).text).toContain('No reviews yet');

    // Owner: list, reply, hide.
    let list = await a.get(W('/product-reviews'));
    expect(list.body).toMatchObject({ average: 5, published: 1 });
    const id = list.body.reviews[0].id;
    expect(list.body.reviews[0]).toMatchObject({ product: { name: 'Reading Guide' } });
    await a.patch(W(`/product-reviews/${id}`)).send({ reply: 'Thank you, Chiamaka!' });
    expect((await pub.get(S(`/p/${guide.id}`))).text).toContain('Thank you, Chiamaka!');
    await a.patch(W(`/product-reviews/${id}`)).send({ status: 'hidden' });
    pp = (await pub.get(S(`/p/${guide.id}`))).text;
    expect(pp).not.toContain('Very helpful');
    expect(pp).not.toContain('aggregateRating');
    // The buyer editing it doesn't bring it back.
    await review(first.o.token, { productId: guide.id, rating: 5, body: 'Back again' });
    expect((await db('product_reviews').where({ public_id: id }).first()).status).toBe('hidden');

    // Approve first: new reviews wait.
    await a.put(W('/commerce/settings')).send({ productReviews: { approve: true } });
    const second = await order('Tunde');
    await pub.post(`/pay/demo/${second.ref}`).type('form').send({ action: 'pay' });
    r = await review(second.o.token, { productId: guide.id, rating: 2, body: 'Late' });
    expect(r.headers.location).toContain('reviewed=pending');
    expect((await pub.get(S(`/p/${guide.id}`))).text).not.toContain('Late');
    list = await a.get(W('/product-reviews?status=pending'));
    expect(list.body.reviews).toHaveLength(1);
    expect(list.body.reviews[0].name).toBe('Tunde');
    await a.patch(W(`/product-reviews/${list.body.reviews[0].id}`)).send({ status: 'published' });
    expect((await pub.get(S(`/p/${guide.id}`))).text).toContain('Late');

    // Switched off: no form, no section.
    await a
      .put(W('/commerce/settings'))
      .send({ productReviews: { enabled: false, approve: false } });
    expect((await pub.get(`/o/${second.o.token}`)).text).not.toContain('Rate what you bought');
    expect((await pub.get(S(`/p/${guide.id}`))).text).not.toContain('id="reviews"');
    await a.put(W('/commerce/settings')).send({ productReviews: { enabled: true } });

    // Another business can't see or change them.
    const stranger = await makeUser({ name: 'Nosy Shop', plan: 'growth' });
    const sa = await loginAs(stranger);
    const theirs = await sa.get(`/api/w/${stranger.ws.public_id}/product-reviews`);
    expect(theirs.body.reviews).toHaveLength(0);
    const poke = await sa
      .patch(`/api/w/${stranger.ws.public_id}/product-reviews/${id}`)
      .send({ status: 'published' });
    expect(poke.status).toBe(404);
    rows = await db('product_reviews').where({ public_id: id }).first();
    expect(rows.status).toBe('hidden');
  });

  it('leaves other businesses untouched: stock limits, shop listing, store settings', async () => {
    const other = await makeUser({ name: 'Mama Put Kitchen', plan: 'growth' });
    await db('workspaces').where({ id: other.ws.id }).update({ industry: 'restaurant' });
    const b = await loginAs(other);
    const OW = (p) => `/api/w/${other.ws.public_id}${p}`;
    // An existing kind of digital product that tracks stock keeps its limit.
    const seats = await b.post(OW('/products')).send({
      name: 'Cooking class seat',
      price: 1000000,
      kind: 'digital',
      trackStock: true,
      stock: 1,
    });
    expect(seats.status, JSON.stringify(seats.body)).toBe(201);
    const cart = (await pub.post(`/s/${other.ws.slug}/api/cart`)).body.token;
    const add = await pub
      .post(`/s/${other.ws.slug}/api/cart/${cart}/items`)
      .send({ productId: seats.body.product.id, qty: 2 });
    expect(add.body.error?.code).toBe('OUT_OF_STOCK');
    // Its shop isn't affected by the bookstore's store setup: every active product shows.
    const shop = await pub.get(`/s/${other.ws.slug}`);
    expect(shop.text).toContain('Cooking class seat');
    expect(shop.text).not.toContain('Page Turners');
    expect(shop.text).not.toContain('Stories for every reader');
    expect((await b.get(OW('/commerce/storefront'))).body.store).toMatchObject({
      setup: false,
      waiting: 0,
    });
    // And the bookstore's routes can't touch it.
    expect(
      (await a.post(`/api/w/${other.ws.public_id}/commerce/storefront/sync`)).status,
    ).toBeGreaterThanOrEqual(403);
  });

  it('has the new industries and countries', async () => {
    const meta = (await a.get('/api/workspaces/meta')).body;
    expect(meta.industries).toEqual(expect.arrayContaining(['bookstore', 'home_care']));
    expect(meta.industryLabels.home_care).toBe('Home care & elderly care');
    expect(meta.countries.map((c) => c.code)).toEqual(
      expect.arrayContaining(['DE', 'IN', 'BR', 'AE', 'CM']),
    );
  });
});
