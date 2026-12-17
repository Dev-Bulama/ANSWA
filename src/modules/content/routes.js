/** Dashboard API: Content Studio (images, copy, gallery, brand kit, calendar, link-in-bio). */
import crypto from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { signedUrl } from '../../adapters/storage/index.js';
import { storeUpload, IMAGE_TYPES } from '../system/files.service.js';
import * as images from './images.js';
import { getGeneration, runGeneration, startGeneration } from './generations.js';
import { checkPrompt } from './safety.js';
import { COPY_KINDS, LANGUAGES, generateCopy } from './copy.js';
import { brandKit, brandKitSchema, saveBrandKit, FONTS, TONES } from './brandkit.js';
import { PLATFORMS, generateMonth, serializePost, toCsv, toIcs } from './calendar.js';
import { availableActions, assertSlugFree, bioSchema, serializeBio } from './bio.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const IP = z.object({ ws: ULID, itemId: ULID });
const PP = z.object({ ws: ULID, postId: ULID });
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const overlaySchema = z
  .object({
    headline: z.string().trim().max(80).nullish(),
    sub: z.string().trim().max(120).nullish(),
    position: z.enum(['top', 'center', 'bottom']).default('bottom'),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .nullish(),
    font: z.enum(Object.keys(FONTS)).nullish(),
  })
  .nullish();

async function fileUrl(fileId) {
  if (!fileId) return null;
  const f = await db('files').where({ id: fileId }).first('storage_key');
  return f ? signedUrl(f.storage_key, 6 * 3600) : null;
}
export async function serializeItem(i) {
  const o = json(i.overlay) ?? {};
  return {
    id: i.public_id,
    kind: i.kind,
    prompt: i.prompt,
    preset: i.preset,
    format: i.format,
    style: i.style,
    language: i.language,
    body: i.body,
    overlay: {
      headline: o.headline ?? null,
      sub: o.sub ?? null,
      position: o.position ?? 'bottom',
      color: o.color ?? null,
      font: o.font ?? null,
    },
    url: await fileUrl(i.file_id),
    shareUrl: i.share_token ? shareUrl(i.share_token) : null,
    references: (o.references ?? []).length + (o.useLogo ? 1 : 0),
    // The model typeset this design itself (flyers, ads, statuses).
    designed: Boolean(o.designed),
    provider: i.provider,
    favourite: Boolean(i.favourite),
    createdAt: i.created_at,
  };
}
const shareUrl = (token) => `${env.APP_URL.replace(/\/$/, '')}/i/${token}`;
const referenceSchema = z
  .array(z.object({ id: ULID, kind: z.enum(images.REFERENCE_KINDS).default('product') }))
  .max(4)
  .default([]);

const safeDecode = (v) => {
  try {
    return decodeURIComponent(String(v));
  } catch {
    return String(v);
  }
};

/** `?background=1`: answer at once with a generation id instead of waiting for the images. */
const BG = z.object({ background: z.enum(['0', '1']).optional() });

/**
 * Run an image generation now (API callers, tests) or in the background (the dashboard, D-122:
 * a detailed flyer can outlast the hosting proxy's request timeout).
 */
async function respondGeneration(req, res, kind, request) {
  const ws = req.ctx.workspace;
  if (req.valid.query?.background === '1') {
    // Cheap checks first, so a refused prompt or empty credits still answer straight away.
    if (kind === 'generate')
      await checkPrompt(
        ws,
        req.ctx.user,
        'image',
        `${request.prompt} ${request.overlay?.headline ?? ''} ${request.overlay?.sub ?? ''}`,
      );
    if (kind === 'edit') await checkPrompt(ws, req.ctx.user, 'image', request.prompt);
    await images.assertCredits(
      ws,
      kind === 'edit' ? 1 : request.n,
      kind === 'edit' ? null : request.preset,
    );
    const generation = await startGeneration(ws, req.ctx.user, kind, request);
    return res.status(202).json({ generation });
  }
  const items = await runGeneration(ws, req.ctx.user, kind, request);
  const credits = await images.credits(ws);
  if (kind === 'edit')
    return res.status(201).json({ item: await serializeItem(items[0]), credits });
  res.status(201).json({ items: await Promise.all(items.map(serializeItem)), credits });
}

async function itemBy(repo, id) {
  const i = await repo.table('content_items').where({ public_id: id }).first();
  if (!i) throw notFound('Item');
  return i;
}

export function registerContentRoutes(r) {
  r.get('/content/meta', requirePermission('workspace.read'), async (req, res) => {
    const ws = req.ctx.workspace;
    const kit = brandKit(ws);
    let imageSource;
    try {
      imageSource = (await images.imageDriver(ws)).keySource;
    } catch (err) {
      imageSource = err.code === 'NEEDS_OPENAI' ? 'needs_key' : 'demo';
    }
    res.json({
      presets: Object.entries(images.PRESETS).map(([k, v]) => ({
        key: k,
        label: v.label,
        designed: Boolean(v.designed),
      })),
      // What a flyer's contact bar would say (phone · location · website), if anything.
      contactLine: images.contactLine(images.businessFacts(ws, kit)) || null,
      styles: Object.keys(images.STYLES),
      formats: Object.keys(images.FORMATS),
      copyKinds: Object.entries(COPY_KINDS).map(([k, v]) => ({ key: k, label: v.label })),
      languages: Object.entries(LANGUAGES).map(([k, v]) => ({ key: k, label: v })),
      platforms: Object.entries(PLATFORMS).map(([k, v]) => ({ key: k, label: v })),
      fonts: Object.entries(FONTS).map(([k, v]) => ({ key: k, label: v.label })),
      tones: TONES,
      credits: await images.credits(ws),
      imageSource,
      brandKit: { ...kit, logoUrl: await fileUrl(kit.logoFileId) },
      publishing: { meta: false }, // Facebook/Instagram publishing: Coming soon
    });
  });

  // ---------------- images ----------------
  r.post(
    '/content/images',
    requirePermission('campaigns.manage'),
    validate({
      params: WS,
      query: BG,
      body: z.object({
        prompt: z.string().trim().min(3).max(1000),
        preset: z.enum(Object.keys(images.PRESETS)).default('social_post'),
        style: z.enum(Object.keys(images.STYLES)).default('photo'),
        format: z.enum(Object.keys(images.FORMATS)).default('1:1'),
        overlay: overlaySchema,
        n: z.number().int().min(1).max(4).default(1),
        references: referenceSchema,
        useLogo: z.boolean().default(false),
        // Flyers, ads and statuses: put the phone and location on the design (default on).
        contact: z.boolean().optional(),
      }),
    }),
    async (req, res) => {
      await respondGeneration(req, res, 'generate', req.valid.body);
    },
  );
  r.post(
    '/content/images/:itemId/variations',
    requirePermission('campaigns.manage'),
    validate({
      params: IP,
      query: BG,
      body: z.object({ n: z.number().int().min(1).max(4).default(2) }),
    }),
    async (req, res) => {
      const it = await itemBy(req.ctx.repo, req.valid.params.itemId);
      await respondGeneration(req, res, 'variations', {
        itemId: it.public_id,
        n: req.valid.body.n,
      });
    },
  );
  r.post(
    '/content/images/:itemId/edit',
    requirePermission('campaigns.manage'),
    validate({
      params: IP,
      query: BG,
      body: z.object({ prompt: z.string().trim().min(3).max(500) }),
    }),
    async (req, res) => {
      const it = await itemBy(req.ctx.repo, req.valid.params.itemId);
      await respondGeneration(req, res, 'edit', {
        itemId: it.public_id,
        prompt: req.valid.body.prompt,
      });
    },
  );
  // Where a background generation is (the dashboard checks every few seconds).
  r.get(
    '/content/generations/:genId',
    requirePermission('workspace.read'),
    validate({ params: z.object({ ws: ULID, genId: ULID }) }),
    async (req, res) => {
      const g = await getGeneration(req.ctx.workspace, req.valid.params.genId);
      res.json({
        generation: {
          id: g.id,
          kind: g.kind,
          status: g.status,
          error: g.error,
          items: await Promise.all(g.items.map(serializeItem)),
        },
        credits: await images.credits(req.ctx.workspace),
      });
    },
  );
  // Reference images (logo, product photos) for a design.
  r.post(
    '/content/references',
    requirePermission('campaigns.manage'),
    express.raw({ type: () => true, limit: '10mb' }),
    async (req, res) => {
      const file = await images.uploadReference(req.ctx.workspace, req.ctx.user, {
        buffer: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
        filename: safeDecode(req.get('x-filename') || 'image')
          .replace(/[^\w.\- ]+/g, '_')
          .slice(0, 120),
      });
      res.status(201).json({ file });
    },
  );
  // Public share link (/i/:token) with social previews.
  r.post(
    '/content/images/:itemId/share',
    requirePermission('campaigns.manage'),
    validate({ params: IP }),
    async (req, res) => {
      const it = await itemBy(req.ctx.repo, req.valid.params.itemId);
      let token = it.share_token;
      if (!token) {
        token = crypto.randomBytes(12).toString('base64url');
        await db('content_items').where({ id: it.id }).update({ share_token: token });
      }
      res.json({ shareUrl: shareUrl(token) });
    },
  );
  r.delete(
    '/content/images/:itemId/share',
    requirePermission('campaigns.manage'),
    validate({ params: IP }),
    async (req, res) => {
      const it = await itemBy(req.ctx.repo, req.valid.params.itemId);
      await db('content_items').where({ id: it.id }).update({ share_token: null });
      res.json({ shareUrl: null });
    },
  );
  r.put(
    '/content/images/:itemId/overlay',
    requirePermission('campaigns.manage'),
    validate({ params: IP, body: z.object({ overlay: overlaySchema }) }),
    async (req, res) => {
      const it = await itemBy(req.ctx.repo, req.valid.params.itemId);
      res.json({
        item: await serializeItem(
          await images.reOverlay(req.ctx.workspace, it, req.valid.body.overlay),
        ),
      });
    },
  );

  // ---------------- gallery (images + copy) ----------------
  r.get(
    '/content/items',
    requirePermission('workspace.read'),
    validate({
      params: WS,
      query: z.object({
        kind: z.enum(['image', 'copy']).optional(),
        favourites: z.enum(['1']).optional(),
        page: z.coerce.number().int().min(1).max(1000).default(1),
      }),
    }),
    async (req, res) => {
      const { kind, favourites, page } = req.valid.query;
      const q = () => {
        const qb = req.ctx.repo.table('content_items');
        if (kind) qb.where({ kind });
        if (favourites) qb.where({ favourite: true });
        return qb;
      };
      const [{ n }] = await q().count({ n: '*' });
      const rows = await q()
        .orderBy('id', 'desc')
        .limit(24)
        .offset((page - 1) * 24);
      res.json({ items: await Promise.all(rows.map(serializeItem)), total: Number(n), page });
    },
  );
  r.patch(
    '/content/items/:itemId',
    requirePermission('campaigns.manage'),
    validate({
      params: IP,
      body: z.object({ favourite: z.boolean(), body: z.string().max(20000) }).partial(),
    }),
    async (req, res) => {
      const it = await itemBy(req.ctx.repo, req.valid.params.itemId);
      const b = req.valid.body;
      await req.ctx.repo
        .table('content_items')
        .where({ id: it.id })
        .update({
          ...(b.favourite !== undefined ? { favourite: b.favourite } : {}),
          ...(b.body !== undefined && it.kind === 'copy' ? { body: b.body } : {}),
        });
      res.json({ item: await serializeItem(await itemBy(req.ctx.repo, it.public_id)) });
    },
  );
  r.delete(
    '/content/items/:itemId',
    requirePermission('campaigns.manage'),
    validate({ params: IP }),
    async (req, res) => {
      const it = await itemBy(req.ctx.repo, req.valid.params.itemId);
      await req.ctx.repo.table('content_items').where({ id: it.id }).delete();
      res.json({ ok: true });
    },
  );

  // ---------------- copy ----------------
  r.post(
    '/content/copy',
    requirePermission('campaigns.manage'),
    validate({
      params: WS,
      body: z.object({
        kind: z.enum(Object.keys(COPY_KINDS)),
        language: z.enum(Object.keys(LANGUAGES)).default('en'),
        topic: z.string().trim().min(3).max(2000),
        n: z.number().int().min(1).max(3).default(1),
      }),
    }),
    async (req, res) => {
      const items = await generateCopy(req.ctx.workspace, req.ctx.user, req.valid.body);
      res.status(201).json({ items: await Promise.all(items.map(serializeItem)) });
    },
  );

  // ---------------- brand kit ----------------
  r.put(
    '/content/brand-kit',
    requirePermission('settings.manage'),
    validate({ params: WS, body: brandKitSchema }),
    async (req, res) => {
      const kit = await saveBrandKit(req.ctx.workspace, req.valid.body);
      res.json({ brandKit: { ...kit, logoUrl: await fileUrl(kit.logoFileId) } });
    },
  );
  r.post(
    '/content/brand-kit/logo',
    requirePermission('settings.manage'),
    express.raw({ type: () => true, limit: '3mb' }),
    async (req, res) => {
      const stored = await storeUpload({
        buffer: req.body,
        filename: 'logo',
        allowed: IMAGE_TYPES.filter((t) => t !== 'image/svg+xml'),
        maxBytes: 3 * 1024 * 1024,
        workspaceId: req.ctx.workspace.id,
        purpose: 'content:logo',
      });
      const f = await db('files').where({ public_id: stored.id }).first('id');
      const kit = await saveBrandKit(req.ctx.workspace, { logoFileId: f.id });
      res.json({ brandKit: { ...kit, logoUrl: await fileUrl(kit.logoFileId) } });
    },
  );
  r.delete('/content/brand-kit/logo', requirePermission('settings.manage'), async (req, res) => {
    const kit = await saveBrandKit(req.ctx.workspace, { logoFileId: null });
    res.json({ brandKit: { ...kit, logoUrl: null } });
  });

  // ---------------- calendar ----------------
  const postSchema = z.object({
    date: z.iso.date(),
    time: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .nullish(),
    platform: z.enum(Object.keys(PLATFORMS)),
    caption: z.string().max(5000).nullish(),
    hashtags: z.string().max(500).nullish(),
    imageId: ULID.nullish(),
    status: z.enum(['idea', 'draft', 'ready', 'published']).default('draft'),
  });
  const postOut = async (p) => {
    const img = p.image_id ? await db('content_items').where({ id: p.image_id }).first() : null;
    return serializePost(p, img ? { id: img.public_id, url: await fileUrl(img.file_id) } : null);
  };
  const imageIdOf = async (repo, id) => {
    if (!id) return null;
    const img = await repo
      .table('content_items')
      .where({ public_id: id, kind: 'image' })
      .first('id');
    if (!img)
      throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
        details: { fields: { imageId: 'Unknown image' } },
      });
    return img.id;
  };
  r.get(
    '/content/posts',
    requirePermission('workspace.read'),
    validate({ params: WS, query: z.object({ month: z.string().regex(/^\d{4}-\d{2}$/) }) }),
    async (req, res) => {
      const [y, m] = req.valid.query.month.split('-').map(Number);
      const from = `${req.valid.query.month}-01`;
      const to = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
      const rows = await req.ctx.repo
        .table('content_posts')
        .where('date', '>=', from)
        .where('date', '<', to)
        .orderBy(['date', 'time']);
      res.json({ posts: await Promise.all(rows.map(postOut)) });
    },
  );
  r.post(
    '/content/posts',
    requirePermission('campaigns.manage'),
    validate({ params: WS, body: postSchema }),
    async (req, res) => {
      const b = req.valid.body;
      const pid = newPublicId();
      await req.ctx.repo.insert('content_posts', {
        public_id: pid,
        date: b.date,
        time: b.time ?? null,
        platform: b.platform,
        caption: b.caption ?? null,
        hashtags: b.hashtags ?? null,
        image_id: await imageIdOf(req.ctx.repo, b.imageId),
        status: b.status,
      });
      res.status(201).json({
        post: await postOut(
          await req.ctx.repo.table('content_posts').where({ public_id: pid }).first(),
        ),
      });
    },
  );
  r.put(
    '/content/posts/:postId',
    requirePermission('campaigns.manage'),
    validate({ params: PP, body: postSchema }),
    async (req, res) => {
      const p = await req.ctx.repo
        .table('content_posts')
        .where({ public_id: req.valid.params.postId })
        .first();
      if (!p) throw notFound('Post');
      const b = req.valid.body;
      await req.ctx.repo
        .table('content_posts')
        .where({ id: p.id })
        .update({
          date: b.date,
          time: b.time ?? null,
          platform: b.platform,
          caption: b.caption ?? null,
          hashtags: b.hashtags ?? null,
          image_id: await imageIdOf(req.ctx.repo, b.imageId),
          status: b.status,
        });
      res.json({
        post: await postOut(await req.ctx.repo.table('content_posts').where({ id: p.id }).first()),
      });
    },
  );
  r.delete(
    '/content/posts/:postId',
    requirePermission('campaigns.manage'),
    validate({ params: PP }),
    async (req, res) => {
      const n = await req.ctx.repo
        .table('content_posts')
        .where({ public_id: req.valid.params.postId })
        .delete();
      if (!n) throw notFound('Post');
      res.json({ ok: true });
    },
  );
  r.post(
    '/content/posts/generate-month',
    requirePermission('campaigns.manage'),
    validate({
      params: WS,
      body: z.object({
        month: z.string().regex(/^\d{4}-\d{2}$/),
        platforms: z
          .array(z.enum(Object.keys(PLATFORMS)))
          .min(1)
          .max(4)
          .default(['instagram']),
        weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).default([1, 3, 5]),
        language: z.enum(Object.keys(LANGUAGES)).default('en'),
        time: z
          .string()
          .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
          .default('10:00'),
      }),
    }),
    async (req, res) => {
      const posts = await generateMonth(req.ctx.workspace, req.ctx.user, req.valid.body);
      res.status(201).json({ posts: await Promise.all(posts.map(postOut)) });
    },
  );
  r.get(
    '/content/posts/export',
    requirePermission('workspace.read'),
    validate({
      params: WS,
      query: z.object({
        month: z.string().regex(/^\d{4}-\d{2}$/),
        format: z.enum(['csv', 'ics']).default('csv'),
      }),
    }),
    async (req, res) => {
      const { month, format } = req.valid.query;
      const [y, m] = month.split('-').map(Number);
      const rows = await req.ctx.repo
        .table('content_posts')
        .where('date', '>=', `${month}-01`)
        .where('date', '<', new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10))
        .orderBy(['date', 'time']);
      const posts = rows.map((p) => serializePost(p));
      if (format === 'ics') {
        res
          .set('content-type', 'text/calendar; charset=utf-8')
          .set('content-disposition', `attachment; filename="content-${month}.ics"`);
        return res.send(toIcs(posts, req.ctx.workspace, new URL(env.APP_URL).host));
      }
      res
        .set('content-type', 'text/csv; charset=utf-8')
        .set('content-disposition', `attachment; filename="content-${month}.csv"`);
      res.send(String.fromCharCode(0xfeff) + toCsv(posts));
    },
  );

  // ---------------- link in bio ----------------
  r.get('/content/bio', requirePermission('workspace.read'), async (req, res) => {
    const p = await req.ctx.repo.table('bio_pages').first();
    res.json({
      page: p ? serializeBio(p) : null,
      available: await availableActions(req.ctx.workspace),
      suggestedSlug: req.ctx.workspace.slug,
    });
  });
  r.put(
    '/content/bio',
    requirePermission('settings.manage'),
    validate({ params: WS, body: bioSchema }),
    async (req, res) => {
      const b = req.valid.body;
      const cur = await req.ctx.repo.table('bio_pages').first();
      await assertSlugFree(b.slug, cur?.id);
      const row = {
        slug: b.slug,
        title: b.title,
        bio: b.bio ?? null,
        theme: JSON.stringify(b.theme),
        actions: JSON.stringify(b.actions),
        links: JSON.stringify(b.links),
        published: b.published,
      };
      if (cur) await req.ctx.repo.table('bio_pages').where({ id: cur.id }).update(row);
      else await req.ctx.repo.insert('bio_pages', { public_id: newPublicId(), ...row });
      res.json({
        page: serializeBio(await req.ctx.repo.table('bio_pages').first()),
        available: await availableActions(req.ctx.workspace),
      });
    },
  );
}

export const newLinkId = () => crypto.randomBytes(5).toString('hex');
