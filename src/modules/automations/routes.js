/**
 * Ready-made automations API (D-182), on the tenant router:
 *   GET  /automations                 every recipe with its settings, stats and what it still needs,
 *                                     plus the built-in automations that live on other pages
 *   PUT  /automations/:recipe         { enabled?, settings? }
 *   GET  /automations/:recipe/runs    the latest 50 runs (who, when, which channel, why skipped)
 */
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { audit } from '../../lib/audit.js';
import { RECIPE_KEYS } from './recipes.js';
import * as svc from './service.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const RP = z.object({ ws: ULID, recipe: z.enum(RECIPE_KEYS) });

export function registerAutomationRoutes(r) {
  r.get(
    '/automations',
    requirePermission('workspace.read'),
    validate({ params: WS }),
    async (req, res) => res.json(await svc.listAutomations(req.ctx.workspace)),
  );
  r.put(
    '/automations/:recipe',
    requirePermission('campaigns.manage'),
    validate({
      params: RP,
      body: z.object({
        enabled: z.boolean().optional(),
        // Each recipe validates its own settings (recipes.js).
        settings: z.record(z.string(), z.unknown()).optional(),
      }),
    }),
    async (req, res) => {
      const a = await svc.saveAutomation(
        req.ctx.workspace,
        req.valid.params.recipe,
        req.valid.body,
      );
      await audit(req, 'automations.update', {
        targetType: 'automation',
        targetId: a.key,
        meta: { enabled: a.enabled },
      });
      res.json({ automation: a });
    },
  );
  r.get(
    '/automations/:recipe/runs',
    requirePermission('workspace.read'),
    validate({ params: RP }),
    async (req, res) =>
      res.json({ runs: await svc.listRuns(req.ctx.workspace, req.valid.params.recipe) }),
  );
}
