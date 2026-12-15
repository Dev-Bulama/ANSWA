/** Chat forms API (D-143): /api/w/:ws/forms and the inbox "Send form" action. */
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { audit } from '../../lib/audit.js';
import { sent } from '../ai/actions.routes.js';
import {
  FIELD_TYPES,
  PURPOSES,
  createForm,
  deleteForm,
  listForms,
  listSubmissions,
  sendFormFromInbox,
  updateForm,
} from './service.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const FP = z.object({ ws: ULID, formId: ULID });
const READ = requirePermission('inbox.read');
const MANAGE = requirePermission('channels.manage');

const field = z.object({
  key: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lowercase letters, numbers and _ (e.g. full_name)'),
  label: z.string().trim().min(1).max(30),
  type: z.enum(FIELD_TYPES).default('text'),
  required: z.boolean().default(false),
  options: z.array(z.string().trim().min(1).max(30)).max(20).optional(),
});
const body = z.object({
  title: z.string().trim().min(2).max(30),
  intro: z.string().trim().max(500).nullish(),
  button: z.string().trim().max(30).nullish(),
  purpose: z.enum(PURPOSES).default('LEAD_GENERATION'),
  fields: z.array(field).min(1).max(10),
  keywords: z.array(z.string().max(40)).max(20).default([]),
  thanks: z.string().trim().max(500).nullish(),
  notify: z.boolean().default(true),
  tag: z.string().trim().max(48).nullish(),
  enabled: z.boolean().default(true),
});

export function registerFormRoutes(r) {
  r.get('/forms', READ, validate({ params: WS }), async (req, res) => {
    res.json({ forms: await listForms(req.ctx.workspace) });
  });

  r.post('/forms', MANAGE, validate({ params: WS, body }), async (req, res) => {
    const form = await createForm(req.ctx.workspace, req.valid.body);
    await audit(req, 'form.create', { targetType: 'chat_form', targetId: form.id });
    res.status(201).json({ form });
  });

  r.patch(
    '/forms/:formId',
    MANAGE,
    validate({ params: FP, body: body.partial() }),
    async (req, res) => {
      const form = await updateForm(
        req.ctx.workspace,
        req.valid.params.formId,
        sent(req.valid.body, req.body),
      );
      await audit(req, 'form.update', { targetType: 'chat_form', targetId: form.id });
      res.json({ form });
    },
  );

  r.delete('/forms/:formId', MANAGE, validate({ params: FP }), async (req, res) => {
    await deleteForm(req.ctx.workspace, req.valid.params.formId);
    await audit(req, 'form.delete', { targetType: 'chat_form', targetId: req.valid.params.formId });
    res.json({ ok: true });
  });

  r.get('/forms/:formId/submissions', READ, validate({ params: FP }), async (req, res) => {
    res.json({ submissions: await listSubmissions(req.ctx.workspace, req.valid.params.formId) });
  });

  r.post(
    '/conversations/:conversationId/forms/:formId/send',
    requirePermission('inbox.reply'),
    validate({ params: z.object({ ws: ULID, conversationId: ULID, formId: ULID }) }),
    async (req, res) => {
      const message = await sendFormFromInbox(
        req.ctx.workspace,
        req.ctx.user,
        req.valid.params.conversationId,
        req.valid.params.formId,
      );
      res.status(201).json({ message });
    },
  );
}
