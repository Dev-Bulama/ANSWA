/**
 * Integrations hub (/api/w/:ws/integrations, /webhooks) and notification
 * preferences, registered on the tenant router.
 */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { audit } from '../../lib/audit.js';
import { AppError, notFound } from '../../lib/errors.js';
import { assertSafeUrl } from '../../lib/ssrf.js';
import { encrypt } from '../../lib/crypto.js';
import { env } from '../../config/env.js';
import { EVENTS, CHANNELS, prefsFor, setPrefs } from '../notifications/service.js';
import * as hooks from './webhooks.js';
import { boxSchema, boxStatus, resetBox, saveBox } from '../commerce/orders-box.js';
import { connectSheets, publicIntegration, SHEETS_EVENTS } from './sheets.js';
import {
  DIRECTIONS,
  connectDemo,
  connectUrl,
  disconnectHubspot,
  hubspotOverview,
  syncNow,
  updateHubspot,
} from './hubspot.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const W = z.object({ ws: ULID, webhookId: ULID });
const eventKeys = Object.keys(hooks.WEBHOOK_EVENTS);

const httpsUrl = z
  .url({ protocol: /^https?$/ })
  .max(1000)
  .refine(
    (u) => env.NODE_ENV !== 'production' || u.startsWith('https://'),
    'Use an https:// address',
  );

/** Catalogue shown on the Integrations page (status filled in per workspace). */
const CATALOGUE = [
  {
    key: 'webhooks',
    name: 'Webhooks',
    category: 'Automation',
    description: 'Send events to any app: Zapier, Make, n8n or your own server.',
  },
  {
    key: 'zapier',
    name: 'Zapier',
    category: 'Automation',
    description: 'Use a “Webhooks by Zapier” Catch Hook as the webhook address.',
    via: 'webhooks',
  },
  {
    key: 'make',
    name: 'Make',
    category: 'Automation',
    description: 'Use a Make “Custom webhook” as the webhook address.',
    via: 'webhooks',
  },
  {
    key: 'google_sheets',
    name: 'Google Sheets',
    category: 'CRM & data',
    description: 'Add a row for every new lead, contact or won deal.',
  },
  {
    key: 'hubspot',
    name: 'HubSpot',
    category: 'CRM & data',
    description: 'Two-way contact sync: new leads go to HubSpot, HubSpot contacts come here.',
  },
  {
    key: 'whatsapp',
    name: 'WhatsApp Business',
    category: 'Channels',
    description:
      'Your AI answers on WhatsApp: official API, one-click sign-up or your own provider.',
    to: 'channels',
  },
  {
    key: 'paystack',
    name: 'Paystack',
    category: 'Payments',
    description: 'Payment links and checkout in chat, shop and bookings.',
    to: 'settings/payments',
  },
  {
    key: 'flutterwave',
    name: 'Flutterwave',
    category: 'Payments',
    description: 'Payment links and checkout in chat, shop and bookings.',
    to: 'settings/payments',
  },
  {
    key: 'stripe',
    name: 'Stripe',
    category: 'Payments',
    description: 'Card payments in chat, shop and bookings.',
    to: 'settings/payments',
  },
  {
    key: 'paypal',
    name: 'PayPal',
    category: 'Payments',
    description: 'PayPal and card payments in US dollars, pounds, euros and more.',
    to: 'settings/payments',
  },
  {
    key: 'google_calendar',
    name: 'Google Calendar',
    category: 'Scheduling',
    description:
      'Each team member’s bookings sync with their Google Calendar, busy times included.',
    to: 'bookings/team',
  },
];

export function registerIntegrationRoutes(r) {
  r.get('/integrations', requirePermission('settings.manage'), async (req, res) => {
    const repo = req.ctx.repo;
    const [count, sheets, whatsapp, payments, calendars, hubspot] = await Promise.all([
      repo.table('webhooks').where({ enabled: true }).count({ n: '*' }).first(),
      repo.table('integrations').where({ provider: 'google_sheets' }).first(),
      repo
        .table('channels')
        .where({ type: 'whatsapp' })
        .whereNot('status', 'disconnected')
        .first('id'),
      repo.table('payment_accounts').where({ status: 'active' }).pluck('provider'),
      repo.table('calendar_connections').where({ provider: 'google' }).count({ n: '*' }).first(),
      hubspotOverview(req.ctx.workspace),
    ]);
    const live = {
      whatsapp: Boolean(whatsapp),
      paystack: payments.includes('paystack'),
      flutterwave: payments.includes('flutterwave'),
      stripe: payments.includes('stripe'),
      paypal: payments.includes('paypal'),
      google_calendar: Number(calendars.n) > 0,
    };
    res.json({
      integrations: CATALOGUE.map((c) => ({
        ...c,
        status:
          c.key === 'webhooks' || c.via
            ? Number(count.n)
              ? 'connected'
              : 'available'
            : c.key === 'google_sheets'
              ? sheets
                ? sheets.status
                : 'available'
              : c.key === 'hubspot'
                ? (hubspot.integration?.status ?? 'available')
                : c.comingSoon
                  ? 'coming_soon'
                  : live[c.key]
                    ? 'connected'
                    : 'available',
      })),
      webhookEvents: Object.entries(hooks.WEBHOOK_EVENTS).map(([key, v]) => ({
        key,
        label: v.label,
      })),
      upcomingEvents: hooks.UPCOMING_EVENTS,
      sheets: {
        integration: publicIntegration(sheets),
        events: Object.entries(SHEETS_EVENTS).map(([key, label]) => ({ key, label })),
        demoAvailable: env.DEMO_MODE !== 'off',
      },
      hubspot,
    });
  });

  // ---- Orders box on the business's own website (D-208) ----
  const OB = requirePermission('settings.manage');
  r.get('/integrations/orders-box', OB, async (req, res) => {
    res.json({ box: await boxStatus(req.ctx.workspace) });
  });
  r.put('/integrations/orders-box', OB, validate({ body: boxSchema }), async (req, res) => {
    const box = await saveBox(req.ctx.workspace, req.valid.body);
    await audit(req, 'orders_box.updated', {
      meta: {
        enabled: box.enabled,
        domains: box.domains,
        codeChanged: Boolean(req.valid.body.code),
      },
    });
    res.json({ box });
  });
  r.post(
    '/integrations/orders-box/reset',
    OB,
    validate({ body: z.object({ newKey: z.boolean().default(false) }) }),
    async (req, res) => {
      const box = await resetBox(req.ctx.workspace, req.valid.body);
      await audit(req, 'orders_box.reset', { meta: req.valid.body });
      res.json({ box });
    },
  );

  // ---- HubSpot (D-125) ----
  const HS = requirePermission('settings.manage');
  r.get('/integrations/hubspot', HS, async (req, res) => {
    res.json(await hubspotOverview(req.ctx.workspace));
  });
  r.post(
    '/integrations/hubspot/connect',
    HS,
    validate({ body: z.object({ demo: z.boolean().default(false) }) }),
    async (req, res) => {
      if (req.valid.body.demo) {
        const integration = await connectDemo(req.ctx.workspace);
        await audit(req, 'integration.connected', { meta: { provider: 'hubspot', demo: true } });
        return res.json({ integration });
      }
      res.json({ url: await connectUrl(req.ctx.workspace, req.ctx.user) });
    },
  );
  r.patch(
    '/integrations/hubspot',
    HS,
    validate({ body: z.object({ direction: z.enum(DIRECTIONS) }) }),
    async (req, res) => {
      res.json({ integration: await updateHubspot(req.ctx.workspace, req.valid.body) });
    },
  );
  r.post('/integrations/hubspot/sync', HS, async (req, res) => {
    res.status(202).json({ integration: await syncNow(req.ctx.workspace) });
  });
  r.delete('/integrations/hubspot', HS, async (req, res) => {
    await disconnectHubspot(req.ctx.workspace);
    await audit(req, 'integration.disconnected', { meta: { provider: 'hubspot' } });
    res.json({ ok: true });
  });

  // ---- webhooks ----
  const body = z.object({
    url: httpsUrl,
    description: z.string().trim().max(160).optional(),
    events: z.array(z.enum(eventKeys)).min(1, 'Pick at least one event').max(eventKeys.length),
  });
  const checkUrl = (url) => {
    try {
      assertSafeUrl(url);
    } catch {
      throw new AppError('VALIDATION_FAILED', 'That address can’t receive webhooks', 422, {
        details: { fields: { url: 'Use a public internet address' } },
      });
    }
  };
  r.get('/webhooks', requirePermission('settings.manage'), async (req, res) => {
    res.json({
      webhooks: (await req.ctx.repo.table('webhooks').orderBy('id')).map(hooks.publicWebhook),
    });
  });
  r.post(
    '/webhooks',
    requirePermission('settings.manage'),
    validate({ body }),
    async (req, res) => {
      checkUrl(req.valid.body.url);
      if (Number((await req.ctx.repo.table('webhooks').count({ n: '*' }).first()).n) >= 20)
        throw new AppError('LIMIT', 'Up to 20 webhooks per workspace.', 422);
      const { webhook, secret } = await hooks.createWebhook(req.ctx.repo, req.valid.body);
      await audit(req, 'webhook.created', {
        targetType: 'webhook',
        targetId: webhook.public_id,
        meta: { url: webhook.url },
      });
      res.status(201).json({ webhook: hooks.publicWebhook(webhook), secret });
    },
  );
  const load = async (req) => {
    const w = await req.ctx.repo.findByPublicId('webhooks', req.valid.params.webhookId);
    if (!w) throw notFound('Webhook');
    return w;
  };
  r.patch(
    '/webhooks/:webhookId',
    requirePermission('settings.manage'),
    validate({ params: W, body: body.partial().extend({ enabled: z.boolean().optional() }) }),
    async (req, res) => {
      const w = await load(req);
      const b = req.valid.body;
      if (b.url) checkUrl(b.url);
      const row = {};
      if (b.url) row.url = b.url;
      if (b.description !== undefined) row.description = b.description || null;
      if (b.events) row.events = JSON.stringify(b.events);
      if (b.enabled !== undefined)
        Object.assign(row, {
          enabled: b.enabled,
          ...(b.enabled ? { failure_count: 0, disabled_at: null } : {}),
        });
      await req.ctx.repo.table('webhooks').where({ id: w.id }).update(row);
      res.json({ webhook: hooks.publicWebhook(await load(req)) });
    },
  );
  r.delete(
    '/webhooks/:webhookId',
    requirePermission('settings.manage'),
    validate({ params: W }),
    async (req, res) => {
      const w = await load(req);
      await req.ctx.repo.table('webhooks').where({ id: w.id }).delete();
      await audit(req, 'webhook.deleted', { targetType: 'webhook', targetId: w.public_id });
      res.json({ ok: true });
    },
  );
  r.post(
    '/webhooks/:webhookId/rotate-secret',
    requirePermission('settings.manage'),
    validate({ params: W }),
    async (req, res) => {
      const w = await load(req);
      const secret = hooks.newSecret();
      await req.ctx.repo
        .table('webhooks')
        .where({ id: w.id })
        .update({ secret_enc: encrypt(secret) });
      await audit(req, 'webhook.secret_rotated', { targetType: 'webhook', targetId: w.public_id });
      res.json({ secret });
    },
  );
  r.post(
    '/webhooks/:webhookId/test',
    requirePermission('settings.manage'),
    rateLimit({ name: 'webhook-test', limit: 20, windowSec: 600, key: (req) => req.params.ws }),
    validate({ params: W }),
    async (req, res) => {
      const w = await load(req);
      const id = await hooks.queueDelivery(req.ctx.workspace.id, w, 'test', {
        message: 'This is a test event. Your webhook is set up correctly.',
      });
      res.status(202).json({ deliveryId: id });
    },
  );
  r.get(
    '/webhooks/:webhookId/deliveries',
    requirePermission('settings.manage'),
    validate({ params: W }),
    async (req, res) => {
      const w = await load(req);
      const rows = await req.ctx.repo
        .table('webhook_deliveries')
        .where({ webhook_id: w.id })
        .orderBy('id', 'desc')
        .limit(50);
      res.json({
        deliveries: rows.map((d) => ({
          id: d.public_id,
          event: d.event,
          status: d.status,
          attempts: d.attempts,
          responseStatus: d.response_status,
          responseBody: d.response_body,
          durationMs: d.duration_ms,
          payload: typeof d.payload === 'string' ? JSON.parse(d.payload) : d.payload,
          createdAt: d.created_at,
          updatedAt: d.updated_at,
        })),
      });
    },
  );
  r.post(
    '/webhooks/:webhookId/deliveries/:deliveryId/redeliver',
    requirePermission('settings.manage'),
    validate({ params: W.extend({ deliveryId: ULID }) }),
    async (req, res) => {
      const w = await load(req);
      const d = await req.ctx.repo
        .table('webhook_deliveries')
        .where({ webhook_id: w.id, public_id: req.valid.params.deliveryId })
        .first();
      if (!d) throw notFound('Delivery');
      const payload = typeof d.payload === 'string' ? JSON.parse(d.payload) : d.payload;
      res.status(202).json({
        deliveryId: await hooks.queueDelivery(req.ctx.workspace.id, w, d.event, payload.data),
      });
    },
  );

  // ---- Google Sheets ----
  r.put(
    '/integrations/google-sheets',
    requirePermission('settings.manage'),
    rateLimit({ name: 'sheets-connect', limit: 10, windowSec: 600, key: (req) => req.params.ws }),
    validate({
      body: z.object({
        serviceAccount: z.string().max(10_000).optional(),
        demo: z.boolean().optional(),
        spreadsheetId: z
          .string()
          .trim()
          .regex(
            /^[A-Za-z0-9_-]{10,100}$/,
            'Paste the ID from the sheet’s address (between /d/ and /edit)',
          ),
        sheetName: z.string().trim().min(1).max(100).default('Sheet1'),
        events: z.array(z.enum(Object.keys(SHEETS_EVENTS))).min(1, 'Pick at least one event'),
      }),
    }),
    async (req, res) => {
      if (req.valid.body.demo && env.DEMO_MODE === 'off')
        throw new AppError('DEMO_OFF', 'The demo sheet isn’t available on this platform.', 422);
      const i = await connectSheets(req.ctx.repo, req.valid.body);
      await audit(req, 'integration.connected', { meta: { provider: 'google_sheets' } });
      res.json({ integration: publicIntegration(i) });
    },
  );
  r.delete(
    '/integrations/google-sheets',
    requirePermission('settings.manage'),
    async (req, res) => {
      const n = await req.ctx.repo
        .table('integrations')
        .where({ provider: 'google_sheets' })
        .delete();
      if (!n) throw notFound('Integration');
      await audit(req, 'integration.disconnected', { meta: { provider: 'google_sheets' } });
      res.json({ ok: true });
    },
  );

  // ---- notification preferences (per user, per workspace) ----
  r.get('/notification-prefs', async (req, res) => {
    const subs = await db('push_subscriptions')
      .where({ user_id: req.ctx.user.id })
      .count({ n: '*' })
      .first();
    res.json({
      events: EVENTS.map(({ key, label }) => ({ key, label })),
      channels: CHANNELS,
      prefs: await prefsFor(req.ctx.user.id, req.ctx.workspace.id),
      pushDevices: Number(subs.n),
    });
  });
  r.put(
    '/notification-prefs',
    validate({
      body: z.object({
        prefs: z.record(z.string().max(64), z.partialRecord(z.enum(CHANNELS), z.boolean())),
      }),
    }),
    async (req, res) => {
      await setPrefs(req.ctx.user.id, req.ctx.workspace.id, req.valid.body.prefs);
      res.json({ prefs: await prefsFor(req.ctx.user.id, req.ctx.workspace.id) });
    },
  );
}
