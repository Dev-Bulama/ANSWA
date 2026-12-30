/**
 * Kitchen printers (D-222): Star CloudPRNT and Epson Server Direct Print fetch tickets from /print.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, getApp, db } from '../helpers/index.js';
import { ascii, parseEpsonResponse, ticketText } from '../../src/modules/commerce/printers.js';

describe('kitchen printers', () => {
  let owner;
  let a;
  let pub;
  let W;
  let S;
  let dish;
  let star;
  let epson;
  beforeAll(async () => {
    owner = await makeUser({ name: 'Suya Spot', plan: 'growth' });
    await db('workspaces').where({ id: owner.ws.id }).update({ industry: 'restaurant' });
    a = await loginAs(owner);
    pub = request(await getApp());
    W = (p) => `/api/w/${owner.ws.public_id}${p}`;
    S = (p) => `/s/${owner.ws.slug}${p}`;
    dish = (await a.post(W('/products')).send({ name: 'Beef suya (large)', price: 250000 })).body
      .product;
    await a.put(W('/commerce/settings')).send({
      pickup: { enabled: true },
      payOnDelivery: true,
      kitchen: { dineIn: { enabled: true, tables: 4 } },
    });
  });

  async function order(extra = {}) {
    const token = (await pub.post(S('/api/cart'))).body.token;
    await pub.post(S(`/api/cart/${token}/items`)).send({ productId: dish.id, qty: 2 });
    const out = await pub.post(S(`/api/cart/${token}/checkout`)).send({
      name: 'Chidi Okafor',
      phone: '08035556666',
      fulfilment: 'table',
      table: '3',
      note: 'Extra pepper – no onions',
      payOnDelivery: true,
      ...extra,
    });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    return db('orders').where({ workspace_id: owner.ws.id }).orderBy('id', 'desc').first();
  }
  const path = (p) => new URL(p.url).pathname;
  // Orders queue their ticket from an event listener, just after the order is saved.
  const settle = () => new Promise((r) => setTimeout(r, 300));

  it('formats a plain-text ticket that fits the paper', () => {
    const text = ticketText({
      ws: { name: 'Suya Spot', timezone: 'Africa/Lagos' },
      order: {
        number: 1001,
        fulfilment: 'table',
        table_label: '3',
        created_at: new Date('2027-01-04T18:30:00Z'),
        note: 'Extra pepper – no onions',
        customer_name: 'Chidi',
        payment_status: 'pay_on_delivery',
        total: 500000,
        currency: 'NGN',
      },
      items: [{ qty: 2, name: 'Beef suya (large) with a very long name that has to wrap nicely' }],
      width: 32,
    });
    expect(text).toContain('ORDER #1001');
    expect(text).toContain('TABLE 3');
    expect(text).toContain('NOTE: Extra pepper - no onions');
    expect(text).toMatch(/COLLECT N5,000/);
    for (const line of text.split('\n')) expect(line.length).toBeLessThanOrEqual(32);
    expect(ascii('₦1,000 × 2 “ok”')).toBe('N1,000 x 2 "ok"');
  });

  it('adds printers and gives each its own address', async () => {
    const r = await a.post(W('/commerce/printers')).send({ name: 'Grill', kind: 'star' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    star = r.body.printer;
    expect(star.url).toMatch(/\/print\/star\/[\w-]{20,}$/);
    expect(star.online).toBe(false);
    epson = (await a.post(W('/commerce/printers')).send({ name: 'Bar', kind: 'epson', width: 42 }))
      .body.printer;
    expect((await a.get(W('/commerce/printers'))).body.printers).toHaveLength(2);
    expect((await pub.post('/print/star/not-a-real-token').send({})).status).toBe(404);
    expect((await pub.post(path(epson).replace('/epson/', '/star/')).send({})).status).toBe(404);
  });

  it('prints new kitchen orders on a Star printer (CloudPRNT)', async () => {
    const poll0 = await pub.post(path(star)).send({ statusCode: '200 OK', printerMAC: 'x' });
    expect(poll0.body).toEqual({ jobReady: false });
    const o = await order();
    await settle();
    const poll = await pub.post(path(star)).send({ statusCode: '200 OK' });
    expect(poll.body).toMatchObject({ jobReady: true, mediaTypes: ['text/plain'] });
    const job = await pub.get(`${path(star)}?type=text/plain&token=${poll.body.jobToken}`);
    expect(job.status).toBe(200);
    expect(job.headers['content-type']).toMatch(/text\/plain/);
    expect(job.text).toContain(`ORDER #${o.number}`);
    expect(job.text).toContain('2 x Beef suya (large)');
    expect(job.text).toContain('TABLE 3');
    const done = await pub.delete(
      `${path(star)}?code=${encodeURIComponent('200 OK')}&token=${poll.body.jobToken}`,
    );
    expect(done.status).toBe(200);
    expect((await pub.post(path(star)).send({})).body.jobReady).toBe(false);
    const row = await db('print_jobs')
      .where({ id: Number(poll.body.jobToken) })
      .first();
    expect(row.status).toBe('printed');
    expect((await a.get(W('/commerce/printers'))).body.printers[0].online).toBe(true);

    // A failed print goes back in the queue.
    await a.post(W(`/orders/${o.public_id}/print`)).send({});
    const p2 = await pub.post(path(star)).send({});
    await pub.get(`${path(star)}?type=text/plain&token=${p2.body.jobToken}`);
    await pub.delete(
      `${path(star)}?code=${encodeURIComponent('520 Paper out')}&token=${p2.body.jobToken}`,
    );
    const again = await pub.post(path(star)).send({});
    expect(again.body).toMatchObject({ jobReady: true, jobToken: p2.body.jobToken });
    const copy = await pub.get(`${path(star)}?type=text/plain&token=${again.body.jobToken}`);
    expect(copy.text).toContain('(COPY)');
    await pub.delete(`${path(star)}?code=200%20OK&token=${again.body.jobToken}`);
  });

  it('prints on an Epson printer (Server Direct Print) and reads its answer', async () => {
    const get = await pub
      .post(path(epson))
      .type('form')
      .send({ ConnectionType: 'GetRequest', ID: 'TM-m30', Name: 'Bar printer' });
    expect(get.status).toBe(200);
    expect(get.headers['content-type']).toMatch(/text\/xml/);
    expect(get.text).toContain('<PrintRequestInfo Version="2.00">');
    expect(get.text).toContain('<cut type="feed"/>');
    expect(get.text).toContain('TABLE 3');
    expect(get.text).toContain('Extra pepper - no onions');
    const jobId = get.text.match(/<printjobid>(\d+)<\/printjobid>/)[1];
    const file = `<?xml version="1.0"?><PrintResponseInfo Version="2.00"><ePOSPrint><Parameter><devid>local_printer</devid><printjobid>${jobId}</printjobid></Parameter><PrintResponse><response success="true" code="" status="251658262" battery="0"/></PrintResponse></ePOSPrint></PrintResponseInfo>`;
    expect(parseEpsonResponse(file)).toEqual([{ jobId, ok: true, code: '' }]);
    const set = await pub
      .post(path(epson))
      .type('form')
      .send({ ConnectionType: 'SetResponse', ID: 'TM-m30', ResponseFile: file });
    expect(set.status).toBe(200);
    expect(
      (
        await db('print_jobs')
          .where({ id: Number(jobId) })
          .first()
      ).status,
    ).toBe('printed');
    // "Print" on the Kitchen screen went to every printer: the copy comes next.
    const copy = await pub.post(path(epson)).type('form').send({ ConnectionType: 'GetRequest' });
    expect(copy.text).toContain('(COPY)');
    const copyId = copy.text.match(/<printjobid>(\d+)<\/printjobid>/)[1];
    await pub
      .post(path(epson))
      .type('form')
      .send({ ConnectionType: 'SetResponse', ResponseFile: file.replace(jobId, copyId) });
    const idle = await pub.post(path(epson)).type('form').send({ ConnectionType: 'GetRequest' });
    expect(idle.text).toBe('');
  });

  it('prints a test page, skips unpaid online orders, and stops when switched off', async () => {
    await a.post(W(`/commerce/printers/${star.id}/test`)).send({});
    const t = await pub.post(path(star)).send({});
    const page = await pub.get(`${path(star)}?type=text/plain&token=${t.body.jobToken}`);
    expect(page.text).toContain('TEST PRINT');
    await pub.delete(`${path(star)}?code=200%20OK&token=${t.body.jobToken}`);

    await order({ payOnDelivery: false }); // waiting for online payment: not cooked yet
    await settle();
    expect((await pub.post(path(star)).send({})).body.jobReady).toBe(false);

    await a.patch(W(`/commerce/printers/${star.id}`)).send({ active: false });
    await order();
    await settle();
    expect((await pub.post(path(star)).send({})).body.jobReady).toBe(false);
    expect((await a.delete(W(`/commerce/printers/${star.id}`))).status).toBe(200);
    expect((await pub.post(path(star)).send({})).status).toBe(404);
  });
});
