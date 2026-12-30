/** WhatsApp ads API for a workspace (D-216): connect Facebook ads, one-click setup, results, actions. */
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { audit as auditLog } from '../../lib/audit.js';
import {
  adsStatus,
  campaignAction,
  campaignDetail,
  chooseAds,
  connectAds,
  disconnectAds,
  listCampaigns,
  oneClick,
  syncCampaign,
  campaignFor,
} from './service.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const AD = z.object({ ws: ULID, adId: ULID });
const MANAGE = requirePermission('campaigns.manage');

export function registerAdsRoutes(r) {
  r.get('/ads', MANAGE, validate({ params: WS }), async (req, res) => {
    const ws = req.ctx.workspace;
    res.json({ status: await adsStatus(ws), campaigns: await listCampaigns(ws) });
  });

  r.post(
    '/ads/connect',
    MANAGE,
    validate({
      params: WS,
      body: z.object({
        code: z.string().max(2000).optional(),
        accessToken: z.string().max(2000).optional(),
        demo: z.boolean().default(false),
      }),
    }),
    async (req, res) => {
      const status = await connectAds(req.ctx.workspace, req.valid.body);
      await auditLog(req, 'ads.connect', { meta: { demo: req.valid.body.demo } });
      res.json({ status });
    },
  );

  r.patch(
    '/ads/connect',
    MANAGE,
    validate({
      params: WS,
      body: z.object({
        adAccountId: z
          .string()
          .regex(/^act_\d{1,40}$/)
          .optional(),
        pageId: z
          .string()
          .regex(/^\d{1,40}$/)
          .optional(),
      }),
    }),
    async (req, res) => {
      res.json({ status: await chooseAds(req.ctx.workspace, req.valid.body) });
    },
  );

  r.delete('/ads/connect', MANAGE, validate({ params: WS }), async (req, res) => {
    await disconnectAds(req.ctx.workspace);
    await auditLog(req, 'ads.disconnect');
    res.json({ ok: true });
  });

  // The one button: the AI does every step; the page polls the returned ad.
  r.post(
    '/ads/one-click',
    MANAGE,
    validate({
      params: WS,
      body: z.object({
        dailyBudget: z.number().int().positive().max(1e12).optional(),
        days: z.number().int().min(1).max(30).optional(),
        productId: ULID.nullish(),
      }),
    }),
    async (req, res) => {
      const campaign = await oneClick(req.ctx.workspace, req.ctx.user, req.valid.body);
      await auditLog(req, 'ads.create', {
        meta: { ad: campaign.id, total: campaign.totalBudget, currency: campaign.currency },
      });
      res.status(201).json({ campaign });
    },
  );

  r.get('/ads/:adId', MANAGE, validate({ params: AD }), async (req, res) => {
    res.json({ campaign: await campaignDetail(req.ctx.workspace, req.valid.params.adId) });
  });

  r.post('/ads/:adId/refresh', MANAGE, validate({ params: AD }), async (req, res) => {
    const c = await campaignFor(req.ctx.workspace, req.valid.params.adId);
    await syncCampaign(c.id);
    res.json({ campaign: await campaignDetail(req.ctx.workspace, req.valid.params.adId) });
  });

  r.post(
    '/ads/:adId/:action',
    MANAGE,
    validate({
      params: AD.extend({ action: z.enum(['pause', 'resume', 'stop']) }),
    }),
    async (req, res) => {
      const { adId, action } = req.valid.params;
      const campaign = await campaignAction(req.ctx.workspace, adId, action);
      await auditLog(req, `ads.${action}`, { meta: { ad: adId } });
      res.json({ campaign });
    },
  );
}
