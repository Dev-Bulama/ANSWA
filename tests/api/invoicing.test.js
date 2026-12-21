/**
 * Quotes and invoices (D-179): totals, a quote the customer signs and accepts on /d/:token,
 * turned into an invoice that is paid online (demo gateway), manual payments, PDFs, reminders,
 * and edits voiding a signature.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import sharp from 'sharp';
import { makeUser, loginAs, getApp, db } from '../helpers/index.js';
import { totalsOf, signedHash, tick } from '../../src/modules/invoicing/service.js';

async function signaturePng() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="560" height="160"><path d="M20 120 C 120 20, 200 160, 320 60 S 480 140, 540 40" stroke="#111" stroke-width="4" fill="none"/></svg>`;
  const buf = await sharp(Buffer.from(svg)).png().toBuffer();
  return `data:image/png;base64,${buf.toString('base64')}`;
}

describe('quotes and invoices', () => {
  let owner;
  let a;
  let pub;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;

  beforeAll(async () => {
    owner = await makeUser({ name: 'Invoice Owner', plan: 'pro' });
    a = await loginAs(owner);
    pub = request(await getApp());
  });

  it('computes totals with per-line tax and a discount', () => {
    expect(
      totalsOf(
        [
          { qty: 2, unitPrice: 500000, taxRate: 7.5 },
          { qty: 1, unitPrice: 250000 },
        ],
        50000,
      ),
    ).toEqual({ subtotal: 1250000, discount: 50000, tax: 75000, total: 1275000 });
  });

  it('runs a quote → signed acceptance → invoice → online payment', async () => {
    const created = await a.post(W('/documents')).send({
      kind: 'quote',
      currency: 'NGN',
      title: 'Kitchen cabinets',
      customer: { name: 'Bola Ade', email: 'bola@example.com', phone: '08031112222' },
      lines: [
        { name: 'Cabinet set', qty: 1, unitPrice: 85000000, taxRate: 7.5 },
        { name: 'Installation', qty: 1, unitPrice: 15000000 },
      ],
    });
    expect(created.status).toBe(201);
    const q = created.body.document;
    expect(q).toMatchObject({
      number: 'Q-0001',
      status: 'draft',
      total: 106375000,
      requireSignature: true,
    });
    expect(q.contactId).toBeTruthy();
    const token = q.url.split('/d/')[1];

    // Drafts aren't public.
    expect((await pub.get(`/d/${token}`)).status).toBe(404);
    const sent = await a.post(W(`/documents/${q.id}/send`)).send({ chat: false });
    expect(sent.status).toBe(200);
    expect(sent.body.sent.email).toBe(true);
    expect(sent.body.document.status).toBe('sent');

    const page = await pub.get(`/d/${token}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Accept this quote');
    expect((await a.get(W(`/documents/${q.id}`))).body.document.status).toBe('viewed');

    // A quote that needs a signature can't be accepted without one.
    const noSig = await pub.post(`/d/${token}/accept`).send({ name: 'Bola Ade', agree: true });
    expect(noSig.status).toBe(422);
    const ok = await pub
      .post(`/d/${token}/accept`)
      .send({ name: 'Bola Ade', agree: true, signature: await signaturePng() });
    expect(ok.status).toBe(200);
    const accepted = (await a.get(W(`/documents/${q.id}`))).body.document;
    expect(accepted).toMatchObject({
      status: 'accepted',
      signerName: 'Bola Ade',
      signatureValid: true,
    });
    const row = await db('sales_documents').where({ public_id: q.id }).first();
    expect(row.signed_hash).toBe(signedHash(row));
    expect(row.signature_file_id).toBeTruthy();

    // An accepted quote is locked; it becomes an invoice.
    expect((await a.patch(W(`/documents/${q.id}`)).send({ title: 'x' })).status).toBe(409);
    const conv = await a.post(W(`/documents/${q.id}/convert`));
    expect(conv.status).toBe(201);
    const inv = conv.body.document;
    expect(inv).toMatchObject({
      kind: 'invoice',
      number: 'INV-0001',
      total: 106375000,
      convertedFrom: { id: q.id, number: 'Q-0001' },
    });
    expect(inv.customer.email).toBe('bola@example.com');

    const pdf = await a.get(W(`/documents/${q.id}/pdf`));
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toMatch(/pdf/);
    expect(pdf.body.subarray(0, 4).toString()).toBe('%PDF');

    // Pay the invoice online (demo gateway in tests).
    await a.post(W(`/documents/${inv.id}/mark-sent`));
    const invToken = inv.url.split('/d/')[1];
    const pay = await pub.post(`/d/${invToken}/pay`);
    expect(pay.status).toBe(303);
    const ref = decodeURIComponent(pay.headers.location.split('/pay/demo/')[1]);
    const done = await pub
      .post(`/pay/demo/${encodeURIComponent(ref)}`)
      .type('form')
      .send({ action: 'pay' });
    expect(done.headers.location).toContain(`/d/${invToken}`);
    const paid = (await a.get(W(`/documents/${inv.id}`))).body;
    expect(paid.document).toMatchObject({ status: 'paid', balance: 0 });
    expect(paid.payments[0]).toMatchObject({ status: 'succeeded', amount: 106375000 });
    const contact = await db('contacts').where({ id: row.contact_id }).first();
    expect(contact.lifecycle).toBe('customer');
  });

  it('records part-payments, reminds about overdue invoices and voids signatures on edit', async () => {
    const inv = (
      await a.post(W('/documents')).send({
        kind: 'invoice',
        customer: { name: 'Chidi', email: 'chidi@example.com' },
        lines: [{ name: 'Logo design', qty: 1, unitPrice: 5000000 }],
        requireSignature: true,
      })
    ).body.document;
    await a.post(W(`/documents/${inv.id}/send`)).send({ chat: false });
    const token = inv.url.split('/d/')[1];
    // Must sign before paying.
    const early = await pub.post(`/d/${token}/pay`);
    expect(decodeURIComponent(early.headers.location)).toContain('sign the invoice');
    expect(
      (
        await pub
          .post(`/d/${token}/sign`)
          .send({ name: 'Chidi Obi', agree: true, signature: await signaturePng() })
      ).status,
    ).toBe(200);
    // Editing a signed document asks for a new signature.
    const edited = await a.patch(W(`/documents/${inv.id}`)).send({
      lines: [{ name: 'Logo design', qty: 1, unitPrice: 6000000 }],
    });
    expect(edited.body.document).toMatchObject({ total: 6000000, signedAt: null });

    const part = await a
      .post(W(`/documents/${inv.id}/payment`))
      .send({ amount: 2000000, note: 'Cash' });
    expect(part.body.document).toMatchObject({ amountPaid: 2000000, balance: 4000000 });

    await db('sales_documents').where({ public_id: inv.id }).update({ due_date: '2020-01-01' });
    const list = await a.get(W('/documents?status=overdue'));
    expect(list.body.documents.map((d) => d.id)).toContain(inv.id);
    expect(list.body.stats.NGN.overdue).toBe(4000000);
    await tick();
    const row = await db('sales_documents').where({ public_id: inv.id }).first();
    expect(row.reminders_sent).toBe(1);

    const rest = await a.post(W(`/documents/${inv.id}/payment`)).send({ amount: 4000000 });
    expect(rest.body.document.status).toBe('paid');
    expect((await a.post(W(`/documents/${inv.id}/void`))).status).toBe(409);
  });
});
