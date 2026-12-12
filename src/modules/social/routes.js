/** Facebook & Instagram API for a workspace (D-124): connect Pages, posts, comment replies. */
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { audit as auditLog } from '../../lib/audit.js';
import {
  COMMENT_MODES,
  cancelPost,
  connectPage,
  createPost,
  deletePost,
  disconnectAccount,
  listAccounts,
  listComments,
  listPosts,
  retryPost,
  simulateComment,
  socialOptions,
  startConnect,
  updateAccount,
} from './service.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const AP = z.object({ ws: ULID, accountId: ULID });
const PP = z.object({ ws: ULID, socialPostId: ULID });
const CHANNELS = requirePermission('channels.manage');
const POSTS = requirePermission('campaigns.manage');
const READ = requirePermission('workspace.read');

export function registerSocialRoutes(r) {
  r.get('/social', READ, validate({ params: WS }), async (req, res) => {
    const ws = req.ctx.workspace;
    res.json({ options: await socialOptions(), accounts: await listAccounts(ws) });
  });

  // Step 1: the Facebook Login result (or demo). Returns the Pages to choose from.
  r.post(
    '/social/connect/start',
    CHANNELS,
    validate({
      params: WS,
      body: z.object({
        code: z.string().max(2000).optional(),
        accessToken: z.string().max(2000).optional(),
        demo: z.boolean().default(false),
      }),
    }),
    async (req, res) => {
      res.json({ pages: await startConnect(req.ctx.workspace, req.valid.body) });
    },
  );

  // Step 2: connect the chosen Page.
  r.post(
    '/social/connect/page',
    CHANNELS,
    validate({
      params: WS,
      body: z.object({
        pageId: z.string().regex(/^\d{1,40}$/),
        messenger: z.boolean().default(true),
        instagram: z.boolean().default(true),
        botId: ULID.nullish(),
        commentMode: z.enum(COMMENT_MODES).default('public'),
      }),
    }),
    async (req, res) => {
      const out = await connectPage(req.ctx.workspace, req.valid.body);
      await auditLog(req, 'social.connect', {
        targetType: 'social_account',
        targetId: out.account.id,
      });
      res.status(201).json(out);
    },
  );

  r.patch(
    '/social/accounts/:accountId',
    CHANNELS,
    validate({
      params: AP,
      body: z.object({
        commentMode: z.enum(COMMENT_MODES).optional(),
        botId: ULID.nullish(),
      }),
    }),
    async (req, res) => {
      res.json({
        account: await updateAccount(req.ctx.workspace, req.valid.params.accountId, req.valid.body),
      });
    },
  );

  r.delete('/social/accounts/:accountId', CHANNELS, validate({ params: AP }), async (req, res) => {
    await disconnectAccount(req.ctx.workspace, req.valid.params.accountId);
    await auditLog(req, 'social.disconnect', {
      targetType: 'social_account',
      targetId: req.valid.params.accountId,
    });
    res.json({ ok: true });
  });

  r.post(
    '/social/accounts/:accountId/test-comment',
    CHANNELS,
    validate({
      params: AP,
      body: z.object({
        network: z.enum(['facebook', 'instagram']).default('facebook'),
        text: z.string().trim().min(1).max(1000),
        name: z.string().trim().max(80).optional(),
      }),
    }),
    async (req, res) => {
      res.json(
        await simulateComment(req.ctx.workspace, req.valid.params.accountId, req.valid.body),
      );
    },
  );

  r.get(
    '/social/posts',
    READ,
    validate({
      params: WS,
      query: z.object({
        status: z
          .enum(['scheduled', 'publishing', 'published', 'partial', 'failed', 'cancelled'])
          .optional(),
      }),
    }),
    async (req, res) => {
      res.json({ posts: await listPosts(req.ctx.workspace, req.valid.query) });
    },
  );

  r.post(
    '/social/posts',
    POSTS,
    validate({
      params: WS,
      body: z.object({
        accountId: ULID,
        caption: z.string().max(5000).default(''),
        link: z.url().max(1000).nullish(),
        contentItemId: ULID.nullish(),
        fileId: ULID.nullish(),
        targets: z
          .array(z.enum(['facebook', 'instagram']))
          .min(1)
          .max(2),
        scheduledAt: z.iso.datetime({ offset: true }).nullish(),
      }),
    }),
    async (req, res) => {
      const post = await createPost(req.ctx.workspace, req.ctx.user, req.valid.body);
      await auditLog(req, 'social.post', { targetType: 'social_post', targetId: post.id });
      res.status(201).json({ post });
    },
  );

  r.post(
    '/social/posts/:socialPostId/cancel',
    POSTS,
    validate({ params: PP }),
    async (req, res) => {
      res.json({ post: await cancelPost(req.ctx.workspace, req.valid.params.socialPostId) });
    },
  );

  r.post('/social/posts/:socialPostId/retry', POSTS, validate({ params: PP }), async (req, res) => {
    res.json({ post: await retryPost(req.ctx.workspace, req.valid.params.socialPostId) });
  });

  r.delete('/social/posts/:socialPostId', POSTS, validate({ params: PP }), async (req, res) => {
    await deletePost(req.ctx.workspace, req.valid.params.socialPostId);
    res.json({ ok: true });
  });

  r.get('/social/comments', READ, validate({ params: WS }), async (req, res) => {
    res.json({ comments: await listComments(req.ctx.workspace) });
  });
}
