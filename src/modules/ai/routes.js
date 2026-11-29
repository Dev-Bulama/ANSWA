/** Workspace AI settings: BYOK keys, usage, available models (/api/w/:ws/ai/...). */
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { notWhileImpersonating } from '../../middleware/auth.js';
import { audit } from '../../lib/audit.js';
import { getSetting } from '../platform/settings.service.js';
import * as keys from './keys.service.js';
import { workspaceUsage } from './usage.service.js';
import { allowedModels } from '../bots/service.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);

export function registerAiRoutes(r) {
  r.get('/ai/keys', requirePermission('settings.manage'), async (req, res) => {
    res.json({ keys: await keys.listKeys(req.ctx.repo) });
  });

  r.put(
    '/ai/keys/:provider',
    requirePermission('settings.manage'),
    notWhileImpersonating(),
    rateLimit({ name: 'ai-key', limit: 20, windowSec: 3600, key: (req) => req.params.ws }),
    validate({
      params: z.object({ ws: ULID, provider: z.enum(['openai', 'anthropic', 'voyage']) }),
      body: z.object({ key: z.string().trim().min(10, 'Paste your API key').max(400) }),
    }),
    async (req, res) => {
      const out = await keys.saveKey(req.ctx, req.valid.params.provider, req.valid.body.key);
      // Never log the key itself.
      await audit(req, 'ai.key_saved', {
        targetType: 'ai_key',
        targetId: req.valid.params.provider,
      });
      res.json(out);
    },
  );

  r.delete(
    '/ai/keys/:keyId',
    requirePermission('settings.manage'),
    validate({ params: z.object({ ws: ULID, keyId: ULID }) }),
    async (req, res) => {
      await keys.deleteKey(req.ctx.repo, req.valid.params.keyId);
      await audit(req, 'ai.key_deleted', {
        targetType: 'ai_key',
        targetId: req.valid.params.keyId,
      });
      res.json({ ok: true });
    },
  );

  r.get(
    '/ai/usage',
    requirePermission('analytics.read'),
    validate({ query: z.object({ days: z.coerce.number().int().min(7).max(90).default(30) }) }),
    async (req, res) => {
      res.json(await workspaceUsage(req.ctx.workspace, req.valid.query.days));
    },
  );

  r.get('/ai/models', requirePermission('bots.read'), async (req, res) => {
    const ai = await getSetting('ai');
    res.json({ models: await allowedModels(req.ctx.workspace), defaults: ai.defaults });
  });
}
