/**
 * Bookings: create (from chat, the hosted page or the dashboard), deposits,
 * confirmation/reminder/cancellation messages, reschedule and cancel (by the
 * customer via their manage link or chat, or by the team), no-shows,
 * waitlist and calendar sync.
 */
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { AppError, notFound } from '../../lib/errors.js';
import { emit } from '../../lib/events.js';
import { newPublicId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import { formatMoney } from '../../lib/money.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { getSetting, getSecret } from '../platform/settings.service.js';
import { notifyWorkspace } from '../notifications/service.js';
import { registerPaymentHandler, startPayment, serializePayment } from '../payments/service.js';
import { newToken } from '../commerce/cart.js';
import { bookingSettings } from '../commerce/settings.js';
import { messageCustomer, resolveCustomer } from '../commerce/customers.js';
import { calendarDriver } from '../../adapters/calendar/index.js';
import { slotFree } from './availability.js';
import { formatWhen } from './time.js';

const base = () => env.APP_URL.replace(/\/$/, '');
export const manageUrl = (b) => `${base()}/b/${b.token}`;
export const STATUS_LABEL = {
  pending_deposit: 'Waiting for deposit',
  confirmed: 'Confirmed',
  cancelled: 'Cancelled',
  completed: 'Completed',
  no_show: 'No-show',
};

export function serializeService(s, staffIds = []) {
  return {
    id: s.public_id,
    name: s.name,
    slug: s.slug,
    description: s.description,
    durationMin: s.duration_min,
    bufferMin: s.buffer_min,
    price: Number(s.price),
    priceLabel: Number(s.price) ? formatMoney(s.price, s.currency) : 'Free',
    deposit: Number(s.deposit),
    depositLabel: Number(s.deposit) ? formatMoney(s.deposit, s.currency) : null,
    currency: s.currency,
    location: s.location,
    status: s.status,
    staffIds,
  };
}

export function serializeStaff(s) {
  return {
    id: s.public_id,
    name: s.name,
    email: s.email,
    color: s.color,
    hours: typeof s.hours === 'string' ? JSON.parse(s.hours) : s.hours,
    active: Boolean(s.active),
  };
}

export async function serializeBooking(b, { tz = 'UTC', withRelations = true } = {}) {
  const [service, staff, contact, conv, payments] = withRelations
    ? await Promise.all([
        db('services').where({ id: b.service_id }).first(),
        b.staff_id ? db('staff').where({ id: b.staff_id }).first() : null,
        b.contact_id ? db('contacts').where({ id: b.contact_id }).first('public_id', 'name') : null,
        b.conversation_id
          ? db('conversations').where({ id: b.conversation_id }).first('public_id')
          : null,
        db('payments').where({ booking_id: b.id }).orderBy('id', 'desc'),
      ])
    : [null, null, null, null, []];
  return {
    id: b.public_id,
    status: b.status,
    statusLabel: STATUS_LABEL[b.status],
    startsAt: b.starts_at,
    endsAt: b.ends_at,
    when: formatWhen(new Date(b.starts_at), tz),
    service: service
      ? {
          id: service.public_id,
          name: service.name,
          durationMin: service.duration_min,
          location: service.location,
        }
      : null,
    staff: staff ? { id: staff.public_id, name: staff.name, color: staff.color } : null,
    customer: {
      name: b.customer_name,
      phone: b.customer_phone,
      email: b.customer_email,
      contactId: contact?.public_id ?? null,
    },
    price: Number(b.price),
    deposit: Number(b.deposit),
    depositLabel: Number(b.deposit) ? formatMoney(b.deposit, b.currency) : null,
    depositStatus: b.deposit_status,
    currency: b.currency,
    channel: b.channel,
    notes: b.notes,
    holdExpiresAt: b.hold_expires_at,
    cancelReason: b.cancel_reason,
    reschedules: b.reschedules,
    conversationId: conv?.public_id ?? null,
    payments: payments.map(serializePayment),
    manageUrl: manageUrl(b),
    createdAt: b.created_at,
  };
}

export async function getBooking(repo, publicId) {
  const b = await repo.table('bookings').where({ public_id: publicId }).first();
  if (!b) throw notFound('Booking');
  return b;
}

async function serviceAndStaff(b) {
  const [service, staff] = await Promise.all([
    db('services').where({ id: b.service_id }).first(),
    b.staff_id ? db('staff').where({ id: b.staff_id }).first() : null,
  ]);
  return { service, staff };
}

/** Customer-facing messages for booking events (chat + email). */
async function tellCustomer(ws, b, kind, extra = {}, { chat = true } = {}) {
  const { service, staff } = await serviceAndStaff(b);
  const tz = ws.timezone || 'UTC';
  const when = formatWhen(new Date(b.starts_at), tz);
  const link = manageUrl(b);
  const texts = {
    confirmed: `You’re booked ✅ ${service.name}${staff ? ` with ${staff.name}` : ''} on ${when}. Need to change it? ${link}`,
    pending_deposit: `Almost done! Pay the ${formatMoney(b.deposit, b.currency)} deposit to confirm ${service.name} on ${when}: ${extra.payUrl}\nWe’ll hold the slot for a little while.`,
    rescheduled: `Your booking is moved to ${when}: ${service.name}${staff ? ` with ${staff.name}` : ''}. Details: ${link}`,
    cancelled: `Your ${service.name} booking on ${when} is cancelled.${extra.reason ? ` ${extra.reason}` : ''}`,
    reminder: `Reminder: ${service.name} ${extra.relative} (${when}).${service.location ? ` 📍 ${service.location}` : ''} Need to change it? ${link}`,
  };
  const emailTpl = {
    confirmed: 'booking_confirmed',
    rescheduled: 'booking_confirmed',
    cancelled: 'booking_cancelled',
    reminder: 'booking_reminder',
  }[kind];
  return messageCustomer({
    workspace: ws,
    conversationId: chat ? b.conversation_id : null,
    text: texts[kind],
    email: emailTpl ? b.customer_email : null,
    template: emailTpl,
    vars: {
      name: b.customer_name ?? 'there',
      service: service.name,
      withStaff: staff ? ` with ${staff.name}` : '',
      when,
      timezone: tz,
      location: service.location ?? '',
      depositNote:
        b.deposit_status === 'paid' ? `Deposit paid: ${formatMoney(b.deposit, b.currency)}.` : '',
      relative: extra.relative ?? '',
      reason: extra.reason ?? '',
      buttonUrl: kind === 'cancelled' ? `${base()}/book/${ws.slug}` : link,
      buttonLabel: kind === 'cancelled' ? 'Book again' : 'Manage booking',
    },
  });
}

/**
 * Create a booking. start: Date. staffId: internal id or null (any).
 * Returns { booking, payment } (payment when a deposit is due).
 */
export async function createBooking(
  ws,
  {
    service,
    staffId = null,
    start,
    customer = {},
    conversation = null,
    channel = 'page',
    notes = null,
    userId = null,
    skipDeposit = false,
    chat = true,
  },
) {
  if (service.status === 'archived')
    throw new AppError('SERVICE_UNAVAILABLE', 'That service isn’t available.', 422);
  const free = await slotFree(ws, service, start, { staffId });
  if (!free)
    throw new AppError('SLOT_TAKEN', 'Sorry, that time was just taken. Please pick another.', 409, {
      cta: ['pick_time'],
    });
  const contact = await resolveCustomer(
    ws,
    { contactId: conversation?.contact_id ?? null, ...customer },
    channel === 'page' ? 'booking_page' : channel,
  );
  const deposit = skipDeposit ? 0 : Number(service.deposit);
  const holdMin = (await getSetting('payments')).depositHoldMinutes ?? 30;
  const row = {
    public_id: newPublicId(),
    workspace_id: ws.id,
    token: newToken(),
    service_id: service.id,
    staff_id: free.staffId ?? null,
    contact_id: contact?.id ?? null,
    conversation_id: conversation?.id ?? null,
    channel,
    starts_at: start,
    ends_at: new Date(start.getTime() + service.duration_min * 60_000),
    status: deposit > 0 ? 'pending_deposit' : 'confirmed',
    price: service.price,
    deposit,
    currency: service.currency,
    deposit_status: deposit > 0 ? 'unpaid' : 'none',
    customer_name: customer.name ?? contact?.name ?? null,
    customer_phone: customer.phone ?? contact?.phone_e164 ?? null,
    customer_email: customer.email ?? contact?.email ?? null,
    notes,
    hold_expires_at: deposit > 0 ? new Date(Date.now() + holdMin * 60_000) : null,
  };
  // Re-check inside a transaction (two people picking the same slot at once).
  const booking = await db.transaction(async (trx) => {
    const clash = await trx('bookings')
      .where({ workspace_id: ws.id })
      .modify((q) => (row.staff_id ? q.where('staff_id', row.staff_id) : q))
      .whereIn('status', ['confirmed', 'pending_deposit'])
      .where('starts_at', '<', row.ends_at)
      .where('ends_at', '>', row.starts_at)
      .where((w) =>
        w.whereNot('status', 'pending_deposit').orWhere('hold_expires_at', '>', new Date()),
      )
      .forUpdate()
      .first('id');
    if (clash)
      throw new AppError(
        'SLOT_TAKEN',
        'Sorry, that time was just taken. Please pick another.',
        409,
        { cta: ['pick_time'] },
      );
    await trx('bookings').insert(row);
    return trx('bookings').where({ public_id: row.public_id }).first();
  });
  let payment = null;
  if (deposit > 0) {
    payment = await startPayment(ws, {
      purpose: 'booking_deposit',
      bookingId: booking.id,
      amount: deposit,
      currency: service.currency,
      email: booking.customer_email,
      phone: booking.customer_phone,
      name: booking.customer_name,
      description: `Deposit: ${service.name} · ${ws.name}`,
      returnUrl: manageUrl(booking),
    });
    if (chat) await tellCustomer(ws, booking, 'pending_deposit', { payUrl: payment.checkout_url });
  } else await onConfirmed(ws, booking, { chat });
  emit('booking.created', {
    workspaceId: ws.id,
    bookingId: booking.id,
    contactId: booking.contact_id,
    userId,
  });
  return { booking, payment };
}

async function onConfirmed(ws, booking, { chat = true } = {}) {
  const { service, staff } = await serviceAndStaff(booking);
  await tellCustomer(ws, booking, 'confirmed', {}, { chat });
  await notifyWorkspace(ws.id, ['owner', 'admin', 'agent'], {
    type: 'booking_new',
    title: `New booking: ${service.name}`,
    body: `${booking.customer_name ?? 'A customer'} · ${formatWhen(new Date(booking.starts_at), ws.timezone || 'UTC')}${staff ? ` · ${staff.name}` : ''}`,
    link: `/app/w/${ws.public_id}/bookings/${booking.public_id}`,
  });
  await pushCalendar(booking.id);
}

registerPaymentHandler('booking_deposit', async (payment) => {
  if (!payment.booking_id) return;
  const b = await db('bookings').where({ id: payment.booking_id }).first();
  if (!b) return;
  const ws = await db('workspaces').where({ id: b.workspace_id }).first();
  if (payment.status !== 'succeeded') return;
  if (b.status === 'pending_deposit') {
    await db('bookings')
      .where({ id: b.id })
      .update({ status: 'confirmed', deposit_status: 'paid', hold_expires_at: null });
    await onConfirmed(ws, await db('bookings').where({ id: b.id }).first());
  } else if (b.status === 'cancelled') {
    // Paid after the hold expired: keep the money flagged for a refund.
    await db('bookings').where({ id: b.id }).update({ deposit_status: 'paid' });
    await notifyWorkspace(ws.id, ['owner', 'admin'], {
      type: 'booking_cancelled',
      title: 'Deposit paid for an expired booking: refund or rebook',
      body: `${b.customer_name ?? 'A customer'} paid ${formatMoney(payment.amount, payment.currency)} after the hold ran out.`,
      link: `/app/w/${ws.public_id}/bookings/${b.public_id}`,
    });
  } else await db('bookings').where({ id: b.id }).update({ deposit_status: 'paid' });
});

/** Cancel (by the customer or the team). */
export async function cancelBooking(
  ws,
  b,
  { by = 'business', reason = null, notify = true, chat = true } = {},
) {
  if (['cancelled', 'completed', 'no_show'].includes(b.status))
    throw new AppError('BAD_STATUS', 'This booking can’t be cancelled any more.', 409);
  if (by === 'customer') {
    const s = bookingSettings(ws);
    if (new Date(b.starts_at).getTime() - Date.now() < s.cancelUntilHours * 3600_000)
      throw new AppError(
        'TOO_LATE',
        `Bookings can be cancelled up to ${s.cancelUntilHours} hours before. Please message us instead.`,
        409,
      );
  }
  await db('bookings')
    .where({ id: b.id })
    .update({
      status: 'cancelled',
      cancelled_at: new Date(),
      cancel_reason: reason
        ? String(reason).slice(0, 300)
        : by === 'customer'
          ? 'Cancelled by the customer'
          : null,
      hold_expires_at: null,
    });
  const fresh = await db('bookings').where({ id: b.id }).first();
  if (notify)
    await tellCustomer(
      ws,
      fresh,
      'cancelled',
      { reason: by === 'business' && reason ? reason : '' },
      { chat },
    );
  if (by === 'customer') {
    const { service } = await serviceAndStaff(fresh);
    await notifyWorkspace(ws.id, ['owner', 'admin', 'agent'], {
      type: 'booking_cancelled',
      title: `Booking cancelled: ${service.name}`,
      body: `${fresh.customer_name ?? 'A customer'} cancelled ${formatWhen(new Date(fresh.starts_at), ws.timezone || 'UTC')}${fresh.deposit_status === 'paid' ? ' · deposit paid (refund?)' : ''}`,
      link: `/app/w/${ws.public_id}/bookings/${fresh.public_id}`,
    });
  }
  await pushCalendar(fresh.id);
  await notifyWaitlist(ws, fresh);
  emit('booking.cancelled', { workspaceId: ws.id, bookingId: fresh.id, by });
  return fresh;
}

/** Move a booking to a new start time (same service). */
export async function rescheduleBooking(
  ws,
  b,
  start,
  { by = 'business', staffId, chat = true } = {},
) {
  if (!['confirmed', 'pending_deposit'].includes(b.status))
    throw new AppError('BAD_STATUS', 'Only upcoming bookings can be moved.', 409);
  const s = bookingSettings(ws);
  if (by === 'customer') {
    if (!s.allowReschedule)
      throw new AppError('NO_RESCHEDULE', 'Please message us to change your booking.', 409);
    if (new Date(b.starts_at).getTime() - Date.now() < s.cancelUntilHours * 3600_000)
      throw new AppError(
        'TOO_LATE',
        `Bookings can be changed up to ${s.cancelUntilHours} hours before. Please message us instead.`,
        409,
      );
  }
  const service = await db('services').where({ id: b.service_id }).first();
  const free = await slotFree(ws, service, start, {
    staffId: staffId ?? (by === 'customer' ? null : b.staff_id),
    excludeBookingId: b.id,
  });
  if (!free)
    throw new AppError('SLOT_TAKEN', 'That time isn’t free. Please pick another.', 409, {
      cta: ['pick_time'],
    });
  await db('bookings')
    .where({ id: b.id })
    .update({
      starts_at: start,
      ends_at: new Date(start.getTime() + service.duration_min * 60_000),
      staff_id: free.staffId ?? b.staff_id,
      reschedules: b.reschedules + 1,
      reminded_24_at: null,
      reminded_2_at: null,
    });
  const fresh = await db('bookings').where({ id: b.id }).first();
  await tellCustomer(ws, fresh, 'rescheduled', {}, { chat });
  if (by === 'customer')
    await notifyWorkspace(ws.id, ['owner', 'admin', 'agent'], {
      type: 'booking_cancelled',
      title: `Booking moved: ${service.name}`,
      body: `${fresh.customer_name ?? 'A customer'} moved to ${formatWhen(start, ws.timezone || 'UTC')}`,
      link: `/app/w/${ws.public_id}/bookings/${fresh.public_id}`,
    });
  await pushCalendar(fresh.id);
  await notifyWaitlist(ws, b);
  emit('booking.rescheduled', { workspaceId: ws.id, bookingId: fresh.id, by });
  return fresh;
}

export async function setBookingOutcome(ws, b, status) {
  if (!['completed', 'no_show'].includes(status))
    throw new AppError('BAD_STATUS', 'Unknown status', 422);
  if (b.status !== 'confirmed')
    throw new AppError(
      'BAD_STATUS',
      'Only confirmed bookings can be marked completed or no-show.',
      409,
    );
  await db('bookings').where({ id: b.id }).update({ status });
  if (status === 'no_show' && b.contact_id)
    await db('activities')
      .insert({
        workspace_id: ws.id,
        contact_id: b.contact_id,
        type: 'booking.no_show',
        summary: 'Missed a booking',
        created_at: new Date(),
      })
      .catch(() => {});
  emit(`booking.${status}`, { workspaceId: ws.id, bookingId: b.id, contactId: b.contact_id });
  return db('bookings').where({ id: b.id }).first();
}

// ---------------- waitlist ----------------
export async function joinWaitlist(ws, service, { contactId, conversationId = null, date }) {
  await db.raw(
    'INSERT IGNORE INTO waitlist (public_id, workspace_id, service_id, contact_id, conversation_id, date) VALUES (?,?,?,?,?,?)',
    [newPublicId(), ws.id, service.id, contactId, conversationId, date],
  );
}

async function notifyWaitlist(ws, freedBooking) {
  const { zonedParts } = await import('./time.js');
  const date = zonedParts(new Date(freedBooking.starts_at), ws.timezone || 'UTC').date;
  if (new Date(freedBooking.starts_at) < new Date()) return;
  const service = await db('services').where({ id: freedBooking.service_id }).first();
  const waiting = await db('waitlist')
    .where({ service_id: service.id, date })
    .whereNull('notified_at')
    .orderBy('id')
    .limit(5);
  for (const w of waiting) {
    await messageCustomer({
      workspace: ws,
      conversationId: w.conversation_id,
      text: `Good news: a ${service.name} slot just opened on ${formatWhen(new Date(freedBooking.starts_at), ws.timezone || 'UTC')}. Book it here before it goes: ${base()}/book/${ws.slug}?service=${service.slug}&date=${date}`,
    });
    await db('waitlist').where({ id: w.id }).update({ notified_at: new Date() });
  }
}

// ---------------- reminders and expired holds ----------------
export async function sendReminders(now = new Date()) {
  let sent = 0;
  const rows = await db('bookings as b')
    .join('workspaces as w', 'w.id', 'b.workspace_id')
    .where('b.status', 'confirmed')
    .where('b.starts_at', '>', now)
    .where('b.starts_at', '<=', new Date(now.getTime() + 24 * 3600_000))
    .where((q) => q.whereNull('b.reminded_24_at').orWhereNull('b.reminded_2_at'))
    .select('b.*', 'w.id as ws_id');
  for (const b of rows) {
    const ws = await db('workspaces').where({ id: b.ws_id }).first();
    const s = bookingSettings(ws);
    const left = new Date(b.starts_at).getTime() - now.getTime();
    // Bookings made less than an hour before the reminder would fire don't need it.
    const fresh = now.getTime() - new Date(b.created_at).getTime() < 3600_000;
    if (left <= 2 * 3600_000 && !b.reminded_2_at && s.reminders.h2) {
      if (!fresh) {
        await tellCustomer(ws, b, 'reminder', {
          relative: `in ${Math.max(1, Math.round(left / 60_000 / 30) * 30) >= 60 ? `${Math.round(left / 3600_000)} hour${Math.round(left / 3600_000) === 1 ? '' : 's'}` : `${Math.round(left / 60_000)} minutes`}`,
        });
        sent++;
      }
      await db('bookings')
        .where({ id: b.id })
        .update({ reminded_2_at: now, reminded_24_at: b.reminded_24_at ?? now });
    } else if (left > 2 * 3600_000 && !b.reminded_24_at && s.reminders.h24) {
      if (!fresh) {
        await tellCustomer(ws, b, 'reminder', { relative: 'tomorrow' });
        sent++;
      }
      await db('bookings').where({ id: b.id }).update({ reminded_24_at: now });
    }
  }
  return sent;
}

export async function expireHolds(now = new Date()) {
  const rows = await db('bookings')
    .where({ status: 'pending_deposit' })
    .where('hold_expires_at', '<', now);
  for (const b of rows) {
    const ws = await db('workspaces').where({ id: b.workspace_id }).first();
    await db('payments')
      .where({ booking_id: b.id, status: 'pending' })
      .update({ status: 'expired' });
    await cancelBooking(ws, b, {
      by: 'system',
      reason:
        'The deposit wasn’t paid in time, so the slot was released. You’re welcome to book again.',
    });
  }
  return rows.length;
}

registerJob('bookings.reminders', async () => {
  await sendReminders();
});
registerJob('bookings.holds', async () => {
  await expireHolds();
});

// ---------------- calendar sync ----------------
async function calendarFor(staffId) {
  if (!staffId) return null;
  const conn = await db('calendar_connections').where({ staff_id: staffId }).first();
  if (!conn) return null;
  const cfg = (await getSetting('integrations')).google;
  return {
    conn,
    driver: await calendarDriver(conn, cfg, await getSecret('integrations.google.clientSecret')),
  };
}

export async function pushCalendar(bookingId) {
  await enqueue('calendar.push', { bookingId }, { maxAttempts: 4 });
}

registerJob('calendar.push', async ({ bookingId }) => {
  const b = await db('bookings').where({ id: bookingId }).first();
  if (!b) return;
  const cal = await calendarFor(b.staff_id);
  if (!cal) return;
  const { service } = await serviceAndStaff(b);
  const ev = {
    summary: `${service.name}: ${b.customer_name ?? 'Customer'}`,
    description: [b.customer_phone, b.customer_email, b.notes, manageUrl(b)]
      .filter(Boolean)
      .join('\n'),
    location: service.location,
    start: b.starts_at,
    end: b.ends_at,
    bookingId: b.public_id,
  };
  try {
    if (b.status === 'cancelled') {
      if (b.calendar_event_id) await cal.driver.deleteEvent(b.calendar_event_id);
    } else if (b.status === 'confirmed') {
      if (b.calendar_event_id) await cal.driver.updateEvent(b.calendar_event_id, ev);
      else
        await db('bookings')
          .where({ id: b.id })
          .update({ calendar_event_id: await cal.driver.createEvent(ev) });
    }
    await db('calendar_connections').where({ id: cal.conn.id }).update({ last_error: null });
  } catch (err) {
    await db('calendar_connections')
      .where({ id: cal.conn.id })
      .update({ last_error: String(err.message).slice(0, 500) });
    throw err;
  }
});

/** Pull busy time and changes made in the calendar (moved/deleted booking events). */
export async function syncCalendar(conn, now = new Date()) {
  const cfg = (await getSetting('integrations')).google;
  const driver = await calendarDriver(
    conn,
    cfg,
    await getSecret('integrations.google.clientSecret'),
  );
  const horizon = new Date(now.getTime() + 60 * 86400_000);
  const busy = await driver.busy(now, horizon);
  const ours = await db('bookings')
    .where({ staff_id: conn.staff_id })
    .whereIn('status', ['confirmed'])
    .where('starts_at', '>', now)
    .whereNotNull('calendar_event_id');
  // Busy blocks that are our own booking events don't count twice.
  const external = busy.filter(
    (x) =>
      !ours.some((b) => +new Date(b.starts_at) === +x.start && +new Date(b.ends_at) === +x.end),
  );
  await db.transaction(async (trx) => {
    await trx('calendar_busy').where({ staff_id: conn.staff_id }).delete();
    if (external.length)
      await trx('calendar_busy').insert(
        external.slice(0, 2000).map((x) => ({
          workspace_id: conn.workspace_id,
          staff_id: conn.staff_id,
          starts_at: x.start,
          ends_at: x.end,
        })),
      );
  });
  const ws = await db('workspaces').where({ id: conn.workspace_id }).first();
  let changed = 0;
  for (const b of ours) {
    const ev = await driver.getEvent(b.calendar_event_id);
    if (ev?.unknown) continue;
    if (!ev) {
      await cancelBooking(ws, b, {
        by: 'business',
        reason: 'The appointment was removed from our calendar. Reply here to rebook.',
      });
      changed++;
    } else if (+ev.start !== +new Date(b.starts_at)) {
      await db('bookings')
        .where({ id: b.id })
        .update({
          starts_at: ev.start,
          ends_at: ev.end,
          reschedules: b.reschedules + 1,
          reminded_24_at: null,
          reminded_2_at: null,
        });
      await tellCustomer(ws, await db('bookings').where({ id: b.id }).first(), 'rescheduled');
      changed++;
    }
  }
  await db('calendar_connections')
    .where({ id: conn.id })
    .update({ last_synced_at: now, last_error: null });
  return { busy: external.length, changed };
}

registerJob('calendar.sync', async () => {
  for (const conn of await db('calendar_connections')) {
    try {
      await syncCalendar(conn);
    } catch (err) {
      logger.warn({ err: err.message, conn: conn.public_id }, 'calendar sync failed');
      await db('calendar_connections')
        .where({ id: conn.id })
        .update({ last_error: String(err.message).slice(0, 500) });
    }
  }
});
