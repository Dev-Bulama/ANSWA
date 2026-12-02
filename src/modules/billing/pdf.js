/** Invoice / receipt PDF with the seller's and the customer's tax details (pdfkit). */
import PDFDocument from 'pdfkit';
import { formatMoney } from '../../lib/money.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');

export async function invoicePdf(invoice) {
  const seller = json(invoice.seller) ?? {};
  const customer = json(invoice.customer) ?? {};
  const lines = json(invoice.lines) ?? [];
  const cur = invoice.currency;
  const paid = invoice.status === 'paid';
  const doc = new PDFDocument({
    size: 'A4',
    margin: 50,
    info: { Title: `Invoice ${invoice.number}`, Author: seller.brand ?? seller.name ?? '' },
  });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((r) => doc.on('end', r));

  doc
    .fontSize(20)
    .fillColor('#111827')
    .text(seller.brand || seller.name || 'Invoice');
  doc
    .moveDown(0.2)
    .fontSize(10)
    .fillColor('#6b7280')
    .text(paid ? 'RECEIPT' : 'INVOICE');
  doc.moveDown();

  const top = doc.y;
  doc.fontSize(10).fillColor('#111827');
  doc.text(`Invoice ${invoice.number}`, 50, top);
  doc.text(`Date: ${day(invoice.created_at)}`);
  if (invoice.period_start)
    doc.text(`Period: ${day(invoice.period_start)} – ${day(invoice.period_end)}`);
  doc.text(paid ? `Paid: ${day(invoice.paid_at)}` : `Due: ${day(invoice.due_at)}`);

  doc.text('From', 320, top, { width: 225 });
  doc.fillColor('#374151');
  for (const l of [
    seller.name,
    seller.address,
    seller.email,
    seller.taxId && `${seller.taxName ?? 'Tax'} ID: ${seller.taxId}`,
  ].filter(Boolean))
    doc.text(l, { width: 225 });
  doc.moveDown();
  doc.fillColor('#111827').text('Bill to', { width: 225 });
  doc.fillColor('#374151');
  for (const l of [
    customer.name,
    customer.address,
    customer.email,
    customer.taxId && `Tax ID: ${customer.taxId}`,
  ].filter(Boolean))
    doc.text(l, { width: 225 });

  doc.moveDown(2);
  let y = Math.max(doc.y, top + 150);
  const row = (a, b, c, d, opts = {}) => {
    doc
      .fontSize(10)
      .fillColor(opts.color ?? '#111827')
      .font(opts.bold ? 'Helvetica-Bold' : 'Helvetica');
    doc.text(a, 50, y, { width: 270 });
    doc.text(b, 330, y, { width: 50, align: 'right' });
    doc.text(c, 385, y, { width: 75, align: 'right' });
    doc.text(d, 465, y, { width: 80, align: 'right' });
    y = Math.max(doc.y, y + 14) + 6;
  };
  row('Description', 'Qty', 'Unit', 'Amount', { color: '#6b7280', bold: true });
  doc
    .moveTo(50, y - 3)
    .lineTo(545, y - 3)
    .strokeColor('#e5e7eb')
    .stroke();
  for (const l of lines)
    row(
      l.description,
      String(l.quantity ?? 1),
      formatMoney(l.unitAmount ?? l.amount, cur),
      formatMoney(l.amount, cur),
    );
  doc.moveTo(50, y).lineTo(545, y).strokeColor('#e5e7eb').stroke();
  y += 8;
  const total = (label, v, bold) => {
    doc
      .fontSize(10)
      .font(bold ? 'Helvetica-Bold' : 'Helvetica')
      .fillColor('#111827');
    doc.text(label, 330, y, { width: 130, align: 'right' });
    doc.text(v, 465, y, { width: 80, align: 'right' });
    y += 16;
  };
  total('Subtotal', formatMoney(invoice.subtotal, cur));
  if (Number(invoice.discount)) total('Discount', `-${formatMoney(invoice.discount, cur)}`);
  if (Number(invoice.tax))
    total(`${seller.taxName ?? 'Tax'} (${seller.taxRate}%)`, formatMoney(invoice.tax, cur));
  total('Total', formatMoney(invoice.total, cur), true);
  if (paid) total('Paid', formatMoney(invoice.amount_paid, cur));
  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor('#6b7280')
    .text(
      paid
        ? 'Thank you for your payment.'
        : 'Pay online with the link in your email or from Billing in your dashboard.',
      50,
      y + 20,
      { width: 495 },
    );
  doc.end();
  await done;
  return Buffer.concat(chunks);
}
