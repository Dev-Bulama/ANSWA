/**
 * Receptionist actions shared by the IVR and the realtime voice engine
 * (the realtime model calls these as tools): availability, booking,
 * transfer decisions, messages and lead capture.
 */
import { db } from '../../db/knex.js';
import { availability } from '../bookings/availability.js';
import { createBooking, manageUrl } from '../bookings/service.js';
import { normalizePhone } from '../../lib/phone.js';
import { patchCall, smsCaller } from './calls.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));

export function slotLabel(date, tz, now = new Date()) {
  const day = (d) =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  const time = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour: 'numeric',
    minute: '2-digit',
  })
    .format(date)
    .replace(':00', '');
  const today = day(now);
  const tomorrow = day(new Date(now.getTime() + 86400_000));
  const d = day(date);
  const when =
    d === today
      ? 'today'
      : d === tomorrow
        ? 'tomorrow'
        : new Intl.DateTimeFormat('en-US', {
            timeZone: tz,
            weekday: 'long',
            month: 'long',
            day: 'numeric',
          }).format(date);
  return `${when} at ${time}`;
}

export async function matchService(ws, text) {
  const services = await db('services')
    .where({ workspace_id: ws.id, status: 'active' })
    .orderBy(['sort', 'name']);
  if (services.length === 1) return services[0];
  const t = String(text ?? '').toLowerCase();
  let best = null;
  let bestScore = 0;
  for (const s of services) {
    const words = s.name
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 3);
    const score = words.filter((w) => t.includes(w)).length;
    if (score > bestScore) [best, bestScore] = [s, score];
  }
  return best;
}

/**
 * Up to 3 free slots (optionally on/after a date), spread out so the caller gets
 * a real choice (not 1:00, 1:30 and 2:00), labelled for speech.
 */
export async function findSlots(ws, service, { date = null, n = 3 } = {}) {
  const tz = ws.timezone || 'UTC';
  const all = (await availability(ws, service, { days: 14, ...(date ? { from: date } : {}) }))
    .flatMap((d) => d.slots)
    .slice(0, 200);
  const dayOf = (s) => slotLabel(new Date(s.start), tz).split(' at ')[0];
  const picked = [];
  for (const s of all) {
    if (picked.length >= n) break;
    const t = new Date(s.start).getTime();
    const sameDay = picked.filter((p) => dayOf(p) === dayOf(s));
    // At most two per day, at least 3 hours apart.
    if (
      sameDay.length >= 2 ||
      sameDay.some((p) => Math.abs(new Date(p.start).getTime() - t) < 3 * 3600_000)
    )
      continue;
    picked.push(s);
  }
  for (const s of all) if (picked.length < n && !picked.includes(s)) picked.push(s);
  return picked
    .sort((a, b) => new Date(a.start) - new Date(b.start))
    .map((s) => ({
      start: new Date(s.start).toISOString(),
      staffId: s.staffId ?? null,
      serviceId: service.id,
      label: slotLabel(new Date(s.start), tz),
    }));
}

const ORD = [
  /\b(first|1st|earliest|soonest)\b|^\W*(the )?one\b/i,
  /\b(second|2nd|middle)\b|^\W*(the )?two\b/i,
  /\b(third|3rd|last|latest)\b|^\W*(the )?three\b/i,
];
export function pickSlot(slots, text) {
  const t = String(text ?? '');
  for (const s of slots) {
    const time = s.label.split(' at ')[1];
    const day = s.label.split(' at ')[0];
    if (
      time &&
      new RegExp(`\\b${time.replace(/\s?(AM|PM)/i, '')}\\b`, 'i').test(t) &&
      (slots.filter((x) => x.label.endsWith(time)).length === 1 ||
        t.toLowerCase().includes(day.split(',')[0].toLowerCase()))
    )
      return s;
  }
  for (let i = Math.min(slots.length, ORD.length) - 1; i >= 0; i--)
    if (ORD[i].test(t)) return slots[i];
  if (slots.length === 1 && /\b(yes|yeah|yep|sure|ok(ay)?|perfect|works|sounds good)\b/i.test(t))
    return slots[0];
  return null;
}

/** Book a slot for the caller; texts them the confirmation (and deposit link). */
export async function bookSlot(ws, call, slot, { name = null, email = null, notes = null } = {}) {
  const service = await db('services').where({ id: slot.serviceId, workspace_id: ws.id }).first();
  if (!service) return { ok: false, message: 'Sorry, that service isn’t available.' };
  const phone = call.direction === 'inbound' ? call.from_number : call.to_number;
  try {
    const { booking, payment } = await createBooking(ws, {
      service,
      start: new Date(slot.start),
      staffId: slot.staffId ?? null,
      customer: {
        contactId: call.contact_id,
        name,
        phone: normalizePhone(phone, ws.country) ?? phone,
        email,
      },
      channel: 'phone',
      notes: notes ?? json(call.captured).reason ?? null,
      chat: false,
    });
    await patchCall(call, {
      outcome: 'booked',
      booking_id: booking.id,
      contact_id: call.contact_id ?? booking.contact_id,
    });
    const link = payment?.checkout_url;
    await smsCaller(
      ws,
      call,
      link
        ? `Thanks${name ? `, ${name.split(' ')[0]}` : ''}! To confirm ${service.name} ${slot.label}, please pay the deposit here: ${link}`
        : `You’re booked: ${service.name} ${slot.label} with ${ws.name}. Manage or reschedule: ${manageUrl(booking)}`,
      { bookingId: booking.public_id },
    );
    return {
      ok: true,
      bookingId: booking.public_id,
      message: link
        ? `I’ve held ${slot.label} for you. I’m texting you a link to pay the deposit, which confirms the booking.`
        : `You’re all set for ${service.name} ${slot.label}. I’m texting you the confirmation now.`,
    };
  } catch (err) {
    if (err.code === 'SLOT_TAKEN')
      return {
        ok: false,
        message: 'Sorry, that time was just taken.',
        slots: await findSlots(ws, service),
      };
    return {
      ok: false,
      message:
        'Sorry, I couldn’t complete the booking. I’ll have someone call you back to confirm.',
    };
  }
}

/** Transfer target for this caller/utterance, or null. */
export function shouldTransfer(s, call, text) {
  if (!s.transfer.enabled || !s.transfer.number) return null;
  const caller = call.direction === 'inbound' ? call.from_number : call.to_number;
  const vip = (s.transfer.vipNumbers ?? []).some(
    (v) => v.replace(/\D/g, '').slice(-10) === String(caller).replace(/\D/g, '').slice(-10),
  );
  if (vip) return s.transfer.number;
  const t = String(text ?? '').toLowerCase();
  if (
    (s.transfer.keywords ?? []).some((k) =>
      new RegExp(`\\b${k.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(t),
    )
  )
    return s.transfer.number;
  return null;
}

/** Leave a message for the team (stored on the call; the summary alert carries it). */
export async function takeMessage(ws, call, { message, name = null, callbackNumber = null }) {
  const fresh = await db('calls').where({ id: call.id }).first();
  const captured = { ...json(fresh.captured), message: String(message).slice(0, 1000) };
  if (name && !captured.name) captured.name = name;
  if (callbackNumber) captured.callbackNumber = callbackNumber;
  await patchCall(fresh, { captured, urgency: fresh.urgency ?? null });
  return { ok: true };
}

/** Save details the caller gave (name, email, address, reason). */
export async function captureLead(ws, call, fields) {
  const fresh = await db('calls').where({ id: call.id }).first();
  const captured = { ...json(fresh.captured) };
  for (const k of ['name', 'email', 'address', 'reason', 'budget', 'timeline'])
    if (fields[k]) captured[k] = String(fields[k]).slice(0, 300);
  await patchCall(fresh, { captured });
  if (fresh.contact_id) {
    const c = await db('contacts').where({ id: fresh.contact_id }).first('name', 'email');
    const patch = {};
    if (!c?.name && captured.name) patch.name = captured.name;
    if (!c?.email && captured.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(captured.email))
      patch.email = captured.email.toLowerCase();
    if (Object.keys(patch).length)
      await db('contacts')
        .where({ id: fresh.contact_id })
        .update(patch)
        .catch(() => {});
  }
  return { ok: true };
}
