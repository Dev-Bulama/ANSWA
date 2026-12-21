/**
 * Quotes and invoices API (D-179), on the tenant router:
 *   GET    /documents                 list (+ outstanding/overdue/paid per currency)
 *   POST   /documents                 create a draft
 *   GET    /documents/:docId          detail
 *   PATCH  /documents/:docId          edit (a signed document needs signing again)
 *   DELETE /documents/:docId          delete a draft
 *   POST   /documents/:docId/send     email + chat; { email, chat }
 *   POST   /documents/:docId/mark-sent
 *   POST   /documents/:docId/void
 *   POST   /documents/:docId/payment  record a payment received outside (cash, POS…)
 *   POST   /documents/:docId/convert  quote → draft invoice
 *   GET    /documents/:docId/pdf
 *   GET|PUT /invoicing/settings       default terms, reminders
 */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { audit } from '../../lib/audit.js';
import * as svc from './service.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const DP = z.object({ ws: ULID, docId: ULID });
const date = z.union([
  z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A date like 2027-01-31'),
  z.literal(''),
  z.null(),
]);
const line = z.object({
  name: z.string().trim().min(1, 'Name the item').max(200),
  description: z.string().trim().max(500).optional(),
  qty: z.number().positive().max(1_000_000),
  unitPrice: z.number().int().min(0).max(1e13),
  taxRate: z.number().min(0).max(100).optional(),
});
const customer = z.object({
  contactId: ULID.optional(),
  name: z.string().trim().max(160).optional(),
  email: z.union([z.string().trim().email(), z.literal('')]).optional(),
  phone: z.string().trim().max(32).optional(),
  address: z.string().trim().max(500).optional(),
});
const docBody = z.object({
  customer: customer.optional(),
  currency: z
    .string()
    .regex(/^[A-Za-z]{3}$/)
    .optional(),
  title: z.string().trim().max(160).optional(),
  lines: z.array(line).max(200).optional(),
  discount: z.number().int().min(0).optional(),
  notes: z.string().trim().max(2000).optional(),
  terms: z.string().trim().max(4000).optional(),
  issueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  dueDate: date.optional(),
  validUntil: date.optional(),
  requireSignature: z.boolean().optional(),
});
const clean = (b) => {
  if (b.customer?.email === '') b.customer.email = null;
  return b;
};

export function registerInvoicingRoutes(r) {
  r.get(
    '/documents',
    requirePermission('workspace.read'),
    validate({
      params: WS,
      query: z.object({
        kind: z.enum(['quote', 'invoice']).optional(),
        status: z
          .enum([
            'draft',
            'sent',
            'viewed',
            'accepted',
            'declined',
            'paid',
            'void',
            'expired',
            'overdue',
            'unpaid',
          ])
          .optional(),
        q: z.string().trim().max(100).optional(),
      }),
    }),
    async (req, res) => res.json(await svc.listDocuments(req.ctx.workspace, req.valid.query)),
  );
  r.post(
    '/documents',
    requirePermission('commerce.manage'),
    validate({ params: WS, body: docBody.extend({ kind: z.enum(['quote', 'invoice']) }) }),
    async (req, res) => {
      const d = await svc.createDocument(req.ctx.workspace, clean(req.valid.body), {
        userId: req.ctx.user?.id ?? null,
      });
      await audit(req, `documents.${d.kind}.create`, {
        targetType: 'sales_document',
        targetId: d.public_id,
      });
      res.status(201).json({ document: await svc.documentDetail(d) });
    },
  );
  r.get(
    '/documents/:docId',
    requirePermission('workspace.read'),
    validate({ params: DP }),
    async (req, res) => {
      const d = await svc.getDocument(req.ctx.workspace, req.valid.params.docId);
      const payments = await db('payments')
        .where({ document_id: d.id })
        .orderBy('id', 'desc')
        .select('public_id', 'provider', 'method', 'amount', 'currency', 'status', 'created_at');
      res.json({
        document: await svc.documentDetail(d),
        payments: payments.map((p) => ({
          id: p.public_id,
          provider: p.method === 'transfer' ? 'transfer' : p.provider,
          amount: Number(p.amount),
          currency: p.currency,
          status: p.status,
          createdAt: p.created_at,
        })),
      });
    },
  );
  r.patch(
    '/documents/:docId',
    requirePermission('commerce.manage'),
    validate({ params: DP, body: docBody }),
    async (req, res) => {
      const d = await svc.getDocument(req.ctx.workspace, req.valid.params.docId);
      const out = await svc.updateDocument(req.ctx.workspace, d, clean(req.valid.body));
      res.json({ document: await svc.documentDetail(out) });
    },
  );
  r.delete(
    '/documents/:docId',
    requirePermission('commerce.manage'),
    validate({ params: DP }),
    async (req, res) => {
      const d = await svc.getDocument(req.ctx.workspace, req.valid.params.docId);
      await svc.deleteDocument(d);
      res.status(204).end();
    },
  );
  r.post(
    '/documents/:docId/send',
    requirePermission('commerce.manage'),
    validate({
      params: DP,
      body: z
        .object({ email: z.boolean().default(true), chat: z.boolean().default(true) })
        .prefault({}),
    }),
    async (req, res) => {
      const d = await svc.getDocument(req.ctx.workspace, req.valid.params.docId);
      const out = await svc.sendDocument(req.ctx.workspace, d, req.valid.body);
      await audit(req, `documents.${d.kind}.send`, {
        targetType: 'sales_document',
        targetId: d.public_id,
      });
      res.json({ sent: out.sent, document: await svc.documentDetail(out.document) });
    },
  );
  for (const [path, fn] of [
    ['mark-sent', (ws, d) => svc.markSent(d)],
    ['void', (ws, d) => svc.voidDocument(d)],
  ])
    r.post(
      `/documents/:docId/${path}`,
      requirePermission('commerce.manage'),
      validate({ params: DP }),
      async (req, res) => {
        const d = await svc.getDocument(req.ctx.workspace, req.valid.params.docId);
        res.json({ document: await svc.documentDetail(await fn(req.ctx.workspace, d)) });
      },
    );
  r.post(
    '/documents/:docId/payment',
    requirePermission('commerce.manage'),
    validate({
      params: DP,
      body: z.object({
        amount: z.number().int().positive(),
        note: z.string().trim().max(200).optional(),
      }),
    }),
    async (req, res) => {
      const d = await svc.getDocument(req.ctx.workspace, req.valid.params.docId);
      const out = await svc.recordPayment(req.ctx.workspace, d, req.valid.body);
      await audit(req, 'documents.invoice.payment', {
        targetType: 'sales_document',
        targetId: d.public_id,
      });
      res.json({ document: await svc.documentDetail(out) });
    },
  );
  r.post(
    '/documents/:docId/convert',
    requirePermission('commerce.manage'),
    validate({ params: DP }),
    async (req, res) => {
      const d = await svc.getDocument(req.ctx.workspace, req.valid.params.docId);
      const inv = await svc.convertToInvoice(req.ctx.workspace, d, {
        userId: req.ctx.user?.id ?? null,
      });
      res.status(201).json({ document: await svc.documentDetail(inv) });
    },
  );
  r.get(
    '/documents/:docId/pdf',
    requirePermission('workspace.read'),
    validate({ params: DP }),
    async (req, res) => {
      const d = await svc.getDocument(req.ctx.workspace, req.valid.params.docId);
      const pdf = await svc.documentPdf(d);
      res
        .type('application/pdf')
        .set('content-disposition', `inline; filename="${svc.docNumber(d)}.pdf"`)
        .send(pdf);
    },
  );
  r.get('/invoicing/settings', requirePermission('workspace.read'), async (req, res) =>
    res.json({ settings: svc.invoicingSettings(req.ctx.workspace) }),
  );
  r.put(
    '/invoicing/settings',
    requirePermission('settings.manage'),
    validate({
      params: WS,
      body: z.object({
        defaultTerms: z.string().trim().max(4000).optional(),
        reminders: z.boolean().optional(),
      }),
    }),
    async (req, res) =>
      res.json({ settings: await svc.saveInvoicingSettings(req.ctx.workspace, req.valid.body) }),
  );
}
