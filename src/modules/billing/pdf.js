/**
 * Invoice / receipt PDF for platform invoices, branded from platform settings: logo (Admin →
 * Settings → Branding), primary colour, legal entity, address, support email, website (D-139).
 */
import { env } from '../../config/env.js';
import { db } from '../../db/knex.js';
import { brandedPdf, logoFromUrl, PILL, pdfDay as day } from '../../lib/brandedPdf.js';
import { formatMoney } from '../../lib/money.js';
import { getSetting } from '../platform/settings.service.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

async function paymentNote(invoice) {
  if (!invoice.id) return null;
  const p = await db('billing_payments')
    .where({ invoice_id: invoice.id, status: 'succeeded' })
    .orderBy('id', 'desc')
    .first()
    .catch(() => null);
  if (!p) return null;
  const raw = json(p.raw) ?? {};
  const via =
    raw.label ??
    (p.method === 'transfer'
      ? 'bank transfer'
      : p.gateway === 'demo'
        ? 'card'
        : `${p.gateway[0].toUpperCase()}${p.gateway.slice(1)}`);
  return `Paid by ${via} · reference ${p.reference}`;
}

export async function invoicePdf(invoice) {
  const seller = json(invoice.seller) ?? {};
  const customer = json(invoice.customer) ?? {};
  const lines = json(invoice.lines) ?? [];
  const money = (v) => formatMoney(v, invoice.currency);
  const paid = invoice.status === 'paid';
  const overdue =
    invoice.status === 'open' && invoice.due_at && new Date(invoice.due_at) < new Date();
  const brand = await getSetting('branding').catch(() => ({}));
  const [logo, paidVia] = await Promise.all([
    logoFromUrl(brand?.logoUrl),
    paid ? paymentNote(invoice) : null,
  ]);
  const brandName = seller.brand || brand?.name || seller.name || '';
  const site = env.APP_URL.replace(/\/+$/, '');
  const pill = paid
    ? PILL.paid
    : overdue
      ? PILL.overdue
      : invoice.status === 'open'
        ? PILL.due
        : PILL.grey(String(invoice.status).toUpperCase());
  const payLink =
    invoice.status === 'open' && invoice.pay_token
      ? `${site}/billing/invoice/${invoice.pay_token}`
      : null;

  return brandedPdf({
    brand: { name: brandName, color: brand?.primaryColor, logo },
    title: paid ? 'Receipt' : 'Invoice',
    number: invoice.number,
    pill,
    parties: [
      {
        title: 'Billed to',
        rows: [
          customer.name,
          customer.contact !== customer.name && customer.contact,
          customer.address,
          customer.email,
          customer.taxId && `Tax ID: ${customer.taxId}`,
        ],
      },
      {
        title: 'From',
        rows: [
          seller.name || brandName,
          seller.address,
          seller.email,
          seller.taxId && `${seller.taxName ?? 'Tax'} ID: ${seller.taxId}`,
        ],
      },
    ],
    details: [
      ['Invoice no.', invoice.number],
      ['Issued', day(invoice.created_at)],
      invoice.period_start && [
        'Period',
        `${day(invoice.period_start)} – ${day(invoice.period_end)}`,
      ],
      paid ? ['Paid on', day(invoice.paid_at)] : invoice.due_at && ['Due', day(invoice.due_at)],
    ].filter(Boolean),
    summary: {
      label: paid ? 'Amount paid' : 'Amount due',
      amount: money(paid ? invoice.amount_paid || invoice.total : invoice.total),
      sub: paid
        ? `Paid on ${day(invoice.paid_at)}`
        : invoice.due_at
          ? `Due by ${day(invoice.due_at)}`
          : '',
    },
    lines: lines.map((l) => ({
      description: l.description,
      qty: String(l.quantity ?? 1),
      unit: money(l.unitAmount ?? l.amount),
      amount: money(l.amount),
    })),
    totals: [
      { label: 'Subtotal', value: money(invoice.subtotal) },
      Number(invoice.discount) && { label: 'Discount', value: `-${money(invoice.discount)}` },
      Number(invoice.tax) && {
        label: `${seller.taxName ?? 'Tax'} (${seller.taxRate}%)`,
        value: money(invoice.tax),
      },
      { label: 'Total', value: money(invoice.total), total: true },
      paid
        ? {
            label: 'Amount paid',
            value: money(invoice.amount_paid || invoice.total),
            color: '#047857',
          }
        : {
            label: 'Balance due',
            value: money(Number(invoice.total) - Number(invoice.amount_paid ?? 0)),
          },
    ].filter(Boolean),
    note: paid
      ? { title: 'Thank you for your payment.', text: paidVia }
      : payLink
        ? { title: 'How to pay', text: 'Pay online by card or bank transfer:', link: payLink }
        : null,
    footer: [brandName, seller.address, seller.email, site.replace(/^https?:\/\//, '')]
      .filter(Boolean)
      .join('  ·  '),
  });
}
