/**
 * Dashboard API for bookings (tenant router): services, staff (+ hours and
 * calendar connection), time off/holidays, bookings, availability, waitlist
 * and booking settings. Plus the Google OAuth callback (outside the tenant).
 */
import crypto from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../middleware/tenant.js';
import { audit } from '../../lib/audit.js';
import { encrypt, hmac, safeEqual } from '../../lib/crypto.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId, slugify } from '../../lib/ids.js';
import { getSetting, getSecret } from '../platform/settings.service.js';
import { googleOpenTo } from '../../lib/googleAccess.js';
import {
  bookingSettings,
  bookingSettingsSchema,
  hoursSchema,
  saveSettings,
} from '../commerce/settings.js';
import { calendarDriver, googleOAuth } from '../../adapters/calendar/index.js';
import { availability } from './availability.js';
import * as svc from './service.js';
import { formatTime } from './time.js';
import {
  applySchema,
  applySuggestion,
  applyTeam,
  applyTeamSchema,
  suggestSetup,
  suggestTeam,
} from './suggest.js';

const ULID = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const WS = z.object({ ws: ULID });
const SP = z.object({ ws: ULID, serviceId: ULID });
const STP = z.object({ ws: ULID, staffId: ULID });
const TP = z.object({ ws: ULID, timeOffId: ULID });
const BP = z.object({ ws: ULID, bookingId: ULID });
const minor = z.number().int().min(0).max(1e13);

const serviceSchema = z.object({
  name: z.string().trim().min(1).max(160),
  description: z.string().max(3000).nullish(),
  durationMin: z.number().int().min(5).max(720),
  bufferMin: z.number().int().min(0).max(240).default(0),
  price: minor.default(0),
  deposit: minor.default(0),
  location: z.string().trim().max(200).nullish(),
  status: z.enum(['active', 'hidden', 'archived']).default('active'),
  staffIds: z.array(ULID).max(50).default([]),
});
const staffSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.email().nullish(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullish(),
  hours: hoursSchema.nullish(),
  active: z.boolean().default(true),
  serviceIds: z.array(ULID).max(100).optional(),
});

const redirectUri = () => `${env.APP_URL.replace(/\/$/, '')}/oauth/google/calendar`;
const signState = (payload) => {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${hmac(env.SESSION_SECRET || 'dev-secret', body).slice(0, 43)}`;
};
const readState = (state) => {
  const [body, sig] = String(state ?? '').split('.');
  if (!body || !sig || !safeEqual(sig, hmac(env.SESSION_SECRET || 'dev-secret', body).slice(0, 43)))
    return null;
  const p = JSON.parse(Buffer.from(body, 'base64url').toString());
  return p.exp > Date.now() ? p : null;
};

async function byPublic(repo, table, id, what) {
  const row = await repo.table(table).where({ public_id: id }).first();
  if (!row) throw notFound(what);
  return row;
}

async function serviceStaffIds(serviceIds) {
  if (!serviceIds.length) return new Map();
  const rows = await db('service_staff as ss')
    .join('staff as s', 's.id', 'ss.staff_id')
    .whereIn('ss.service_id', serviceIds)
    .select('ss.service_id', 's.public_id');
  const m = new Map();
  for (const r of rows) m.set(r.service_id, [...(m.get(r.service_id) ?? []), r.public_id]);
  return m;
}

async function linkStaff(repo, wsId, serviceId, staffPublicIds) {
  await repo.table('service_staff').where({ service_id: serviceId }).delete();
  if (!staffPublicIds.length) return;
  const staff = await repo.table('staff').whereIn('public_id', staffPublicIds);
  if (staff.length !== new Set(staffPublicIds).size)
    throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
      details: { fields: { staffIds: 'Unknown team member' } },
    });
  await db('service_staff').insert(
    staff.map((s) => ({ workspace_id: wsId, service_id: serviceId, staff_id: s.id })),
  );
}

export function registerBookingRoutes(r) {
  // ---------------- services ----------------
  r.get('/services', requirePermission('workspace.read'), async (req, res) => {
    const rows = await req.ctx.repo
      .table('services')
      .whereNot('status', 'archived')
      .orderBy(['sort', 'name']);
    const links = await serviceStaffIds(rows.map((s) => s.id));
    res.json({ services: rows.map((s) => svc.serializeService(s, links.get(s.id) ?? [])) });
  });
  r.post(
    '/services',
    requirePermission('commerce.manage'),
    validate({ params: WS, body: serviceSchema }),
    async (req, res) => {
      const b = req.valid.body;
      let slug = slugify(b.name, 160) || 'service';
      if (await req.ctx.repo.table('services').where({ slug }).first('id'))
        slug = `${slug}-${Date.now().toString(36)}`;
      const id = newPublicId();
      const [rowId] = await req.ctx.repo.insert('services', {
        public_id: id,
        name: b.name,
        slug,
        description: b.description ?? null,
        duration_min: b.durationMin,
        buffer_min: b.bufferMin,
        price: b.price,
        deposit: Math.min(b.deposit, b.price || b.deposit),
        currency: req.ctx.workspace.currency ?? 'NGN',
        location: b.location ?? null,
        status: b.status,
      });
      await linkStaff(req.ctx.repo, req.ctx.workspace.id, rowId, b.staffIds);
      res.status(201).json({
        service: svc.serializeService(
          await req.ctx.repo.table('services').where({ id: rowId }).first(),
          b.staffIds,
        ),
      });
    },
  );
  r.put(
    '/services/:serviceId',
    requirePermission('commerce.manage'),
    validate({ params: SP, body: serviceSchema }),
    async (req, res) => {
      const s = await byPublic(req.ctx.repo, 'services', req.valid.params.serviceId, 'Service');
      const b = req.valid.body;
      await req.ctx.repo
        .table('services')
        .where({ id: s.id })
        .update({
          name: b.name,
          description: b.description ?? null,
          duration_min: b.durationMin,
          buffer_min: b.bufferMin,
          price: b.price,
          deposit: b.deposit,
          location: b.location ?? null,
          status: b.status,
        });
      await linkStaff(req.ctx.repo, req.ctx.workspace.id, s.id, b.staffIds);
      res.json({
        service: svc.serializeService(
          await req.ctx.repo.table('services').where({ id: s.id }).first(),
          b.staffIds,
        ),
      });
    },
  );
  r.delete(
    '/services/:serviceId',
    requirePermission('commerce.manage'),
    validate({ params: SP }),
    async (req, res) => {
      const s = await byPublic(req.ctx.repo, 'services', req.valid.params.serviceId, 'Service');
      await req.ctx.repo.table('services').where({ id: s.id }).update({ status: 'archived' });
      res.status(204).end();
    },
  );
  r.get(
    '/services/:serviceId/availability',
    requirePermission('workspace.read'),
    validate({
      params: SP,
      query: z.object({
        from: z.iso.date().optional(),
        days: z.coerce.number().int().min(1).max(31).default(7),
        staffId: ULID.optional(),
      }),
    }),
    async (req, res) => {
      const s = await byPublic(req.ctx.repo, 'services', req.valid.params.serviceId, 'Service');
      const q = req.valid.query;
      const staff = q.staffId
        ? await byPublic(req.ctx.repo, 'staff', q.staffId, 'Team member')
        : null;
      const allStaff = await req.ctx.repo.table('staff');
      const tz = req.ctx.workspace.timezone || 'UTC';
      const days = await availability(req.ctx.workspace, s, {
        from: q.from,
        days: q.days,
        staffId: staff?.id ?? null,
      });
      res.json({
        timezone: tz,
        days: days.map((d) => ({
          date: d.date,
          slots: d.slots.map((x) => ({
            start: x.start,
            label: formatTime(x.start, tz),
            staffId: allStaff.find((m) => m.id === x.staffId)?.public_id ?? null,
          })),
        })),
      });
    },
  );

  // ---------------- staff ----------------
  // Draft services + hours from the business's knowledge (D-190); nothing is saved until /apply.
  r.post(
    '/services/suggest',
    requirePermission('commerce.manage'),
    validate({ params: WS }),
    async (req, res) => {
      res.json({ suggestion: await suggestSetup(req.ctx.workspace) });
    },
  );
  r.post(
    '/services/suggest/apply',
    requirePermission('commerce.manage'),
    validate({ params: WS, body: applySchema }),
    async (req, res) => {
      const out = await applySuggestion(req.ctx.workspace, req.ctx.repo, req.valid.body);
      await audit(req, 'services.suggested', {
        meta: { added: out.added, hours: out.hoursSaved },
      });
      res.json(out);
    },
  );
  r.post(
    '/staff/suggest',
    requirePermission('commerce.manage'),
    validate({ params: WS }),
    async (req, res) => {
      res.json({ suggestion: await suggestTeam(req.ctx.workspace, req.ctx.user) });
    },
  );
  r.post(
    '/staff/suggest/apply',
    requirePermission('commerce.manage'),
    validate({ params: WS, body: applyTeamSchema }),
    async (req, res) => {
      const out = await applyTeam(req.ctx.workspace, req.ctx.repo, req.valid.body);
      await audit(req, 'staff.suggested', { meta: out });
      res.json(out);
    },
  );
  r.get('/staff', requirePermission('workspace.read'), async (req, res) => {
    const rows = await req.ctx.repo.table('staff').orderBy('name');
    const conns = await req.ctx.repo.table('calendar_connections');
    const links = await db('service_staff as ss')
      .join('services as s', 's.id', 'ss.service_id')
      .whereIn('ss.staff_id', rows.map((x) => x.id).concat(0))
      .select('ss.staff_id', 's.public_id');
    res.json({
      staff: rows.map((s) => {
        const c = conns.find((x) => x.staff_id === s.id);
        return {
          ...svc.serializeStaff(s),
          serviceIds: links.filter((l) => l.staff_id === s.id).map((l) => l.public_id),
          calendar: c
            ? {
                provider: c.provider,
                email: c.account_email,
                lastSyncedAt: c.last_synced_at,
                lastError: c.last_error,
              }
            : null,
        };
      }),
      googleConfigured: Boolean(
        (await getSetting('integrations')).google.clientId &&
        (await getSecret('integrations.google.clientSecret')) &&
        (await googleOpenTo('calendar', req.ctx.user)),
      ),
    });
  });
  r.post(
    '/staff',
    requirePermission('commerce.manage'),
    validate({ params: WS, body: staffSchema }),
    async (req, res) => {
      const b = req.valid.body;
      const id = newPublicId();
      const [rowId] = await req.ctx.repo.insert('staff', {
        public_id: id,
        name: b.name,
        email: b.email ?? null,
        color: b.color ?? null,
        hours: b.hours ? JSON.stringify(b.hours) : null,
        active: b.active,
      });
      if (b.serviceIds) {
        const svcs = await req.ctx.repo.table('services').whereIn('public_id', b.serviceIds);
        if (svcs.length)
          await db('service_staff').insert(
            svcs.map((s) => ({
              workspace_id: req.ctx.workspace.id,
              service_id: s.id,
              staff_id: rowId,
            })),
          );
      }
      res.status(201).json({
        staff: svc.serializeStaff(await req.ctx.repo.table('staff').where({ id: rowId }).first()),
      });
    },
  );
  r.put(
    '/staff/:staffId',
    requirePermission('commerce.manage'),
    validate({ params: STP, body: staffSchema }),
    async (req, res) => {
      const s = await byPublic(req.ctx.repo, 'staff', req.valid.params.staffId, 'Team member');
      const b = req.valid.body;
      await req.ctx.repo
        .table('staff')
        .where({ id: s.id })
        .update({
          name: b.name,
          email: b.email ?? null,
          color: b.color ?? null,
          hours: b.hours ? JSON.stringify(b.hours) : null,
          active: b.active,
        });
      if (b.serviceIds) {
        await req.ctx.repo.table('service_staff').where({ staff_id: s.id }).delete();
        const svcs = await req.ctx.repo.table('services').whereIn('public_id', b.serviceIds);
        if (svcs.length)
          await db('service_staff').insert(
            svcs.map((x) => ({
              workspace_id: req.ctx.workspace.id,
              service_id: x.id,
              staff_id: s.id,
            })),
          );
      }
      res.json({
        staff: svc.serializeStaff(await req.ctx.repo.table('staff').where({ id: s.id }).first()),
      });
    },
  );
  r.delete(
    '/staff/:staffId',
    requirePermission('commerce.manage'),
    validate({ params: STP }),
    async (req, res) => {
      const s = await byPublic(req.ctx.repo, 'staff', req.valid.params.staffId, 'Team member');
      await req.ctx.repo.table('staff').where({ id: s.id }).update({ active: false });
      res.status(204).end();
    },
  );

  // Calendar: start Google OAuth (or connect the demo calendar).
  r.post(
    '/staff/:staffId/calendar',
    requirePermission('commerce.manage'),
    validate({
      params: STP,
      body: z.object({ provider: z.enum(['google', 'demo']).default('google') }),
    }),
    async (req, res) => {
      const s = await byPublic(req.ctx.repo, 'staff', req.valid.params.staffId, 'Team member');
      if (req.valid.body.provider === 'demo') {
        if (env.DEMO_MODE === 'off')
          throw new AppError('DEMO_OFF', 'Demo calendars are off on this platform.', 422);
        await db.raw(
          'INSERT IGNORE INTO calendar_connections (public_id, workspace_id, staff_id, provider, account_email) VALUES (?,?,?,?,?)',
          [newPublicId(), req.ctx.workspace.id, s.id, 'demo', 'demo-calendar@calendar.example'],
        );
        const conn = await req.ctx.repo
          .table('calendar_connections')
          .where({ staff_id: s.id })
          .first();
        await svc.syncCalendar(conn);
        return res.json({ connected: true });
      }
      const cfg = (await getSetting('integrations')).google;
      const secret = await getSecret('integrations.google.clientSecret');
      if (!cfg.clientId || !secret || !(await googleOpenTo('calendar', req.ctx.user)))
        throw new AppError(
          'GOOGLE_NOT_CONFIGURED',
          'Google Calendar isn’t set up on this platform yet.',
          422,
        );
      const state = signState({
        ws: req.ctx.workspace.public_id,
        staff: s.public_id,
        user: req.ctx.user.public_id,
        n: crypto.randomBytes(6).toString('hex'),
        exp: Date.now() + 15 * 60_000,
      });
      res.json({ url: googleOAuth(cfg, secret).authUrl({ redirectUri: redirectUri(), state }) });
    },
  );
  r.delete(
    '/staff/:staffId/calendar',
    requirePermission('commerce.manage'),
    validate({ params: STP }),
    async (req, res) => {
      const s = await byPublic(req.ctx.repo, 'staff', req.valid.params.staffId, 'Team member');
      await req.ctx.repo.table('calendar_connections').where({ staff_id: s.id }).delete();
      await req.ctx.repo.table('calendar_busy').where({ staff_id: s.id }).delete();
      res.status(204).end();
    },
  );

  // ---------------- time off / holidays ----------------
  r.get('/time-off', requirePermission('workspace.read'), async (req, res) => {
    const rows = await req.ctx.repo
      .table('time_off')
      .where('ends_at', '>', new Date(Date.now() - 30 * 86400_000))
      .orderBy('starts_at');
    const staff = await req.ctx.repo.table('staff');
    res.json({
      timeOff: rows.map((t) => ({
        id: t.public_id,
        staffId: staff.find((s) => s.id === t.staff_id)?.public_id ?? null,
        startsAt: t.starts_at,
        endsAt: t.ends_at,
        reason: t.reason,
      })),
    });
  });
  r.post(
    '/time-off',
    requirePermission('commerce.manage'),
    validate({
      params: WS,
      body: z.object({
        staffId: ULID.nullish(),
        startsAt: z.iso.datetime(),
        endsAt: z.iso.datetime(),
        reason: z.string().trim().max(160).nullish(),
      }),
    }),
    async (req, res) => {
      const b = req.valid.body;
      if (new Date(b.endsAt) <= new Date(b.startsAt))
        throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', 422, {
          details: { fields: { endsAt: 'Must be after the start' } },
        });
      const staff = b.staffId
        ? await byPublic(req.ctx.repo, 'staff', b.staffId, 'Team member')
        : null;
      const id = newPublicId();
      await req.ctx.repo.insert('time_off', {
        public_id: id,
        staff_id: staff?.id ?? null,
        starts_at: new Date(b.startsAt),
        ends_at: new Date(b.endsAt),
        reason: b.reason ?? null,
      });
      res.status(201).json({
        timeOff: {
          id,
          staffId: b.staffId ?? null,
          startsAt: b.startsAt,
          endsAt: b.endsAt,
          reason: b.reason ?? null,
        },
      });
    },
  );
  r.delete(
    '/time-off/:timeOffId',
    requirePermission('commerce.manage'),
    validate({ params: TP }),
    async (req, res) => {
      const t = await byPublic(req.ctx.repo, 'time_off', req.valid.params.timeOffId, 'Time off');
      await req.ctx.repo.table('time_off').where({ id: t.id }).delete();
      res.status(204).end();
    },
  );

  // ---------------- bookings ----------------
  r.get(
    '/bookings',
    requirePermission('workspace.read'),
    validate({
      params: WS,
      query: z.object({
        from: z.iso.datetime().optional(),
        to: z.iso.datetime().optional(),
        status: z
          .enum(['upcoming', 'pending_deposit', 'confirmed', 'cancelled', 'completed', 'no_show'])
          .optional(),
        staffId: ULID.optional(),
        q: z.string().max(100).optional(),
      }),
    }),
    async (req, res) => {
      const q = req.valid.query;
      let query = req.ctx.repo.table('bookings');
      if (q.from) query = query.where('starts_at', '>=', new Date(q.from));
      if (q.to) query = query.where('starts_at', '<', new Date(q.to));
      if (q.status === 'upcoming')
        query = query
          .whereIn('status', ['confirmed', 'pending_deposit'])
          .where('starts_at', '>=', new Date());
      else if (q.status) query = query.where('status', q.status);
      if (q.staffId) {
        const s = await byPublic(req.ctx.repo, 'staff', q.staffId, 'Team member');
        query = query.where('staff_id', s.id);
      }
      if (q.q)
        query = query.where((w) =>
          w
            .where('customer_name', 'like', `%${q.q}%`)
            .orWhere('customer_phone', 'like', `%${q.q}%`)
            .orWhere('customer_email', 'like', `%${q.q}%`),
        );
      const rows = await query
        .orderBy('starts_at', q.status === 'upcoming' || q.from ? 'asc' : 'desc')
        .limit(300);
      const tz = req.ctx.workspace.timezone || 'UTC';
      const [services, staff] = await Promise.all([
        req.ctx.repo.table('services'),
        req.ctx.repo.table('staff'),
      ]);
      res.json({
        timezone: tz,
        bookings: rows.map((b) => {
          const s = services.find((x) => x.id === b.service_id);
          const m = staff.find((x) => x.id === b.staff_id);
          return {
            id: b.public_id,
            status: b.status,
            statusLabel: svc.STATUS_LABEL[b.status],
            startsAt: b.starts_at,
            endsAt: b.ends_at,
            service: s ? { id: s.public_id, name: s.name } : null,
            staff: m ? { id: m.public_id, name: m.name, color: m.color } : null,
            customer: { name: b.customer_name, phone: b.customer_phone },
            depositStatus: b.deposit_status,
            channel: b.channel,
          };
        }),
      });
    },
  );
  r.get(
    '/bookings/:bookingId',
    requirePermission('workspace.read'),
    validate({ params: BP }),
    async (req, res) => {
      const b = await svc.getBooking(req.ctx.repo, req.valid.params.bookingId);
      res.json({
        booking: await svc.serializeBooking(b, { tz: req.ctx.workspace.timezone || 'UTC' }),
      });
    },
  );
  r.post(
    '/bookings',
    requirePermission('inbox.reply'),
    validate({
      params: WS,
      body: z.object({
        serviceId: ULID,
        staffId: ULID.nullish(),
        start: z.iso.datetime(),
        customer: z.object({
          name: z.string().trim().min(1).max(160),
          phone: z.string().trim().max(32).nullish(),
          email: z.email().nullish(),
        }),
        notes: z.string().trim().max(1000).nullish(),
        requireDeposit: z.boolean().default(false),
      }),
    }),
    async (req, res) => {
      const b = req.valid.body;
      const s = await byPublic(req.ctx.repo, 'services', b.serviceId, 'Service');
      const staff = b.staffId
        ? await byPublic(req.ctx.repo, 'staff', b.staffId, 'Team member')
        : null;
      const { booking } = await svc.createBooking(req.ctx.workspace, {
        service: s,
        staffId: staff?.id ?? null,
        start: new Date(b.start),
        customer: b.customer,
        channel: 'dashboard',
        notes: b.notes,
        userId: req.ctx.user.id,
        skipDeposit: !b.requireDeposit,
      });
      res.status(201).json({
        booking: await svc.serializeBooking(booking, { tz: req.ctx.workspace.timezone || 'UTC' }),
      });
    },
  );
  r.post(
    '/bookings/:bookingId/action',
    requirePermission('inbox.reply'),
    validate({
      params: BP,
      body: z.discriminatedUnion('action', [
        z.object({
          action: z.literal('cancel'),
          reason: z.string().trim().max(300).nullish(),
          notify: z.boolean().default(true),
        }),
        z.object({
          action: z.literal('reschedule'),
          start: z.iso.datetime(),
          staffId: ULID.nullish(),
        }),
        z.object({ action: z.literal('complete') }),
        z.object({ action: z.literal('no_show') }),
      ]),
    }),
    async (req, res) => {
      const b = await svc.getBooking(req.ctx.repo, req.valid.params.bookingId);
      const body = req.valid.body;
      let fresh;
      if (body.action === 'cancel')
        fresh = await svc.cancelBooking(req.ctx.workspace, b, {
          by: 'business',
          reason: body.reason,
          notify: body.notify,
        });
      else if (body.action === 'reschedule') {
        const staff = body.staffId
          ? await byPublic(req.ctx.repo, 'staff', body.staffId, 'Team member')
          : null;
        fresh = await svc.rescheduleBooking(req.ctx.workspace, b, new Date(body.start), {
          by: 'business',
          staffId: staff?.id,
        });
      } else
        fresh = await svc.setBookingOutcome(
          req.ctx.workspace,
          b,
          body.action === 'complete' ? 'completed' : 'no_show',
        );
      await audit(req, `booking.${body.action}`, { targetType: 'booking', targetId: b.public_id });
      res.json({
        booking: await svc.serializeBooking(fresh, { tz: req.ctx.workspace.timezone || 'UTC' }),
      });
    },
  );

  r.get('/waitlist', requirePermission('workspace.read'), async (req, res) => {
    const rows = await req.ctx.repo
      .table('waitlist')
      .join('services', 'services.id', 'waitlist.service_id')
      .join('contacts', 'contacts.id', 'waitlist.contact_id')
      .where('waitlist.date', '>=', new Date().toISOString().slice(0, 10))
      .orderBy('waitlist.date')
      .select(
        'waitlist.public_id',
        'waitlist.date',
        'waitlist.notified_at',
        'services.name as service',
        'contacts.name as contact',
        'contacts.public_id as contact_id',
      );
    res.json({
      waitlist: rows.map((w) => ({
        id: w.public_id,
        date: w.date,
        service: w.service,
        contact: { id: w.contact_id, name: w.contact },
        notifiedAt: w.notified_at,
      })),
    });
  });

  r.get('/bookings-settings', requirePermission('workspace.read'), async (req, res) => {
    res.json({
      settings: bookingSettings(req.ctx.workspace),
      timezone: req.ctx.workspace.timezone,
      pageUrl: `/book/${req.ctx.workspace.slug}`,
    });
  });
  r.put(
    '/bookings-settings',
    requirePermission('commerce.manage'),
    validate({ params: WS, body: bookingSettingsSchema }),
    async (req, res) => {
      res.json({ settings: await saveSettings(req.ctx.workspace, 'bookings', req.valid.body) });
    },
  );
}

/** GET /oauth/google/calendar?code&state: finish connecting a staff member's Google Calendar. */
export const calendarOAuthRouter = express.Router();

/** GET /oauth/hubspot?code&state: finish connecting HubSpot (D-125). */
calendarOAuthRouter.get('/hubspot', async (req, res) => {
  const { readState, finishConnect } = await import('../integrations/hubspot.js');
  const state = readState(req.query.state);
  const back = (ws, msg) =>
    res.redirect(`/app/w/${ws ?? ''}/integrations?hubspot=${encodeURIComponent(msg)}`);
  if (!state)
    return res
      .status(400)
      .send('This link expired. Go back to the dashboard and try connecting again.');
  if (req.query.error) return back(state.ws, 'cancelled');
  try {
    await finishConnect(state, req.query.code);
    back(state.ws, 'connected');
  } catch (err) {
    back(state.ws, `error:${String(err.message).slice(0, 120)}`);
  }
});
/** GET /oauth/google/business?code&state: finish connecting Google Business Profile (D-134). */
calendarOAuthRouter.get('/google/business', async (req, res) => {
  const g = await import('../reviews/google.js');
  const state = g.readState(req.query.state);
  const back = (ws, msg) =>
    res.redirect(`/app/w/${ws ?? ''}/reviews?google=${encodeURIComponent(msg)}`);
  if (!state || state.kind !== g.PROVIDER)
    return res
      .status(400)
      .send('This link expired. Go back to the dashboard and try connecting again.');
  if (req.query.error) return back(state.ws, 'cancelled');
  try {
    await g.finishConnect(state, req.query.code);
    back(state.ws, 'connected');
  } catch (err) {
    back(state.ws, `error:${String(err.message).slice(0, 120)}`);
  }
});
calendarOAuthRouter.get('/google/calendar', async (req, res) => {
  const state = readState(req.query.state);
  const back = (ws, msg) =>
    res.redirect(`/app/w/${ws ?? ''}/bookings/team?calendar=${encodeURIComponent(msg)}`);
  if (!state)
    return res
      .status(400)
      .send('This link expired. Go back to the dashboard and try connecting again.');
  if (req.query.error) return back(state.ws, 'cancelled');
  try {
    const ws = await db('workspaces').where({ public_id: state.ws }).first();
    const user = await db('users').where({ public_id: state.user }).first('id');
    const member =
      ws && user
        ? await db('workspace_members')
            .where({ workspace_id: ws.id, user_id: user.id })
            .whereIn('role', ['owner', 'admin'])
            .first()
        : null;
    const staff = ws
      ? await db('staff').where({ workspace_id: ws.id, public_id: state.staff }).first()
      : null;
    if (!member || !staff) return res.status(403).send('Not allowed.');
    const cfg = (await getSetting('integrations')).google;
    const secret = await getSecret('integrations.google.clientSecret');
    const tokens = await googleOAuth(cfg, secret).exchange(
      String(req.query.code ?? ''),
      redirectUri(),
    );
    const existing = await db('calendar_connections').where({ staff_id: staff.id }).first();
    const row = {
      provider: 'google',
      credentials_enc: encrypt(JSON.stringify({ refreshToken: tokens.refreshToken })),
      calendar_id: 'primary',
      last_error: null,
    };
    if (existing) await db('calendar_connections').where({ id: existing.id }).update(row);
    else
      await db('calendar_connections').insert({
        ...row,
        public_id: newPublicId(),
        workspace_id: ws.id,
        staff_id: staff.id,
      });
    const conn = await db('calendar_connections').where({ staff_id: staff.id }).first();
    const driver = await calendarDriver(conn, cfg, secret);
    const acct = await driver.account().catch(() => ({ email: null }));
    await db('calendar_connections').where({ id: conn.id }).update({ account_email: acct.email });
    await svc.syncCalendar(conn).catch(() => {});
    back(state.ws, 'connected');
  } catch (err) {
    back(state.ws, `error:${String(err.message).slice(0, 120)}`);
  }
});
