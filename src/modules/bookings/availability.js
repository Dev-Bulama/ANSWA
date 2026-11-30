/**
 * Slot engine. For each day and staff member: working hours (staff's own or
 * the business's), minus holidays/time off, existing bookings (with buffers),
 * unpaid holds that haven't expired, and busy time from connected calendars.
 * Slots start every `slotStep` minutes and must fit the service duration.
 */
import { db } from '../../db/knex.js';
import { bookingSettings } from '../commerce/settings.js';
import { addDays, todayIn, zonedParts, zonedToUtc } from './time.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const overlaps = (a0, a1, b0, b1) => a0 < b1 && b0 < a1;

/** Staff who can do a service (all active staff when none are linked). */
export async function staffFor(service) {
  const linked = await db('service_staff as ss')
    .join('staff as s', 's.id', 'ss.staff_id')
    .where('ss.service_id', service.id)
    .where('s.active', true)
    .select('s.*');
  if (linked.length) return linked;
  return db('staff').where({ workspace_id: service.workspace_id, active: true });
}

/**
 * @returns {Promise<Array<{date:string, slots:Array<{start:Date,end:Date,staffId:number}>}>>}
 */
export async function availability(
  ws,
  service,
  { from = null, days = 7, staffId = null, now = new Date(), excludeBookingId = null } = {},
) {
  const settings = bookingSettings(ws);
  const tz = ws.timezone || 'UTC';
  const start = from ?? todayIn(tz, now);
  const lastDay = addDays(todayIn(tz, now), settings.maxDaysAhead);
  let staff = await staffFor(service);
  if (staffId) staff = staff.filter((s) => s.id === staffId);
  const rangeStart = zonedToUtc(start, '00:00', tz);
  const rangeEnd = zonedToUtc(addDays(start, days), '00:00', tz);
  const ids = staff.map((s) => s.id);
  const [timeOff, bookings, busy] = await Promise.all([
    db('time_off')
      .where({ workspace_id: ws.id })
      .where((w) => w.whereNull('staff_id').orWhereIn('staff_id', ids.length ? ids : [0]))
      .where('starts_at', '<', rangeEnd)
      .where('ends_at', '>', rangeStart),
    db('bookings as b')
      .join('services as sv', 'sv.id', 'b.service_id')
      .where('b.workspace_id', ws.id)
      .whereIn('b.status', ['confirmed', 'pending_deposit', 'completed'])
      .where((w) =>
        w.whereNot('b.status', 'pending_deposit').orWhere('b.hold_expires_at', '>', now),
      )
      .modify((q) => excludeBookingId && q.whereNot('b.id', excludeBookingId))
      .where('b.starts_at', '<', new Date(rangeEnd.getTime() + 86400_000))
      .where('b.ends_at', '>', new Date(rangeStart.getTime() - 86400_000))
      .select('b.staff_id', 'b.starts_at', 'b.ends_at', 'sv.buffer_min'),
    db('calendar_busy')
      .whereIn('staff_id', ids.length ? ids : [0])
      .where('starts_at', '<', rangeEnd)
      .where('ends_at', '>', rangeStart),
  ]);
  const earliest = new Date(now.getTime() + settings.minNoticeHours * 3600_000);
  const dur = service.duration_min * 60_000;
  const buf = service.buffer_min * 60_000;
  const step = settings.slotStep * 60_000;
  const out = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(start, i);
    if (date > lastDay) break;
    const weekday = zonedParts(zonedToUtc(date, '12:00', tz), tz).weekday;
    const slots = new Map(); // start ms → staff id (first free staff, least booked)
    const load = (sid) =>
      bookings.filter(
        (b) => b.staff_id === sid && zonedParts(new Date(b.starts_at), tz).date === date,
      ).length;
    const ordered = [...staff].sort((a, b) => load(a.id) - load(b.id));
    for (const s of ordered.length ? ordered : [{ id: null, hours: null }]) {
      const hours = (json(s.hours) ?? settings.hours)[weekday] ?? [];
      for (const [from_, to] of hours) {
        const w0 = zonedToUtc(date, from_, tz).getTime();
        const w1 = zonedToUtc(date, to, tz).getTime();
        for (let t = w0; t + dur <= w1; t += step) {
          if (t < earliest.getTime() || slots.has(t)) continue;
          const t1 = t + dur;
          const blocked =
            timeOff.some(
              (o) =>
                (o.staff_id == null || o.staff_id === s.id) &&
                overlaps(t, t1, +new Date(o.starts_at), +new Date(o.ends_at)),
            ) ||
            bookings.some(
              (b) =>
                (b.staff_id == null || s.id == null || b.staff_id === s.id) &&
                // Each booking keeps its own buffer after it; ours must fit before the next one.
                overlaps(
                  t,
                  t1 + buf,
                  +new Date(b.starts_at),
                  +new Date(b.ends_at) + b.buffer_min * 60_000,
                ),
            ) ||
            busy.some(
              (b) =>
                b.staff_id === s.id &&
                overlaps(t, t1, +new Date(b.starts_at), +new Date(b.ends_at)),
            );
          if (!blocked) slots.set(t, s.id);
        }
      }
    }
    out.push({
      date,
      slots: [...slots.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([t, sid]) => ({ start: new Date(t), end: new Date(t + dur), staffId: sid })),
    });
  }
  return out;
}

/** Is this exact start time free (for that staff, or any staff)? Returns the staff id that can take it. */
export async function slotFree(
  ws,
  service,
  start,
  { staffId = null, excludeBookingId = null, now = new Date() } = {},
) {
  const tz = ws.timezone || 'UTC';
  const date = zonedParts(start, tz).date;
  const [day] = await availability(ws, service, {
    from: date,
    days: 1,
    staffId,
    now,
    excludeBookingId,
  });
  const hit = day?.slots.find((s) => s.start.getTime() === start.getTime());
  return hit ? { staffId: hit.staffId } : null;
}

/** First N free slots from now (for chat buttons). */
export async function nextSlots(ws, service, n = 3, opts = {}) {
  const days = await availability(ws, service, { days: 14, ...opts });
  return days.flatMap((d) => d.slots).slice(0, n);
}
