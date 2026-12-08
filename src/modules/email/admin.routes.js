/**
 * Admin → Business Email (Phase 9B): provider status and a live test, the review queue of domains paused
 * by abuse protection (clear or suspend), and the reseller waitlist.
 */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { requirePlatform } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { audit } from '../../lib/audit.js';
import { AppError, notFound } from '../../lib/errors.js';
import { getSetting } from '../platform/settings.service.js';
import { notifyWorkspace } from '../notifications/service.js';
import { mailDriver, SENDING_PROVIDERS } from '../../adapters/mail/index.js';
import { emailLink } from './links.js';
import { eventsToken } from './webhooks.js';
import { env } from '../../config/env.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);

export function registerAdminEmailRoutes(r) {
  r.get('/email', requirePlatform('admin.settings.read'), async (req, res) => {
    const cfg = await getSetting('businessEmail');
    const providers = [];
    for (const name of SENDING_PROVIDERS.filter((p) => p !== 'mock')) {
      const d = await mailDriver(name, { strict: false }).catch(() => null);
      providers.push({ name, configured: Boolean(d && !d.isMock) });
    }
    const counts = await db('email_domains').select('status').count({ n: '*' }).groupBy('status');
    const queue = await db('email_domains as d')
      .join('workspaces as w', 'w.id', 'd.workspace_id')
      .whereNotNull('d.sending_paused_at')
      .orderBy('d.sending_paused_at', 'desc')
      .limit(100)
      .select('d.*', 'w.name as workspace', 'w.public_id as workspace_id_public');
    const since = new Date(Date.now() - 7 * 86_400_000);
    const stats = queue.length
      ? await db('email_messages as m')
          .join('email_threads as t', 't.id', 'm.thread_id')
          .whereIn(
            't.domain_id',
            queue.map((d) => d.id),
          )
          .where('m.direction', 'out')
          .where('m.created_at', '>=', since)
          .groupBy('t.domain_id')
          .select(
            't.domain_id',
            db.raw('COUNT(*) as sent'),
            db.raw("SUM(m.status = 'bounced') as bounced"),
            db.raw("SUM(m.status = 'complained') as complained"),
          )
      : [];
    const waitlist = await db('feature_waitlist as f')
      .join('workspaces as w', 'w.id', 'f.workspace_id')
      .where('f.feature', 'email_reseller')
      .orderBy('f.created_at', 'desc')
      .limit(200)
      .select('w.name as workspace', 'f.note', 'f.created_at');
    const inboundLog = await db('email_inbound_log').orderBy('id', 'desc').limit(30);
    res.json({
      inboundLog: inboundLog.map((x) => ({
        provider: x.provider,
        result: x.result,
        recipient: x.recipient,
        sender: x.sender,
        detail: x.detail,
        at: x.created_at,
      })),
      inboundUrl: `${env.APP_URL}/webhooks/email/${cfg.inboundProvider}`,
      sendingProvider: cfg.sendingProvider,
      inboundProvider: cfg.inboundProvider,
      providers,
      // Brevo can't sign its event webhooks, so its URL carries a secret token.
      brevoEventsUrl: `${env.APP_URL}/webhooks/email/events/brevo/${eventsToken()}`,
      domains: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])),
      queue: queue.map((d) => {
        const s = stats.find((x) => x.domain_id === d.id) ?? {};
        return {
          id: d.public_id,
          domain: d.domain,
          workspace: d.workspace,
          workspaceId: d.workspace_id_public,
          reason: d.pause_reason,
          status: d.review_status,
          note: d.review_note,
          pausedAt: d.sending_paused_at,
          sent7d: Number(s.sent ?? 0),
          bounced7d: Number(s.bounced ?? 0),
          complained7d: Number(s.complained ?? 0),
        };
      }),
      waitlist: waitlist.map((w) => ({ workspace: w.workspace, note: w.note, at: w.created_at })),
    });
  });

  r.post(
    '/email/domains/:id/review',
    requirePlatform('admin.workspaces.write'),
    validate({
      params: z.object({ id: ULID }),
      body: z.object({
        action: z.enum(['clear', 'suspend']),
        note: z.string().trim().max(500).optional().default(''),
      }),
    }),
    async (req, res) => {
      const d = await db('email_domains').where({ public_id: req.valid.params.id }).first();
      if (!d) throw notFound('Email domain');
      const { action, note } = req.valid.body;
      if (action === 'clear') {
        // Cleared domains skip automatic re-pausing until staff change their mind (review_status 'cleared').
        await db('email_domains')
          .where({ id: d.id })
          .update({
            sending_paused_at: null,
            pause_reason: null,
            review_status: 'cleared',
            review_note: note || null,
            status: d.dns_ok_at ? 'active' : 'verifying',
          });
      } else {
        await db('email_domains')
          .where({ id: d.id })
          .update({
            sending_paused_at: d.sending_paused_at ?? new Date(),
            review_status: 'suspended',
            review_note: note || null,
            status: 'paused',
          });
      }
      await notifyWorkspace(d.workspace_id, ['owner', 'admin'], {
        type: 'email_ready',
        title:
          action === 'clear'
            ? `Sending from ${d.domain} is back on`
            : `Sending from ${d.domain} is suspended`,
        body:
          action === 'clear'
            ? 'Our team reviewed your domain. You can send email again.'
            : note || 'Please contact support.',
        link: await emailLink(d.workspace_id, `domains/${d.public_id}`),
      });
      await audit(req, `admin.email.${action}`, {
        targetType: 'email_domain',
        targetId: d.public_id,
        workspaceId: d.workspace_id,
        meta: { note },
      });
      res.json({ ok: true });
    },
  );

  r.post(
    '/email/providers/:provider/test',
    requirePlatform('admin.settings.write'),
    validate({ params: z.object({ provider: z.enum(SENDING_PROVIDERS) }) }),
    async (req, res) => {
      const driver = await mailDriver(req.valid.params.provider, { strict: false });
      if (!driver) throw new AppError('NOT_CONFIGURED', 'Add this provider’s keys first.', 422);
      try {
        res.json(await driver.verify());
      } catch (err) {
        throw new AppError('PROVIDER_ERROR', `The provider said: ${err.message}`, 422);
      }
    },
  );
}
