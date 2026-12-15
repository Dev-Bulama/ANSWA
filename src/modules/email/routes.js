/**
 * Dashboard API for Professional Business Email (Phase 9B). Registered on the tenant router:
 *
 *   overview      GET  /email                                   domains, addresses, counts, providers
 *   wizard        POST /email/domains, GET|PATCH|DELETE /email/domains/:domainId
 *                 POST …/option, …/check, …/cloudflare(/sync), …/domain-connect, …/test, …/smtp,
 *                 GET  …/worker; POST …/simulate (demo/mock inbound only)
 *   addresses     POST /email/domains/:domainId/addresses, PATCH|DELETE /email/addresses/:addressId
 *   webmail       GET  /email/threads, GET|PATCH /email/threads/:threadId, POST …/spam, …/ai
 *                 POST /email/send, /email/drafts, DELETE /email/drafts/:emailId,
 *                 POST /email/messages/:emailId/approve|cancel, POST /email/attachments
 *   settings      /email/rules, /email/suppressions, /email/stats, /email/waitlist
 */
import crypto from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { sendTemplate } from '../mail/mailer.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { db } from '../../db/knex.js';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { audit as auditLog } from '../../lib/audit.js';
import { AppError, notFound, forbidden } from '../../lib/errors.js';
import { encrypt } from '../../lib/crypto.js';
import { effectiveLimits } from '../billing/limits.js';
import { storeUpload } from '../system/files.service.js';
import { getSetting } from '../platform/settings.service.js';
import { emitToWorkspace } from '../../realtime/io.js';
import { mailDriver, currentProviders } from '../../adapters/mail/index.js';
import { RESELLERS } from '../../adapters/mailbox/index.js';
import { LANGUAGES, TONES } from '../inbox/copilot.js';
import { MAILBOX_PROVIDERS, cleanMailboxValues, REGISTRAR_GUIDES, DNS_TIPS } from './mailboxes.js';
import {
  domainBy,
  startDomain,
  chooseOption,
  updateMailboxValues,
  checkDomain,
  connectCloudflare,
  addCloudflareRecords,
  syncCloudflareForwards,
  domainConnectLink,
  serializeDomain,
  rebuildRecords,
  shareDomain,
  unshareDomain,
} from './domains.js';
import {
  checkMailboxesSoon,
  connectMailbox,
  connectionsFor,
  MAILBOX_SERVERS,
  detectMailbox,
  pollConnection,
} from './connected.js';
import {
  addressBy,
  serializeAddress,
  createAddress,
  updateAddress,
  deleteAddress,
} from './addresses.js';
import {
  json,
  serializeThread,
  serializeEmail,
  visibleThreads,
  threadFor,
  touchThread,
  addressOf,
} from './threads.js';
import { createOutgoing, queueSend, sendSetupTest, reSubject } from './send.js';
import { sanitizeEmailHtml, htmlToText, textToHtml } from './sanitize.js';
import { sendCaps, suppress } from './deliverability.js';
import { emailAssist } from './ai.js';
import { receiveEmail } from './receive.js';
import { workerScript } from './webhooks.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const DOM = z.object({ ws: ULID, domainId: ULID });
const ADDR = z.object({ ws: ULID, addressId: ULID });
const THR = z.object({ ws: ULID, threadId: ULID });
const EM = z.object({ ws: ULID, emailId: ULID });
const READ = requirePermission('inbox.read');
const REPLY = requirePermission('inbox.reply');
const MANAGE = requirePermission('email.manage');

const recipient = z.object({
  address: z.email().max(190),
  name: z.string().trim().max(120).optional().default(''),
});
const recipients = z.array(recipient).max(50).optional().default([]);
const autoReply = z.object({
  enabled: z.boolean(),
  subject: z.string().trim().max(150).optional().default(''),
  body: z.string().trim().max(4000).optional().default(''),
  until: z.iso.datetime({ offset: true }).nullable().optional().default(null),
});
const addressBody = z
  .object({
    displayName: z.string().trim().max(120),
    signatureHtml: z.string().max(20_000),
    autoReply,
    forwardCopyTo: z.union([z.email().max(190), z.literal('')]),
    forwardTo: z.union([z.email().max(190), z.literal('')]),
    aiMode: z.enum(['off', 'approve', 'auto']),
    userId: z.union([ULID, z.literal('')]),
    aliasOf: z.union([ULID, z.literal('')]),
  })
  .partial();
const composeBody = z.object({
  from: ULID,
  threadId: ULID.optional(),
  mode: z.enum(['new', 'reply', 'replyAll', 'forward']).default('new'),
  to: recipients,
  cc: recipients,
  bcc: recipients,
  subject: z.string().trim().max(255).optional().default(''),
  html: z.string().max(500_000).optional().default(''),
  fileIds: z.array(ULID).max(20).optional().default([]),
  scheduledAt: z.iso.datetime({ offset: true }).nullable().optional().default(null),
  draftId: ULID.optional(),
});

async function loadDomain(req) {
  return domainBy(req.ctx.repo, req.valid.params.domainId);
}

/** Domains with their addresses (owners' names resolved). */
async function addressesFor(repo, domains) {
  if (!domains.length) return [];
  const rows = await repo
    .table('email_addresses')
    .whereIn(
      'domain_id',
      domains.map((d) => d.id),
    )
    .whereNull('deleted_at')
    .orderBy(['domain_id', 'local_part']);
  const userIds = [...new Set(rows.map((a) => a.user_id).filter(Boolean))];
  const users = Object.fromEntries(
    (userIds.length
      ? await db('users').whereIn('id', userIds).select('id', 'public_id', 'name', 'email')
      : []
    ).map((u) => [u.id, { id: u.public_id, name: u.name, email: u.email }]),
  );
  const byId = Object.fromEntries(domains.map((d) => [d.id, d]));
  const targets = Object.fromEntries(
    rows.map((a) => [a.id, { id: a.public_id, address: addressOf(a, byId[a.domain_id]) }]),
  );
  const conns = await connectionsFor(rows.map((a) => a.id));
  return rows.map((a) => ({
    ...serializeAddress(a, byId[a.domain_id], { users, targets }),
    mailbox: conns[a.id] ?? null,
  }));
}

/** An address the current user may send from (personal ones only by their owner). */
async function sendingAddress(req, publicId) {
  const a = await addressBy(req.ctx.repo, publicId);
  if (a.kind === 'personal' && Number(a.user_id) !== Number(req.ctx.user.id))
    throw forbidden('Only its owner can send from a personal address');
  const d = await req.ctx.repo.table('email_domains').where({ id: a.domain_id }).first();
  const connected =
    d.option === 'mailbox' &&
    (await db('email_mailbox_connections').where({ address_id: a.id }).first('id'));
  if (d.option === 'mailbox' && !connected)
    throw new AppError(
      'WRONG_OPTION',
      'This domain’s mailboxes are at your mailbox provider.',
      409,
    );
  return { a, d };
}

async function fileIdsOf(repo, publicIds) {
  if (!publicIds.length) return [];
  const rows = await repo
    .table('files')
    .whereIn('public_id', publicIds)
    .where({ purpose: 'email' })
    .select('id');
  return rows.map((r) => r.id);
}

/** Recipients for a reply / reply all from the latest message in the thread. */
async function replyRecipients(thread, d, mode) {
  const last = await db('email_messages')
    .where({ thread_id: thread.id })
    .whereNotIn('status', ['draft', 'pending_approval'])
    .orderBy('id', 'desc')
    .first();
  if (!last) return { to: [], cc: [] };
  const ours = (a) => String(a.address).toLowerCase().endsWith(`@${d.domain}`);
  const to =
    last.direction === 'in'
      ? [{ address: last.reply_to || last.from_addr, name: last.from_name ?? '' }]
      : (json(last.to) ?? []);
  if (mode !== 'replyAll') return { to, cc: [] };
  const extra = [
    ...(last.direction === 'in' ? (json(last.to) ?? []) : []),
    ...(json(last.cc) ?? []),
  ].filter((a) => !ours(a));
  return { to, cc: extra.filter((a) => !to.some((t) => t.address === a.address)) };
}

async function emailBy(req) {
  const m = await req.ctx.repo
    .table('email_messages')
    .where({ public_id: req.valid.params.emailId })
    .first();
  if (!m) throw notFound('Email');
  await threadFor(
    req.ctx.repo,
    req.ctx.user,
    (await db('email_threads').where({ id: m.thread_id }).first('public_id')).public_id,
  );
  return m;
}

async function threadPayload(req, t) {
  const repo = req.ctx.repo;
  const msgs = await repo
    .table('email_messages')
    .where({ thread_id: t.id })
    .where((q) => q.whereNot('status', 'draft').orWhere('created_by', req.ctx.user.id))
    .orderBy('id');
  const atts = msgs.length
    ? await db('email_attachments as a')
        .leftJoin('files as f', 'f.id', 'a.file_id')
        .whereIn(
          'a.email_message_id',
          msgs.map((m) => m.id),
        )
        .select('a.*', 'f.public_id as file_public_id', 'f.storage_key')
    : [];
  const userIds = [...new Set(msgs.map((m) => m.created_by).filter(Boolean))];
  const users = Object.fromEntries(
    (userIds.length ? await db('users').whereIn('id', userIds).select('id', 'name') : []).map(
      (u) => [u.id, u.name],
    ),
  );
  const d = await repo.table('email_domains').where({ id: t.domain_id }).first();
  const addr = t.address_id
    ? await repo.table('email_addresses').where({ id: t.address_id }).first()
    : null;
  const conv = t.conversation_id
    ? await repo.table('conversations').where({ id: t.conversation_id }).first('public_id')
    : null;
  const contact = t.contact_id
    ? await repo.table('contacts').where({ id: t.contact_id }).first('public_id', 'name', 'email')
    : null;
  return {
    thread: serializeThread(
      {
        ...t,
        conversation_public_id: conv?.public_id,
        address_local: addr?.local_part,
        domain_name: d.domain,
      },
      {
        addressId: addr?.public_id ?? null,
        addressKind: addr?.kind ?? null,
        domainId: d.public_id,
        contact: contact
          ? { id: contact.public_id, name: contact.name, email: contact.email }
          : null,
      },
    ),
    messages: msgs.map((m) =>
      serializeEmail(
        m,
        atts.filter((a) => a.email_message_id === m.id),
        users,
      ),
    ),
  };
}

/** The provider's fields from a request, or a 422 naming the first bad one. */
function mailboxValuesOr422(provider, input) {
  const { values, errors } = cleanMailboxValues(provider, input);
  const [key] = Object.keys(errors);
  if (key)
    throw new AppError('VALIDATION_FAILED', 'One of the values doesn’t look right', 422, {
      details: { fields: errors },
    });
  return values;
}

export function registerEmailRoutes(r) {
  // ---------------------------------------------------------------- overview
  r.get('/email', READ, validate({ params: WS }), async (req, res) => {
    const repo = req.ctx.repo;
    const domains = await repo.table('email_domains').orderBy('id');
    const addresses = await addressesFor(repo, domains);
    const counts = await visibleThreads(repo, req.ctx.user)
      .where('email_threads.message_count', '>', 0)
      .select('email_threads.folder')
      .select(
        db.raw('COUNT(*) as n'),
        db.raw('SUM(email_threads.unread > 0) as unread'),
        db.raw('SUM(email_threads.needs_approval) as approval'),
      )
      .groupBy('email_threads.folder');
    const drafts = await repo
      .table('email_messages')
      .where({ status: 'draft', created_by: req.ctx.user.id })
      .count({ n: '*' })
      .first();
    const scheduled = await repo
      .table('email_messages')
      .where({ status: 'scheduled' })
      .count({ n: '*' })
      .first();
    const { limits, name } = await effectiveLimits(req.ctx.workspace);
    const used = await repo
      .table('email_addresses')
      .whereNull('deleted_at')
      .count({ n: '*' })
      .first();
    const providers = await currentProviders();
    const waitlist = await repo
      .table('feature_waitlist')
      .where({ feature: 'email_reseller' })
      .first('id');
    const labelRows = await visibleThreads(repo, req.ctx.user)
      .whereNotNull('email_threads.labels')
      .pluck('email_threads.labels');
    res.json({
      domains: await Promise.all(domains.map((d) => serializeDomain(d))),
      addresses,
      folders: Object.fromEntries(
        counts.map((c) => [
          c.folder,
          { total: Number(c.n), unread: Number(c.unread ?? 0), approval: Number(c.approval ?? 0) },
        ]),
      ),
      drafts: Number(drafts.n),
      scheduled: Number(scheduled.n),
      labels: [...new Set(labelRows.flatMap((l) => json(l) ?? []))].sort(),
      plan: {
        name,
        addresses: limits.email_addresses ?? 0,
        addressesUsed: Number(used.n),
        domains: limits.email_domains ?? null,
        perDay: limits.emails_per_day ?? 0,
        storageMb: limits.email_storage_mb ?? 0,
      },
      demo: providers.sending === 'mock',
      mailboxProviders: Object.entries(MAILBOX_PROVIDERS).map(([key, p]) => ({
        key,
        label: p.label,
        price: p.price,
        signup: p.signup,
        webmail: p.webmail,
        help: p.help,
        steps: p.steps,
        fields: p.fields,
        servers: typeof MAILBOX_SERVERS[key] === 'function' ? null : (MAILBOX_SERVERS[key] ?? null),
        keepDns: Boolean(p.keepDns),
      })),
      registrars: Object.entries(REGISTRAR_GUIDES).map(([key, g]) => ({ key, ...g })),
      dnsTips: DNS_TIPS,
      resellers: Object.entries(RESELLERS).map(([key, x]) => ({ key, label: x.label })),
      waitlisted: Boolean(waitlist),
    });
  });

  // ---------------------------------------------------------------- domains (wizard)
  r.post(
    '/email/domains',
    MANAGE,
    validate({ params: WS, body: z.object({ domain: z.string().trim().min(3).max(253) }) }),
    async (req, res) => {
      const d = await startDomain(req.ctx, req.valid.body.domain);
      await auditLog(req, 'email.domain.add', {
        targetType: 'email_domain',
        targetId: d.public_id,
        meta: { domain: d.domain },
      });
      res.status(201).json({ domain: await serializeDomain(d, { full: true }) });
    },
  );

  r.get('/email/domains/:domainId', READ, validate({ params: DOM }), async (req, res) => {
    const d = await loadDomain(req);
    const addresses = await addressesFor(req.ctx.repo, [d]);
    const caps = d.sending_verified_at ? await sendCaps(req.ctx.workspace, d) : null;
    res.json({ domain: await serializeDomain(d, { full: true }), addresses, caps });
  });

  r.patch(
    '/email/domains/:domainId',
    MANAGE,
    validate({
      params: DOM,
      body: z
        .object({
          catchAll: z.boolean(),
          mxConfirmed: z.boolean(),
          dmarcPolicy: z.enum(['none', 'quarantine', 'reject']),
          mailboxValues: z.record(z.string(), z.string().trim().max(2000)),
          step: z.number().int().min(1).max(6),
        })
        .partial(),
    }),
    async (req, res) => {
      const d = await loadDomain(req);
      const b = req.valid.body;
      const patch = {};
      if (b.catchAll !== undefined) patch.catch_all = b.catchAll;
      if (b.mxConfirmed !== undefined) patch.mx_confirmed = b.mxConfirmed;
      if (b.dmarcPolicy) patch.dmarc_policy = b.dmarcPolicy;
      if (b.step) patch.setup_step = b.step;
      if (Object.keys(patch).length)
        await req.ctx.repo.table('email_domains').where({ id: d.id }).update(patch);
      let fresh = await req.ctx.repo.table('email_domains').where({ id: d.id }).first();
      if (b.mailboxValues) {
        if (d.option !== 'mailbox')
          throw new AppError('WRONG_OPTION', 'Only for a mailbox provider', 409);
        const values = mailboxValuesOr422(d.mailbox_provider, b.mailboxValues);
        await updateMailboxValues(req.ctx, fresh, values);
      } else if (b.dmarcPolicy) {
        await rebuildRecords(fresh);
        await checkDomain(fresh);
      }
      fresh = await req.ctx.repo.table('email_domains').where({ id: d.id }).first();
      res.json({ domain: await serializeDomain(fresh, { full: true }) });
    },
  );

  r.delete('/email/domains/:domainId', MANAGE, validate({ params: DOM }), async (req, res) => {
    const d = await loadDomain(req);
    // Threads stay readable in the database until retention clears them; the domain and DNS go.
    await req.ctx.repo.table('email_threads').where({ domain_id: d.id }).delete();
    await req.ctx.repo.table('email_addresses').where({ domain_id: d.id }).delete();
    await db('email_dns_records').where({ domain_id: d.id }).delete();
    if (d.channel_id)
      await db('channels').where({ id: d.channel_id }).update({ status: 'disconnected' });
    await req.ctx.repo.table('email_domains').where({ id: d.id }).delete();
    if (d.sending_provider_id && d.sending_provider)
      await mailDriver(d.sending_provider, { strict: false })
        .then((m) => m?.deleteDomain?.(d.sending_provider_id))
        .catch(() => null);
    await auditLog(req, 'email.domain.remove', {
      targetType: 'email_domain',
      targetId: d.public_id,
      meta: { domain: d.domain },
    });
    res.json({ ok: true });
  });

  r.post(
    '/email/domains/:domainId/option',
    MANAGE,
    validate({
      params: DOM,
      body: z.object({
        option: z.enum(['inbox', 'forward', 'mailbox']),
        mailboxProvider: z.enum(Object.keys(MAILBOX_PROVIDERS)).optional(),
        forwardMode: z.enum(['builtin', 'cloudflare']).optional(),
        mailboxValues: z.record(z.string(), z.string().trim().max(2000)).optional(),
      }),
    }),
    async (req, res) => {
      const d = await loadDomain(req);
      const body = { ...req.valid.body };
      if (body.option === 'mailbox' && body.mailboxValues)
        body.mailboxValues = mailboxValuesOr422(body.mailboxProvider, body.mailboxValues);
      const fresh = await chooseOption(req.ctx, d, body);
      await auditLog(req, 'email.domain.option', {
        targetType: 'email_domain',
        targetId: d.public_id,
        meta: { option: req.valid.body.option },
      });
      res.json({ domain: await serializeDomain(fresh, { full: true }) });
    },
  );

  r.post('/email/domains/:domainId/check', MANAGE, validate({ params: DOM }), async (req, res) => {
    const d = await loadDomain(req);
    await rebuildRecords(d);
    await checkDomain(d);
    const fresh = await req.ctx.repo.table('email_domains').where({ id: d.id }).first();
    res.json({ domain: await serializeDomain(fresh, { full: true }) });
  });

  // "Send to my web person": a read-only link with the records and steps.
  r.post('/email/domains/:domainId/share', MANAGE, validate({ params: DOM }), async (req, res) => {
    const d = await loadDomain(req);
    res.json({ url: await shareDomain(d) });
  });
  r.post(
    '/email/domains/:domainId/share/email',
    MANAGE,
    rateLimit({
      name: 'dns-share-email',
      limit: 10,
      windowSec: 3600,
      key: (req) => String(req.ctx.workspace.id),
      message: 'You’ve sent this a lot in the last hour. Try again later or copy the link instead.',
    }),
    validate({
      params: DOM,
      body: z.object({
        email: z.email().max(190),
        name: z.string().trim().max(80).optional(),
        note: z.string().trim().max(500).optional(),
      }),
    }),
    async (req, res) => {
      const d = await loadDomain(req);
      const url = await shareDomain(d);
      const host = json(d.dns_host);
      const user = req.ctx.user;
      await sendTemplate(
        'dns_records_request',
        req.body.email,
        {
          sender: user.name || user.email,
          senderEmail: user.email,
          business: req.ctx.workspace.name,
          domain: d.domain,
          greeting: req.body.name ? ` ${req.body.name}` : '',
          where: host?.label ? ` (its DNS is managed at ${host.label})` : '',
          note: req.body.note ? `Their note: “${req.body.note}”` : '',
          buttonUrl: url,
          buttonLabel: 'Open the records',
        },
        { workspaceId: req.ctx.workspace.id },
      );
      res.json({ ok: true, url });
    },
  );
  r.delete(
    '/email/domains/:domainId/share',
    MANAGE,
    validate({ params: DOM }),
    async (req, res) => {
      const d = await loadDomain(req);
      await unshareDomain(d);
      res.json({ ok: true });
    },
  );

  r.post(
    '/email/domains/:domainId/cloudflare',
    MANAGE,
    validate({ params: DOM, body: z.object({ token: z.string().trim().min(20).max(200) }) }),
    async (req, res) => {
      const d = await loadDomain(req);
      const result = await connectCloudflare(req.ctx, d, req.valid.body.token);
      await auditLog(req, 'email.domain.cloudflare', {
        targetType: 'email_domain',
        targetId: d.public_id,
      });
      const fresh = await req.ctx.repo.table('email_domains').where({ id: d.id }).first();
      await checkDomain(fresh).catch(() => null);
      res.json({
        result,
        domain: await serializeDomain(
          await req.ctx.repo.table('email_domains').where({ id: d.id }).first(),
          { full: true },
        ),
      });
    },
  );

  r.post(
    '/email/domains/:domainId/cloudflare/sync',
    MANAGE,
    validate({ params: DOM }),
    async (req, res) => {
      const d = await loadDomain(req);
      if (!d.cloudflare_token_enc)
        throw new AppError('CLOUDFLARE_NOT_CONNECTED', 'Connect Cloudflare first', 409);
      const result = await addCloudflareRecords(d);
      const forwards = await syncCloudflareForwards(d);
      res.json({ result, forwards });
    },
  );

  r.post(
    '/email/domains/:domainId/domain-connect',
    MANAGE,
    validate({ params: DOM, body: z.object({ returnUrl: z.url().max(500) }) }),
    async (req, res) => {
      const d = await loadDomain(req);
      res.json({ link: await domainConnectLink(d, req.valid.body.returnUrl).catch(() => null) });
    },
  );

  r.get('/email/domains/:domainId/worker', MANAGE, validate({ params: DOM }), async (req, res) => {
    const d = await loadDomain(req);
    if (d.inbound_provider !== 'cloudflare')
      throw new AppError('WRONG_OPTION', 'Only for Cloudflare Email Routing', 409);
    res.json({
      script: workerScript(),
      webhookUrl: (await serializeDomain(d, { full: true })).inboundWorkerUrl,
      secret: d.inbound_secret,
    });
  });

  r.post('/email/domains/:domainId/test', MANAGE, validate({ params: DOM }), async (req, res) => {
    const d = await loadDomain(req);
    res.json(await sendSetupTest(req.ctx.workspace, d, req.ctx.user));
  });

  /** SMTP credentials for "Send mail as" in Gmail/Outlook (shown once). */
  r.post('/email/domains/:domainId/smtp', MANAGE, validate({ params: DOM }), async (req, res) => {
    const d = await loadDomain(req);
    if (!d.sending_verified_at)
      throw new AppError('EMAIL_NOT_READY', 'Finish the DNS step first.', 409);
    const driver = await mailDriver(d.sending_provider);
    if (!driver.smtpCredentials)
      throw new AppError(
        'NOT_SUPPORTED',
        'SMTP isn’t available with this platform’s email provider.',
        409,
      );
    const creds = await driver.smtpCredentials(d.domain, d.sending_provider_id);
    await req.ctx.repo
      .table('email_domains')
      .where({ id: d.id })
      .update({ smtp_username: creds.username, smtp_password_enc: encrypt(creds.password) });
    await auditLog(req, 'email.domain.smtp', { targetType: 'email_domain', targetId: d.public_id });
    res.json({ smtp: creds });
  });

  /** Demo Mode / mock inbound: deliver a pretend email so the inbox can be tried without DNS. */
  r.post(
    '/email/domains/:domainId/simulate',
    MANAGE,
    validate({
      params: DOM,
      body: z.object({
        to: z.string().trim().min(1).max(64),
        from: recipient,
        subject: z.string().trim().max(200),
        text: z.string().trim().min(1).max(10_000),
      }),
    }),
    async (req, res) => {
      const d = await loadDomain(req);
      if (!d.simulated && d.inbound_provider !== 'mock')
        throw new AppError('NOT_SUPPORTED', 'Send a real email to test this domain.', 409);
      const b = req.valid.body;
      const to = `${b.to.toLowerCase().replace(/@.*$/, '')}@${d.domain}`;
      const result = await receiveEmail({
        provider: 'mock',
        providerId: null,
        envelopeTo: [to],
        from: { address: b.from.address.toLowerCase(), name: b.from.name },
        to: [{ address: to, name: '' }],
        cc: [],
        replyTo: null,
        subject: b.subject,
        messageId: `${crypto.randomBytes(8).toString('hex')}@sim.invalid`,
        inReplyTo: null,
        references: [],
        date: new Date(),
        text: b.text,
        html: null,
        headers: {},
        attachments: [],
        spamScore: 0,
        auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
      });
      res.json({ result });
    },
  );

  // ---------------------------------------------------------------- addresses
  r.post(
    '/email/domains/:domainId/addresses',
    MANAGE,
    validate({
      params: DOM,
      body: addressBody.extend({
        localPart: z.string().trim().min(1).max(64),
        kind: z.enum(['shared', 'personal', 'alias']).default('shared'),
      }),
    }),
    async (req, res) => {
      const d = await loadDomain(req);
      const a = await createAddress(req.ctx, d, req.valid.body);
      await auditLog(req, 'email.address.add', {
        targetType: 'email_address',
        targetId: a.public_id,
        meta: { address: addressOf(a, d) },
      });
      const [out] = (await addressesFor(req.ctx.repo, [d])).filter((x) => x.id === a.public_id);
      res.status(201).json({ address: out });
    },
  );

  /** Where this domain's mail lives today (from its MX records), to preselect the provider (D-149). */
  r.get(
    '/email/domains/:domainId/mailbox-detect',
    MANAGE,
    validate({ params: DOM }),
    async (req, res) => {
      const d = await loadDomain(req);
      res.json(await detectMailbox(d));
    },
  );

  /** Connect an existing mailbox (mailbox-provider domains, D-104): log in, then send and receive here. */
  r.post(
    '/email/domains/:domainId/mailboxes',
    MANAGE,
    rateLimit({
      name: 'email-mailbox-connect',
      limit: 20,
      windowSec: 3600,
      key: (req) => String(req.ctx.workspace.id),
      message: 'Too many tries. Wait a little before connecting again.',
    }),
    validate({
      params: DOM,
      body: z.object({
        localPart: z.string().trim().min(1).max(64),
        password: z.string().max(500).optional().default(''),
        displayName: z.string().trim().max(120).optional(),
        username: z.string().trim().max(191).optional(),
        smtpHost: z.string().trim().max(191).optional(),
        smtpPort: z.coerce.number().int().min(1).max(65535).optional(),
        imapHost: z.string().trim().max(191).optional(),
        imapPort: z.coerce.number().int().min(1).max(65535).optional(),
        aiMode: z.enum(['off', 'approve', 'auto']).optional(),
      }),
    }),
    async (req, res) => {
      const d = await loadDomain(req);
      const a = await connectMailbox(req.ctx, d, req.valid.body);
      await auditLog(req, 'email.mailbox.connect', {
        targetType: 'email_address',
        targetId: a.public_id,
        meta: { address: addressOf(a, d) },
      });
      const [out] = (await addressesFor(req.ctx.repo, [d])).filter((x) => x.id === a.public_id);
      res.status(201).json({ address: out });
    },
  );

  /** Check a connected mailbox for new mail now and say what happened (new mail count or the error). */
  r.post(
    '/email/addresses/:addressId/mailbox/check',
    MANAGE,
    rateLimit({
      name: 'email-mailbox-check',
      limit: 30,
      windowSec: 600,
      key: (req) => String(req.ctx.workspace.id),
      message: 'Too many checks. Wait a minute and try again.',
    }),
    validate({ params: ADDR }),
    async (req, res) => {
      const a = await addressBy(req.ctx.repo, req.valid.params.addressId);
      const conn = await req.ctx.repo
        .table('email_mailbox_connections')
        .where({ address_id: a.id })
        .first();
      if (!conn) throw notFound('Connected mailbox');
      const out = await pollConnection(conn);
      res.json({ received: out.received ?? 0, error: out.error ?? null });
    },
  );

  r.patch(
    '/email/addresses/:addressId',
    REPLY,
    validate({ params: ADDR, body: addressBody.extend({ isDefault: z.boolean().optional() }) }),
    async (req, res) => {
      const a = await addressBy(req.ctx.repo, req.valid.params.addressId);
      const d = await req.ctx.repo.table('email_domains').where({ id: a.domain_id }).first();
      const b = req.valid.body;
      // Agents may edit their own personal address (signature, auto-reply); everything else needs email.manage.
      const own = a.kind === 'personal' && Number(a.user_id) === Number(req.ctx.user.id);
      const ownKeys = ['displayName', 'signatureHtml', 'autoReply', 'forwardCopyTo'];
      const canManage = ['owner', 'admin'].includes(req.ctx.role);
      if (!canManage && !(own && Object.keys(b).every((k) => ownKeys.includes(k))))
        throw forbidden('Ask an admin to change this address');
      await updateAddress(req.ctx, d, a, b);
      const [out] = (await addressesFor(req.ctx.repo, [d])).filter((x) => x.id === a.public_id);
      res.json({ address: out });
    },
  );

  r.delete('/email/addresses/:addressId', MANAGE, validate({ params: ADDR }), async (req, res) => {
    const a = await addressBy(req.ctx.repo, req.valid.params.addressId);
    const d = await req.ctx.repo.table('email_domains').where({ id: a.domain_id }).first();
    await deleteAddress(req.ctx, d, a);
    await auditLog(req, 'email.address.remove', {
      targetType: 'email_address',
      targetId: a.public_id,
      meta: { address: addressOf(a, d) },
    });
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- webmail
  r.get(
    '/email/threads',
    READ,
    validate({
      params: WS,
      query: z.object({
        folder: z
          .enum([
            'inbox',
            'archive',
            'spam',
            'trash',
            'starred',
            'sent',
            'drafts',
            'scheduled',
            'approval',
          ])
          .default('inbox'),
        label: z.string().trim().max(40).optional(),
        q: z.string().trim().max(120).optional(),
        address: ULID.optional(),
        page: z.coerce.number().int().min(1).max(500).default(1),
      }),
    }),
    async (req, res) => {
      const { folder, label, q, address, page } = req.valid.query;
      // Someone is looking at their mail: fetch new mail from connected mailboxes now.
      if (folder === 'inbox' && page === 1)
        checkMailboxesSoon(req.ctx.workspace.id).catch(() => {});
      const per = 30;
      const repo = req.ctx.repo;
      let qb = visibleThreads(repo, req.ctx.user)
        .leftJoin('email_domains', 'email_domains.id', 'email_threads.domain_id')
        .leftJoin('conversations', 'conversations.id', 'email_threads.conversation_id');
      if (folder === 'drafts' || folder === 'scheduled') {
        const ids = repo
          .table('email_messages')
          .where({ status: folder === 'drafts' ? 'draft' : 'scheduled' })
          .modify((x) => (folder === 'drafts' ? x.where({ created_by: req.ctx.user.id }) : x))
          .select('thread_id');
        qb = qb.whereIn('email_threads.id', ids);
      } else if (folder === 'sent') {
        qb = qb.whereIn(
          'email_threads.id',
          repo
            .table('email_messages')
            .where({ direction: 'out' })
            .whereIn('status', ['sent', 'delivered', 'queued', 'bounced', 'complained', 'failed'])
            .select('thread_id'),
        );
      } else {
        qb = qb.where('email_threads.message_count', '>', 0);
        if (folder === 'starred')
          qb = qb.where('email_threads.starred', true).whereNot('email_threads.folder', 'trash');
        else if (folder === 'approval') qb = qb.where('email_threads.needs_approval', true);
        else qb = qb.where('email_threads.folder', folder);
      }
      if (label)
        qb = qb.whereRaw('JSON_CONTAINS(email_threads.labels, ?)', [JSON.stringify(label)]);
      if (address) {
        const a = await addressBy(repo, address);
        qb = qb.where('email_threads.address_id', a.id);
      }
      if (q) {
        const like = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
        qb = qb.where((w) =>
          w
            .where('email_threads.subject', 'like', like)
            .orWhere('email_threads.counterpart', 'like', like)
            .orWhere('email_threads.counterpart_name', 'like', like)
            .orWhereIn(
              'email_threads.id',
              repo
                .table('email_messages')
                .where('email_messages.text', 'like', like)
                .select('thread_id'),
            ),
        );
      }
      const rows = await qb
        .orderBy('email_threads.last_message_at', 'desc')
        .orderBy('email_threads.id', 'desc')
        .limit(per + 1)
        .offset((page - 1) * per)
        .select(
          'email_threads.*',
          'email_addresses.local_part as address_local',
          'email_domains.domain as domain_name',
          'conversations.public_id as conversation_public_id',
        );
      res.json({
        threads: rows.slice(0, per).map((t) => serializeThread(t)),
        more: rows.length > per,
      });
    },
  );

  r.get('/email/threads/:threadId', READ, validate({ params: THR }), async (req, res) => {
    const t = await threadFor(req.ctx.repo, req.ctx.user, req.valid.params.threadId);
    if (t.unread)
      await req.ctx.repo.table('email_threads').where({ id: t.id }).update({ unread: 0 });
    res.json(await threadPayload(req, { ...t, unread: 0 }));
  });

  r.patch(
    '/email/threads/:threadId',
    REPLY,
    validate({
      params: THR,
      body: z
        .object({
          folder: z.enum(['inbox', 'archive', 'trash']),
          starred: z.boolean(),
          unread: z.boolean(),
          labels: z.array(z.string().trim().min(1).max(40)).max(10),
        })
        .partial(),
    }),
    async (req, res) => {
      const t = await threadFor(req.ctx.repo, req.ctx.user, req.valid.params.threadId);
      const b = req.valid.body;
      const patch = {};
      if (b.folder) patch.folder = b.folder;
      if (b.starred !== undefined) patch.starred = b.starred;
      if (b.unread !== undefined) patch.unread = b.unread ? Math.max(1, t.unread) : 0;
      if (b.labels) patch.labels = JSON.stringify([...new Set(b.labels)]);
      if (Object.keys(patch).length)
        await req.ctx.repo.table('email_threads').where({ id: t.id }).update(patch);
      emitToWorkspace(req.ctx.workspace.id, 'email.updated', { threadId: t.public_id });
      res.json({ thread: serializeThread({ ...t, ...patch }) });
    },
  );

  r.post(
    '/email/threads/:threadId/spam',
    REPLY,
    validate({
      params: THR,
      body: z.object({ spam: z.boolean(), rule: z.boolean().default(false) }),
    }),
    async (req, res) => {
      const t = await threadFor(req.ctx.repo, req.ctx.user, req.valid.params.threadId);
      const { spam, rule } = req.valid.body;
      await req.ctx.repo
        .table('email_threads')
        .where({ id: t.id })
        .update({
          folder: spam ? 'spam' : 'inbox',
          spam_reason: spam ? 'Marked as spam by your team.' : null,
        });
      if (rule && t.counterpart)
        await db('email_sender_rules')
          .insert({
            workspace_id: req.ctx.workspace.id,
            kind: spam ? 'block' : 'allow',
            pattern: t.counterpart.toLowerCase(),
          })
          .onConflict(['workspace_id', 'pattern'])
          .merge(['kind']);
      emitToWorkspace(req.ctx.workspace.id, 'email.updated', { threadId: t.public_id });
      res.json({ ok: true });
    },
  );

  r.post(
    '/email/threads/:threadId/ai',
    REPLY,
    validate({
      params: THR,
      body: z.object({
        action: z.enum(['suggest', 'summarise', 'translate', 'tone']),
        text: z.string().max(8000).optional(),
        language: z.enum(Object.keys(LANGUAGES)).default('en'),
        tone: z.enum(Object.keys(TONES)).default('friendly'),
      }),
    }),
    async (req, res) => {
      const t = await threadFor(req.ctx.repo, req.ctx.user, req.valid.params.threadId);
      res.json(await emailAssist(req.ctx, t, req.valid.body));
    },
  );

  /** Build (or update) an outgoing message from the composer. */
  async function compose(req, status) {
    const b = req.valid.body;
    const { a, d } = await sendingAddress(req, b.from);
    const ws = req.ctx.workspace;
    const repo = req.ctx.repo;
    const thread = b.threadId ? await threadFor(repo, req.ctx.user, b.threadId) : null;
    if (thread && thread.domain_id !== d.id && b.mode !== 'forward')
      throw new AppError('VALIDATION_FAILED', 'Reply from an address on the same domain', 422);
    let { to, cc } = b;
    if (thread && (b.mode === 'reply' || b.mode === 'replyAll') && !to.length)
      ({ to, cc } = await replyRecipients(thread, d, b.mode));
    const subject =
      b.subject ||
      (thread ? (b.mode === 'forward' ? `Fwd: ${thread.subject}` : reSubject(thread.subject)) : '');
    const fileIds = await fileIdsOf(repo, b.fileIds);
    const scheduledAt = b.scheduledAt ? new Date(b.scheduledAt) : null;
    if (scheduledAt && scheduledAt.getTime() > Date.now() + 90 * 86_400_000)
      throw new AppError('VALIDATION_FAILED', 'Schedule within the next 90 days', 422, {
        details: { fields: { scheduledAt: 'Too far ahead' } },
      });
    if (b.draftId) {
      const draft = await repo
        .table('email_messages')
        .where({ public_id: b.draftId, status: 'draft', created_by: req.ctx.user.id })
        .first();
      if (!draft) throw notFound('Draft');
      const { html } = sanitizeEmailHtml(b.html || '<p></p>', { keepImages: true });
      const lower = (l) =>
        JSON.stringify(l.map((x) => ({ address: x.address.toLowerCase(), name: x.name })));
      await repo
        .table('email_messages')
        .where({ id: draft.id })
        .update({
          from_addr: addressOf(a, d),
          from_name: a.display_name || ws.name,
          to: lower(to),
          cc: lower(cc),
          bcc: lower(b.bcc),
          subject: subject.slice(0, 255),
          html,
          text: htmlToText(html),
          scheduled_at: scheduledAt,
        });
      await db('email_attachments').where({ email_message_id: draft.id }).delete();
      for (const fid of fileIds) {
        const f = await repo.table('files').where({ id: fid }).first();
        await db('email_attachments').insert({
          workspace_id: ws.id,
          email_message_id: draft.id,
          file_id: f.id,
          filename: f.filename,
          mime: f.mime,
          size: f.size,
        });
      }
      if (status === 'draft') return repo.table('email_messages').where({ id: draft.id }).first();
      const em = await repo.table('email_messages').where({ id: draft.id }).first();
      await repo.table('email_messages').where({ id: em.id }).update({ status: 'queued' });
      return queueSend(ws, d, { ...em, status: 'queued' }, { userId: req.ctx.user.id });
    }
    const em = await createOutgoing(ws, d, a, {
      thread,
      mode: b.mode,
      to,
      cc,
      bcc: b.bcc,
      subject,
      html: b.html || textToHtml(''),
      fileIds,
      scheduledAt,
      userId: req.ctx.user.id,
      status: status === 'draft' ? 'draft' : 'queued',
    });
    if (status === 'draft') return em;
    try {
      return await queueSend(ws, d, em, { userId: req.ctx.user.id });
    } catch (err) {
      // Keep what they typed as a draft so nothing is lost.
      if (err.code !== 'EMAIL_LOOKS_LIKE_SPAM')
        await db('email_messages').where({ id: em.id }).update({ status: 'draft' });
      throw err;
    }
  }

  r.post('/email/send', REPLY, validate({ params: WS, body: composeBody }), async (req, res) => {
    const em = await compose(req, 'send');
    const thread = await db('email_threads').where({ id: em.thread_id }).first('public_id');
    await auditLog(req, 'email.send', { targetType: 'email_message', targetId: em.public_id });
    emitToWorkspace(req.ctx.workspace.id, 'email.updated', { threadId: thread.public_id });
    res.status(201).json({ email: serializeEmail(em), threadId: thread.public_id });
  });

  r.post('/email/drafts', REPLY, validate({ params: WS, body: composeBody }), async (req, res) => {
    const em = await compose(req, 'draft');
    const thread = await db('email_threads').where({ id: em.thread_id }).first('public_id');
    res.status(201).json({ email: serializeEmail(em), threadId: thread.public_id });
  });

  r.delete('/email/drafts/:emailId', REPLY, validate({ params: EM }), async (req, res) => {
    const m = await req.ctx.repo
      .table('email_messages')
      .where({ public_id: req.valid.params.emailId, status: 'draft', created_by: req.ctx.user.id })
      .first();
    if (!m) throw notFound('Draft');
    await db('email_attachments').where({ email_message_id: m.id }).delete();
    await req.ctx.repo.table('email_messages').where({ id: m.id }).delete();
    const left = await db('email_messages')
      .where({ thread_id: m.thread_id })
      .count({ n: '*' })
      .first();
    if (!Number(left.n))
      await req.ctx.repo.table('email_threads').where({ id: m.thread_id }).delete();
    res.json({ ok: true });
  });

  r.post(
    '/email/messages/:emailId/approve',
    REPLY,
    validate({ params: EM, body: z.object({ html: z.string().max(500_000).optional() }) }),
    async (req, res) => {
      const m = await emailBy(req);
      if (m.status !== 'pending_approval')
        throw new AppError('NOT_PENDING', 'This email isn’t waiting for approval', 409);
      const thread = await db('email_threads').where({ id: m.thread_id }).first();
      const d = await db('email_domains').where({ id: thread.domain_id }).first();
      let em = m;
      if (req.valid.body.html) {
        const { html } = sanitizeEmailHtml(req.valid.body.html, { keepImages: true });
        await db('email_messages')
          .where({ id: m.id })
          .update({ html, text: htmlToText(html) });
        em = { ...m, html, text: htmlToText(html) };
      }
      await db('email_messages').where({ id: m.id }).update({ created_by: req.ctx.user.id });
      const sent = await queueSend(
        req.ctx.workspace,
        d,
        { ...em, created_by: req.ctx.user.id },
        { userId: req.ctx.user.id },
      );
      const pending = await db('email_messages')
        .where({ thread_id: thread.id, status: 'pending_approval' })
        .count({ n: '*' })
        .first();
      if (!Number(pending.n))
        await db('email_threads').where({ id: thread.id }).update({ needs_approval: false });
      emitToWorkspace(req.ctx.workspace.id, 'email.updated', { threadId: thread.public_id });
      res.json({ email: serializeEmail(sent) });
    },
  );

  r.post('/email/messages/:emailId/cancel', REPLY, validate({ params: EM }), async (req, res) => {
    const m = await emailBy(req);
    if (m.status === 'scheduled')
      await db('email_messages')
        .where({ id: m.id })
        .update({ status: 'draft', created_by: m.created_by ?? req.ctx.user.id });
    else if (m.status === 'pending_approval')
      await db('email_messages').where({ id: m.id }).delete();
    else throw new AppError('NOT_CANCELLABLE', 'This email can’t be cancelled any more', 409);
    const pending = await db('email_messages')
      .where({ thread_id: m.thread_id, status: 'pending_approval' })
      .count({ n: '*' })
      .first();
    if (!Number(pending.n))
      await db('email_threads').where({ id: m.thread_id }).update({ needs_approval: false });
    await touchThread(m.thread_id);
    res.json({ ok: true });
  });

  r.post(
    '/email/attachments',
    REPLY,
    express.raw({ type: () => true, limit: 25 * 1024 * 1024 }),
    validate({ params: WS }),
    async (req, res) => {
      const cfg = await getSetting('businessEmail');
      let rawName = String(req.get('x-filename') || 'attachment');
      try {
        rawName = decodeURIComponent(rawName);
      } catch {
        /* keep as sent */
      }
      const filename = rawName.replace(/[^\w.\- ]+/g, '_').slice(0, 120);
      const ext = filename.toLowerCase().split('.').pop();
      if (cfg.attachments.blockedExtensions.includes(ext))
        throw new AppError(
          'FILE_TYPE',
          'That file type can carry viruses, so it can’t be attached',
          415,
        );
      const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const { limits } = await effectiveLimits(req.ctx.workspace);
      const used = await db('files')
        .where({ workspace_id: req.ctx.workspace.id, purpose: 'email' })
        .sum({ n: 'size' })
        .first();
      if (
        limits.email_storage_mb != null &&
        Number(used?.n ?? 0) + buffer.length > limits.email_storage_mb * 1_048_576
      )
        throw new AppError(
          'PLAN_LIMIT',
          'Your email storage is full. Upgrade or delete old attachments.',
          402,
          {
            cta: ['upgrade'],
            details: { limit: 'email_storage_mb', max: limits.email_storage_mb },
          },
        );
      const file = await storeUpload({
        buffer,
        filename,
        allowed: [
          'image/png',
          'image/jpeg',
          'image/webp',
          'image/gif',
          'application/pdf',
          'application/zip',
          'text/plain',
          'text/csv',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        ],
        forceMime:
          {
            txt: 'text/plain',
            csv: 'text/csv',
            docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          }[ext] ?? null,
        maxBytes: cfg.attachments.maxMb * 1_048_576,
        workspaceId: req.ctx.workspace.id,
        userId: req.ctx.user.id,
        purpose: 'email',
      });
      res.status(201).json({ file });
    },
  );

  // ---------------------------------------------------------------- settings
  r.get('/email/rules', READ, validate({ params: WS }), async (req, res) => {
    const rows = await req.ctx.repo.table('email_sender_rules').orderBy('pattern');
    res.json({ rules: rows.map((x) => ({ id: x.id, kind: x.kind, pattern: x.pattern })) });
  });

  r.post(
    '/email/rules',
    MANAGE,
    validate({
      params: WS,
      body: z.object({
        kind: z.enum(['block', 'allow']),
        pattern: z
          .string()
          .trim()
          .toLowerCase()
          .regex(/^([^\s@]+@)?@?[a-z0-9.-]+\.[a-z]{2,}$/, 'Use name@example.com or @example.com'),
      }),
    }),
    async (req, res) => {
      const { kind } = req.valid.body;
      const raw = req.valid.body.pattern;
      const pattern = raw.includes('@') ? raw : `@${raw}`;
      await db('email_sender_rules')
        .insert({ workspace_id: req.ctx.workspace.id, kind, pattern })
        .onConflict(['workspace_id', 'pattern'])
        .merge(['kind']);
      res.status(201).json({ ok: true });
    },
  );

  r.delete(
    '/email/rules/:ruleId',
    MANAGE,
    validate({ params: z.object({ ws: ULID, ruleId: z.coerce.number().int().positive() }) }),
    async (req, res) => {
      const n = await req.ctx.repo
        .table('email_sender_rules')
        .where({ id: req.valid.params.ruleId })
        .delete();
      if (!n) throw notFound('Rule');
      res.json({ ok: true });
    },
  );

  r.get('/email/suppressions', READ, validate({ params: WS }), async (req, res) => {
    const rows = await req.ctx.repo
      .table('email_suppressions')
      .orderBy('created_at', 'desc')
      .limit(500);
    res.json({
      suppressions: rows.map((x) => ({
        address: x.address,
        reason: x.reason,
        detail: x.detail,
        at: x.created_at,
      })),
    });
  });

  r.post(
    '/email/suppressions',
    MANAGE,
    validate({
      params: WS,
      body: z.object({ address: z.email().max(190), remove: z.boolean().default(false) }),
    }),
    async (req, res) => {
      const { address, remove } = req.valid.body;
      if (remove)
        await req.ctx.repo
          .table('email_suppressions')
          .where({ address: address.toLowerCase() })
          .delete();
      else await suppress(req.ctx.workspace.id, address, 'manual');
      await auditLog(req, remove ? 'email.suppression.remove' : 'email.suppression.add', {
        targetType: 'email_suppression',
        targetId: address.toLowerCase(),
      });
      res.json({ ok: true });
    },
  );

  r.get('/email/stats', READ, validate({ params: WS }), async (req, res) => {
    const repo = req.ctx.repo;
    const since = new Date(Date.now() - 30 * 86_400_000);
    const out = await repo
      .table('email_messages')
      .where({ direction: 'out' })
      .where('sent_at', '>=', since)
      .select(
        db.raw('COUNT(*) as sent'),
        db.raw("SUM(status = 'delivered') as delivered"),
        db.raw("SUM(status = 'bounced') as bounced"),
        db.raw("SUM(status = 'complained') as complained"),
      )
      .first();
    const received = await repo
      .table('email_messages')
      .where({ direction: 'in' })
      .where('received_at', '>=', since)
      .count({ n: '*' })
      .first();
    const spam = await repo
      .table('email_threads')
      .where({ folder: 'spam' })
      .where('last_message_at', '>=', since)
      .count({ n: '*' })
      .first();
    const domains = await repo.table('email_domains').whereNotNull('sending_verified_at');
    const caps = await Promise.all(
      domains.map(async (d) => ({
        domain: d.domain,
        paused: Boolean(d.sending_paused_at),
        ...(await sendCaps(req.ctx.workspace, d)),
      })),
    );
    const today = await repo
      .table('email_messages')
      .where({ direction: 'out' })
      .whereIn('status', ['queued', 'sent', 'delivered', 'bounced', 'complained'])
      .where('sent_at', '>=', new Date(Date.now() - 86_400_000))
      .count({ n: '*' })
      .first();
    const n = (v) => Number(v ?? 0);
    res.json({
      days: 30,
      sent: n(out?.sent),
      delivered: n(out?.delivered),
      bounced: n(out?.bounced),
      complained: n(out?.complained),
      received: n(received.n),
      spam: n(spam.n),
      sentToday: n(today.n),
      caps,
    });
  });

  r.post(
    '/email/waitlist',
    REPLY,
    validate({
      params: WS,
      body: z.object({
        provider: z.enum(Object.keys(RESELLERS)).optional(),
        note: z.string().trim().max(400).optional(),
      }),
    }),
    async (req, res) => {
      const note =
        [req.valid.body.provider, req.valid.body.note].filter(Boolean).join(': ') || null;
      await db('feature_waitlist')
        .insert({
          workspace_id: req.ctx.workspace.id,
          user_id: req.ctx.user.id,
          feature: 'email_reseller',
          note,
        })
        .onConflict(['workspace_id', 'feature'])
        .merge(['note', 'user_id']);
      res.json({ ok: true });
    },
  );
}
