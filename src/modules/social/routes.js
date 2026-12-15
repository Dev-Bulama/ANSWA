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
import {
  createTrigger,
  deleteTrigger,
  listTriggers,
  matches,
  dmText,
  fill,
  updateTrigger,
} from './triggers.js';
import { db } from '../../db/knex.js';
import { sent } from '../ai/actions.routes.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const AP = z.object({ ws: ULID, accountId: ULID });
const PP = z.object({ ws: ULID, socialPostId: ULID });
const TP = z.object({ ws: ULID, triggerId: ULID });
const triggerBody = z.object({
  name: z.string().trim().min(1).max(120),
  accountId: ULID.nullish(),
  keywords: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  match: z.enum(['contains', 'exact', 'any']).default('contains'),
  network: z.enum(['all', 'facebook', 'instagram']).default('all'),
  postId: z.string().trim().max(500).nullish(),
  dmMessage: z.string().trim().min(1).max(900),
  linkUrl: z.url().max(1000).nullish().or(z.literal('')),
  publicReply: z.string().trim().max(500).nullish(),
  enabled: z.boolean().default(true),
});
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

  r.get('/social/triggers', READ, validate({ params: WS }), async (req, res) => {
    res.json({ triggers: await listTriggers(req.ctx.workspace) });
  });

  r.post(
    '/social/triggers',
    CHANNELS,
    validate({ params: WS, body: triggerBody }),
    async (req, res) => {
      const trigger = await createTrigger(req.ctx.workspace, req.valid.body);
      await auditLog(req, 'social.trigger.create', {
        targetType: 'comment_trigger',
        targetId: trigger.id,
      });
      res.status(201).json({ trigger });
    },
  );

  r.patch(
    '/social/triggers/:triggerId',
    CHANNELS,
    validate({ params: TP, body: triggerBody.partial() }),
    async (req, res) => {
      res.json({
        trigger: await updateTrigger(
          req.ctx.workspace,
          req.valid.params.triggerId,
          sent(req.valid.body, req.body),
        ),
      });
    },
  );

  r.delete('/social/triggers/:triggerId', CHANNELS, validate({ params: TP }), async (req, res) => {
    await deleteTrigger(req.ctx.workspace, req.valid.params.triggerId);
    res.json({ ok: true });
  });

  // "Which rule would answer this comment, and what would we send?" No message is sent.
  r.post(
    '/social/triggers/try',
    READ,
    validate({
      params: WS,
      body: z.object({
        text: z.string().trim().min(1).max(1000),
        name: z.string().trim().max(80).optional(),
      }),
    }),
    async (req, res) => {
      const rows = await db('comment_triggers')
        .where({ workspace_id: req.ctx.workspace.id, enabled: true })
        .orderBy('id');
      const hit =
        rows.filter((t) => t.match !== 'any').find((t) => matches(t, req.valid.body.text)) ??
        rows.find((t) => t.match === 'any');
      const c = { from_name: req.valid.body.name || 'Ada' };
      res.json({
        rule: hit ? { id: hit.public_id, name: hit.name, postOnly: Boolean(hit.post_id) } : null,
        dm: hit ? dmText(hit, c) : null,
        publicReply: hit?.public_reply ? fill(hit.public_reply, c) : null,
      });
    },
  );

  r.get('/social/comments', READ, validate({ params: WS }), async (req, res) => {
    res.json({ comments: await listComments(req.ctx.workspace) });
  });
}
