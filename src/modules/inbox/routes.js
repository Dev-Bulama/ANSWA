/**
 * Inbox API (/api/w/:ws/inbox/...) and canned responses, registered on the
 * tenant router.
 */
import express from 'express';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { audit } from '../../lib/audit.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { emitToWorkspace } from '../../realtime/io.js';
import { storeUpload } from '../system/files.service.js';
import { db } from '../../db/knex.js';
import * as inbox from './service.js';
import { checkMailboxesSoon } from '../email/connected.js';
import { copilot, LANGUAGES, TONES } from './copilot.js';
import { inboxRules, DEFAULT_INBOX_RULES } from './assign.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const CP = z.object({ ws: ULID, conversationId: ULID });
const UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf'];

const listQuery = z.object({
  folder: z.enum(['all', 'mine', 'unassigned', 'handoff', 'snoozed', 'closed']).default('all'),
  channel: z
    .enum([
      'web',
      'whatsapp',
      'sms',
      'telegram',
      'line',
      'viber',
      'messenger',
      'instagram',
      'voice',
      'email',
    ])
    .optional(),
  tag: ULID.optional(),
  assignee: ULID.optional(),
  contact: ULID.optional(),
  unread: z.enum(['1', 'true']).optional(),
  q: z.string().trim().max(100).optional(),
  before: z
    .string()
    .regex(/^\d+_\d+$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

const patchSchema = z
  .object({
    status: z.enum(['open', 'pending', 'closed']),
    assigneeId: ULID.nullable(),
    snoozedUntil: z.iso.datetime({ offset: true }),
    botPaused: z.boolean(),
    priority: z.enum(['low', 'normal', 'high', 'urgent']),
    tagIds: z.array(ULID).max(20),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

const cannedSchema = z.object({
  shortcut: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9_-]{0,38}$/, 'Letters, numbers, - and _ only (e.g. "hours")'),
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(4000),
});

const rulesSchema = z
  .object({
    assignment: z.enum(['manual', 'round_robin']),
    handoffKeywords: z.array(z.string().trim().min(2).max(40)).max(30),
    handoffOnNegativeSentiment: z.boolean(),
    handoffOnLowConfidence: z.boolean(),
    autoCloseHours: z.number().int().min(0).max(720),
    csatChannels: z.boolean(),
    csatSms: z.boolean(),
  })
  .partial();

async function load(req) {
  req.conv = await inbox.getConversation(req.ctx.repo, req.valid.params.conversationId);
}

export function registerInboxRoutes(r) {
  r.get('/inbox/counts', requirePermission('inbox.read'), async (req, res) => {
    res.json({ counts: await inbox.counts(req.ctx.repo, req.ctx.user.id) });
  });

  r.get(
    '/inbox/conversations',
    requirePermission('inbox.read'),
    validate({ query: listQuery }),
    async (req, res) => {
      const q = req.valid.query;
      // Connected mailboxes (D-104) feed this inbox too: fetch new mail while someone is looking.
      checkMailboxesSoon(req.ctx.workspace.id).catch(() => {});
      let contactId;
      if (q.contact) {
        const c = await req.ctx.repo.table('contacts').where({ public_id: q.contact }).first('id');
        if (!c) throw notFound('Contact');
        contactId = c.id;
      }
      res.json(
        await inbox.listConversations(req.ctx.repo, req.ctx.user.id, {
          ...q,
          unread: Boolean(q.unread),
          contactId,
        }),
      );
    },
  );

  r.get(
    '/inbox/conversations/:conversationId',
    requirePermission('inbox.read'),
    validate({ params: CP }),
    async (req, res) => {
      await load(req);
      res.json(await inbox.conversationDetail(req.ctx.repo, req.conv));
    },
  );

  r.patch(
    '/inbox/conversations/:conversationId',
    requirePermission('inbox.reply'),
    validate({ params: CP, body: patchSchema }),
    async (req, res) => {
      await load(req);
      await inbox.updateConversation(req.ctx, req.conv, req.valid.body);
      res.json(await inbox.conversationDetail(req.ctx.repo, req.conv));
    },
  );

  r.post(
    '/inbox/conversations/:conversationId/messages',
    requirePermission('inbox.reply'),
    rateLimit({
      name: 'inbox-send',
      limit: 120,
      windowSec: 60,
      key: (req) => `${req.ctx.user.id}`,
    }),
    validate({
      params: CP,
      body: z.object({
        body: z.string().max(4000).default(''),
        note: z.boolean().default(false),
        cannedId: ULID.optional(),
        files: z.array(ULID).max(5).default([]),
      }),
    }),
    async (req, res) => {
      await load(req);
      const { body, note, cannedId, files } = req.valid.body;
      let fileIds = [];
      if (files.length) {
        fileIds = await req.ctx.repo
          .table('files')
          .where({ purpose: `chat:${req.conv.public_id}` })
          .whereIn('public_id', files)
          .pluck('id');
        if (fileIds.length !== files.length)
          throw new AppError('FILE_NOT_FOUND', 'That file is no longer available.', 404);
      }
      const message = await inbox.agentMessage(req.ctx, req.conv, {
        body,
        note,
        cannedId,
        fileIds,
      });
      res.status(201).json({ message });
    },
  );

  r.post(
    '/inbox/conversations/:conversationId/upload',
    requirePermission('inbox.reply'),
    express.raw({ type: () => true, limit: 10 * 1024 * 1024 }),
    validate({ params: CP }),
    async (req, res) => {
      await load(req);
      const file = await storeUpload({
        buffer: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
        filename: String(req.get('x-filename') || 'upload')
          .replace(/[^\w.\- ]+/g, '_')
          .slice(0, 120),
        allowed: UPLOAD_TYPES,
        maxBytes: 10 * 1024 * 1024,
        workspaceId: req.ctx.workspace.id,
        userId: req.ctx.user.id,
        purpose: `chat:${req.conv.public_id}`,
      });
      res.status(201).json({ file });
    },
  );

  r.post(
    '/inbox/conversations/:conversationId/read',
    requirePermission('inbox.read'),
    validate({ params: CP }),
    async (req, res) => {
      await load(req);
      await inbox.markRead(req.ctx.repo, req.conv);
      res.json({ ok: true });
    },
  );

  r.post(
    '/inbox/conversations/:conversationId/typing',
    requirePermission('inbox.reply'),
    validate({ params: CP }),
    async (req, res) => {
      await load(req);
      inbox.setTyping(req.conv.public_id, 'agent', req.ctx.user.name.split(' ')[0]);
      emitToWorkspace(req.ctx.workspace.id, 'conversation.typing', {
        conversationId: req.conv.public_id,
        who: 'agent',
        userId: req.ctx.user.public_id,
        name: req.ctx.user.name,
      });
      res.json({ ok: true });
    },
  );

  r.post(
    '/inbox/conversations/:conversationId/copilot',
    requirePermission('inbox.reply'),
    rateLimit({ name: 'copilot', limit: 30, windowSec: 60, key: (req) => `${req.ctx.user.id}` }),
    validate({
      params: CP,
      body: z.object({
        action: z.enum(['suggest', 'summarise', 'translate', 'tone']),
        text: z.string().max(4000).optional(),
        language: z.enum(Object.keys(LANGUAGES)).default('en'),
        tone: z.enum(Object.keys(TONES)).default('friendly'),
      }),
    }),
    async (req, res) => {
      await load(req);
      res.json(await copilot(req.ctx, req.conv, req.valid.body));
    },
  );

  // ---- inbox rules ----
  r.get('/inbox/settings', requirePermission('inbox.read'), async (req, res) => {
    res.json({ rules: await inboxRules(req.ctx.workspace.id), languages: LANGUAGES, tones: TONES });
  });
  r.patch(
    '/inbox/settings',
    requirePermission('settings.manage'),
    validate({ body: rulesSchema }),
    async (req, res) => {
      const ws = await db('workspaces').where({ id: req.ctx.workspace.id }).first('settings');
      const settings =
        typeof ws.settings === 'string' ? JSON.parse(ws.settings) : (ws.settings ?? {});
      settings.inbox = { ...DEFAULT_INBOX_RULES, ...settings.inbox, ...req.valid.body };
      await db('workspaces')
        .where({ id: req.ctx.workspace.id })
        .update({ settings: JSON.stringify(settings) });
      await audit(req, 'inbox.rules_updated', { meta: { fields: Object.keys(req.valid.body) } });
      res.json({ rules: settings.inbox });
    },
  );

  // ---- canned responses ----
  const pubCanned = (c) => ({
    id: c.public_id,
    shortcut: c.shortcut,
    title: c.title,
    body: c.body,
    uses: c.uses,
    updatedAt: c.updated_at,
  });
  r.get('/canned-responses', requirePermission('inbox.read'), async (req, res) => {
    const rows = await req.ctx.repo
      .table('canned_responses')
      .orderBy('uses', 'desc')
      .orderBy('shortcut');
    res.json({ responses: rows.map(pubCanned) });
  });
  const dupe = (err) => {
    if (err?.code === 'ER_DUP_ENTRY')
      throw new AppError('VALIDATION_FAILED', 'That shortcut is already used', 422, {
        details: { fields: { shortcut: 'Already used' } },
      });
    throw err;
  };
  r.post(
    '/canned-responses',
    requirePermission('inbox.reply'),
    validate({ body: cannedSchema }),
    async (req, res) => {
      const id = newPublicId();
      await req.ctx.repo
        .insert('canned_responses', {
          public_id: id,
          ...req.valid.body,
          created_by: req.ctx.user.id,
        })
        .catch(dupe);
      res
        .status(201)
        .json({ response: pubCanned(await req.ctx.repo.findByPublicId('canned_responses', id)) });
    },
  );
  r.patch(
    '/canned-responses/:cannedId',
    requirePermission('inbox.reply'),
    validate({ params: z.object({ ws: ULID, cannedId: ULID }), body: cannedSchema.partial() }),
    async (req, res) => {
      const row = await req.ctx.repo.findByPublicId('canned_responses', req.valid.params.cannedId);
      if (!row) throw notFound('Saved reply');
      await req.ctx.repo
        .table('canned_responses')
        .where({ id: row.id })
        .update(req.valid.body)
        .catch(dupe);
      res.json({
        response: pubCanned(await req.ctx.repo.findByPublicId('canned_responses', row.public_id)),
      });
    },
  );
  r.delete(
    '/canned-responses/:cannedId',
    requirePermission('inbox.reply'),
    validate({ params: z.object({ ws: ULID, cannedId: ULID }) }),
    async (req, res) => {
      const n = await req.ctx.repo
        .table('canned_responses')
        .where({ public_id: req.valid.params.cannedId })
        .delete();
      if (!n) throw notFound('Saved reply');
      res.json({ ok: true });
    },
  );
}
