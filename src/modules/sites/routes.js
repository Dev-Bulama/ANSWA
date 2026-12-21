/**
 * Website & sales pages API (D-180), on the tenant router:
 *   GET    /sites/pages                 list
 *   POST   /sites/pages                 create (optionally from an AI/template draft)
 *   POST   /sites/draft                 draft sections from a brief (not saved)
 *   GET    /sites/pages/:sitePageId         detail (+ preview link)
 *   PATCH  /sites/pages/:sitePageId         edit
 *   DELETE /sites/pages/:sitePageId
 *   POST   /sites/pages/:sitePageId/publish { published }
 *   POST   /sites/pages/:sitePageId/duplicate
 *   POST   /sites/images                upload a public image for a section
 */
import express from 'express';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { audit } from '../../lib/audit.js';
import { storeUpload } from '../system/files.service.js';
import * as svc from './service.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const PP = z.object({ ws: ULID, sitePageId: ULID });
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

const detail = (p) => ({
  page: {
    ...svc.serializePage(p),
    previewUrl: `${svc.pageUrl(p.slug)}?preview=${svc.previewToken(p)}`,
  },
});

export function registerSiteRoutes(r) {
  r.get(
    '/sites/pages',
    requirePermission('workspace.read'),
    validate({ params: WS }),
    async (req, res) =>
      res.json({ pages: await svc.listPages(req.ctx.workspace), sectionTypes: svc.SECTION_TYPES }),
  );
  r.post(
    '/sites/draft',
    requirePermission('settings.manage'),
    validate({
      params: WS,
      body: z.object({
        kind: z.enum(svc.KINDS).default('website'),
        brief: z.string().trim().max(1000).default(''),
      }),
    }),
    async (req, res) => res.json({ draft: await svc.draftPage(req.ctx.workspace, req.valid.body) }),
  );
  r.post(
    '/sites/pages',
    requirePermission('settings.manage'),
    validate({
      params: WS,
      body: svc.pageSchema.partial().extend({
        title: z.string().trim().min(1).max(160),
        brief: z.string().trim().max(1000).optional(),
        draft: z.boolean().default(false),
      }),
    }),
    async (req, res) => {
      const ws = req.ctx.workspace;
      const { brief, draft, ...body } = req.valid.body;
      if (draft) {
        const d = await svc.draftPage(ws, { kind: body.kind ?? 'website', brief: brief ?? '' });
        body.sections = d.sections;
        body.theme = { ...d.theme, ...(body.theme ?? {}) };
      }
      const p = await svc.createPage(ws, body, { userId: req.ctx.user?.id ?? null });
      await audit(req, 'sites.page.create', { targetType: 'site_page', targetId: p.public_id });
      res.status(201).json(detail(p));
    },
  );
  r.get(
    '/sites/pages/:sitePageId',
    requirePermission('workspace.read'),
    validate({ params: PP }),
    async (req, res) =>
      res.json(detail(await svc.getPage(req.ctx.workspace, req.valid.params.sitePageId))),
  );
  r.patch(
    '/sites/pages/:sitePageId',
    requirePermission('settings.manage'),
    validate({ params: PP, body: svc.pageSchema.partial() }),
    async (req, res) => {
      const p = await svc.getPage(req.ctx.workspace, req.valid.params.sitePageId);
      // zod .partial() still applies defaults: only take keys the client sent.
      const sent = Object.fromEntries(
        Object.entries(req.valid.body).filter(([k]) => Object.hasOwn(req.body ?? {}, k)),
      );
      res.json(detail(await svc.updatePage(req.ctx.workspace, p, sent)));
    },
  );
  r.delete(
    '/sites/pages/:sitePageId',
    requirePermission('settings.manage'),
    validate({ params: PP }),
    async (req, res) => {
      const p = await svc.getPage(req.ctx.workspace, req.valid.params.sitePageId);
      await svc.deletePage(p);
      await audit(req, 'sites.page.delete', { targetType: 'site_page', targetId: p.public_id });
      res.status(204).end();
    },
  );
  r.post(
    '/sites/pages/:sitePageId/publish',
    requirePermission('settings.manage'),
    validate({ params: PP, body: z.object({ published: z.boolean().default(true) }).prefault({}) }),
    async (req, res) => {
      const p = await svc.getPage(req.ctx.workspace, req.valid.params.sitePageId);
      const out = await svc.setPublished(p, req.valid.body.published);
      await audit(req, `sites.page.${req.valid.body.published ? 'publish' : 'unpublish'}`, {
        targetType: 'site_page',
        targetId: p.public_id,
      });
      res.json(detail(out));
    },
  );
  r.post(
    '/sites/pages/:sitePageId/duplicate',
    requirePermission('settings.manage'),
    validate({ params: PP }),
    async (req, res) => {
      const p = await svc.getPage(req.ctx.workspace, req.valid.params.sitePageId);
      res
        .status(201)
        .json(
          detail(
            await svc.duplicatePage(req.ctx.workspace, p, { userId: req.ctx.user?.id ?? null }),
          ),
        );
    },
  );
  r.post(
    '/sites/images',
    requirePermission('settings.manage'),
    express.raw({ type: () => true, limit: 5 * 1024 * 1024 }),
    validate({ params: WS }),
    async (req, res) => {
      const file = await storeUpload({
        buffer: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
        filename: String(req.get('x-filename') || 'page-image')
          .replace(/[^\w.\- ]+/g, '_')
          .slice(0, 120),
        allowed: IMAGE_TYPES,
        maxBytes: 5 * 1024 * 1024,
        workspaceId: req.ctx.workspace.id,
        userId: req.ctx.user.id,
        purpose: 'site',
        visibility: 'public',
      });
      res.status(201).json({ file: { id: file.id, url: file.url } });
    },
  );
}
