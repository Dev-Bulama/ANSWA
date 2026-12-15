/** Custom AI actions API (D-144): /api/w/:ws/ai-actions. */
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { audit } from '../../lib/audit.js';
import {
  createAction,
  deleteAction,
  listActions,
  listRuns,
  testAction,
  updateAction,
} from './actions.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const AP = z.object({ ws: ULID, actionId: ULID });
const READ = requirePermission('bots.read');
const MANAGE = requirePermission('bots.manage');

const param = z.object({
  key: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lowercase letters, numbers and _ (e.g. order_number)'),
  description: z.string().trim().max(200).default(''),
  required: z.boolean().default(true),
});
const body = z.object({
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().min(10).max(1000),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH']).default('GET'),
  url: z.string().trim().min(10).max(1000),
  params: z.array(param).max(8).default([]),
  headerName: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9-]{1,80}$/, 'Header names use letters, numbers and dashes')
    .nullish()
    .or(z.literal('')),
  headerValue: z.string().max(1000).nullish(),
  replyHint: z.string().trim().max(500).nullish(),
  botId: ULID.nullish(),
  enabled: z.boolean().default(true),
});

/** PATCH: only the fields the client sent (partial() would fill in the defaults). */
export const sent = (valid, raw) =>
  Object.fromEntries(Object.entries(valid).filter(([k]) => raw && k in raw));

export function registerActionRoutes(r) {
  r.get('/ai-actions', READ, validate({ params: WS }), async (req, res) => {
    res.json({ actions: await listActions(req.ctx.workspace) });
  });

  r.post('/ai-actions', MANAGE, validate({ params: WS, body }), async (req, res) => {
    const action = await createAction(req.ctx.workspace, req.valid.body);
    await audit(req, 'ai.action.create', { targetType: 'ai_action', targetId: action.id });
    res.status(201).json({ action });
  });

  r.patch(
    '/ai-actions/:actionId',
    MANAGE,
    validate({ params: AP, body: body.partial() }),
    async (req, res) => {
      const action = await updateAction(
        req.ctx.workspace,
        req.valid.params.actionId,
        sent(req.valid.body, req.body),
      );
      await audit(req, 'ai.action.update', { targetType: 'ai_action', targetId: action.id });
      res.json({ action });
    },
  );

  r.delete('/ai-actions/:actionId', MANAGE, validate({ params: AP }), async (req, res) => {
    await deleteAction(req.ctx.workspace, req.valid.params.actionId);
    await audit(req, 'ai.action.delete', {
      targetType: 'ai_action',
      targetId: req.valid.params.actionId,
    });
    res.json({ ok: true });
  });

  r.post(
    '/ai-actions/:actionId/test',
    MANAGE,
    validate({
      params: AP,
      body: z.object({ input: z.record(z.string(), z.string().max(200)).default({}) }),
    }),
    async (req, res) => {
      res.json(
        await testAction(req.ctx.workspace, req.valid.params.actionId, req.valid.body.input),
      );
    },
  );

  r.get('/ai-actions/:actionId/runs', READ, validate({ params: AP }), async (req, res) => {
    res.json({ runs: await listRuns(req.ctx.workspace, req.valid.params.actionId) });
  });
}
