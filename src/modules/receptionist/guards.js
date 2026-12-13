/**
 * Cost guards for AI phone calls (D-129). Every answered minute and every AI turn
 * costs money, so: callers the business blocked, or the same number ringing again
 * and again, are dropped before the AI answers; and a call that runs past
 * `voice.costGuards.maxCallMinutes` is wrapped up politely.
 */
import { db } from '../../db/knex.js';
import { getSetting } from '../platform/settings.service.js';
import { receptionistSettings } from './settings.js';

const last10 = (v) =>
  String(v ?? '')
    .replace(/\D/g, '')
    .slice(-10);

export async function costGuards() {
  return (await getSetting('voice')).costGuards ?? {};
}

/**
 * Should this inbound caller reach the AI? `{ ok: true }` or `{ ok: false, reason }`
 * (`blocked`: on the business's list; `flood`: too many calls this hour).
 * `exceptCallId` leaves out a call row already created for this ring.
 */
export async function screenCaller(ws, from, { exceptCallId = null } = {}) {
  const digits = last10(from);
  if (!digits) return { ok: true };
  const s = receptionistSettings(ws);
  if ((s.blockedNumbers ?? []).some((b) => last10(b) === digits))
    return { ok: false, reason: 'blocked' };
  const limit = Number((await costGuards()).callsPerCallerPerHour ?? 0);
  if (limit > 0) {
    const recent = await db('calls')
      .where({ workspace_id: ws.id, direction: 'inbound' })
      .whereNot('engine', 'simulator')
      .where('started_at', '>', new Date(Date.now() - 3600_000))
      .where('from_number', 'like', `%${digits}`)
      .modify((q) => exceptCallId && q.whereNot('id', exceptCallId))
      .count({ n: '*' })
      .first();
    if (Number(recent.n) >= limit) return { ok: false, reason: 'flood' };
  }
  return { ok: true };
}

/** True once the call has run past the platform's maximum length. */
export async function callTimeUp(call) {
  const max = Number((await costGuards()).maxCallMinutes ?? 0);
  if (!max || !call?.started_at) return false;
  return Date.now() - new Date(call.started_at).getTime() >= max * 60_000;
}
