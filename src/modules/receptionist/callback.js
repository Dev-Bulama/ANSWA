/**
 * Call a customer back from the dashboard on the line they called (D-155).
 *
 * We ring the customer from the business's line, so they see the number they called. When they pick up:
 *  - mode `connect`: a short line ("{business} returning your call, connecting you now") and the call is
 *    transferred to the team member's phone, so a person talks to them;
 *  - mode `ai`: the AI receptionist greets them as a call-back and carries on like any call.
 * Platform lines use the plan's minutes; the business's own Voicebip lines don't. Numbers on the
 * do-not-contact list are never called. Quiet hours are for automatic contact, not a person clicking Call.
 */
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { normalizePhone } from '../../lib/phone.js';
import { voiceAllowance } from '../billing/limits.js';
import { isDnc } from './compliance.js';
import { receptionistSettings } from './settings.js';
import { appendTranscript, markTransferred, patchCall, startCall } from './calls.js';
import { numberDriver } from './voicebip.js';

const base = () => env.APP_URL.replace(/\/$/, '');
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));

/** Where `connect` call-backs ring: the given number, the user's verified phone, then the transfer number. */
function agentPhoneFor(ws, user, given) {
  const s = receptionistSettings(ws);
  const pick =
    given ||
    (user?.phone_verified_at ? user.phone_e164 : null) ||
    s.transfer?.number ||
    s.forwardTo ||
    null;
  return pick ? (normalizePhone(pick, ws.country) ?? null) : null;
}

/**
 * Place a call-back for an earlier call. Returns the new call row.
 * @param {{ origin: object, mode: 'connect'|'ai', agentPhone?: string|null, user?: object|null }} o
 */
export async function callBack(ws, { origin, mode, agentPhone = null, user = null }) {
  const raw = origin.direction === 'inbound' ? origin.from_number : origin.to_number;
  const to = normalizePhone(raw, ws.country);
  if (!to)
    throw new AppError('NO_NUMBER', 'This caller’s number was hidden, so we can’t call back.', 409);
  if (await isDnc(ws.id, { phone: to }))
    throw new AppError('DO_NOT_CONTACT', 'This number is on your do-not-contact list.', 409);

  // The line they called, else the workspace's first active line.
  const lines = db('phone_numbers').where({ workspace_id: ws.id, status: 'active' });
  const number =
    (origin.phone_number_id
      ? await lines.clone().where({ id: origin.phone_number_id }).first()
      : null) ?? (await lines.clone().orderBy('id').first());
  if (!number)
    throw new AppError(
      'NO_LINE',
      'Get an AI phone line first, then you can call back from it.',
      409,
      {
        cta: { label: 'Get a phone line', href: 'receptionist/numbers' },
      },
    );
  // ElevenLabs lines (D-217): the AI places the call; it can't bridge you in.
  if (number.ai_engine === 'elevenlabs') {
    if (mode === 'connect')
      throw new AppError(
        'NOT_SUPPORTED',
        'This line calls back with the AI only. Choose “Let the AI call”, or call them from your phone.',
        409,
      );
    const { aiCall } = await import('./ai-phone.js');
    return aiCall(ws, user, {
      to,
      numberId: number.public_id,
      purpose: 'callback',
      origin: origin.public_id,
      firstMessage: `Hello, this is ${ws.name} returning your call. How can I help you today?`,
    });
  }
  const driver = await numberDriver(number);
  if (!driver?.call) throw new AppError('NO_LINE', 'This phone line can’t place calls.', 409);
  if (!number.own_account && !(await voiceAllowance(ws, { number })).ok)
    throw new AppError(
      'PLAN_LIMIT',
      'You’ve used this month’s call minutes. Upgrade or add minutes to call back.',
      402,
      { details: { limit: 'voice_minutes' } },
    );

  const agent = mode === 'connect' ? agentPhoneFor(ws, user, agentPhone) : null;
  if (mode === 'connect' && !agent)
    throw new AppError('VALIDATION_FAILED', 'Which phone should we connect the call to?', 422, {
      details: { fields: { agentPhone: 'Enter your phone number' } },
    });
  if (agent && agent === to)
    throw new AppError('VALIDATION_FAILED', 'That’s the customer’s own number.', 422, {
      details: { fields: { agentPhone: 'Enter your phone, not the customer’s' } },
    });

  const call = await startCall(ws, {
    number,
    direction: 'outbound',
    from: number.e164,
    to,
    engine: 'ivr',
    contactId: origin.contact_id ?? null,
  });
  const state = { callback: { mode, agent, of: origin.public_id, by: user?.id ?? null } };
  await db('calls')
    .where({ id: call.id })
    .update({ state: JSON.stringify(state) });
  try {
    const { sid } = await driver.call({
      to,
      from: number.e164,
      url: `${base()}/voice/outbound/${call.public_id}`,
      webhookUrl: `${base()}/voice/byom/${number.public_id}?call=${call.public_id}`,
      statusCallback: `${base()}/voice/number-status/${number.public_id}`,
      timeout: 30,
      number,
    });
    if (sid) await db('calls').where({ id: call.id }).update({ provider_sid: sid });
  } catch (err) {
    await db('calls')
      .where({ id: call.id })
      .update({ status: 'completed', outcome: 'failed', ended_at: new Date() })
      .catch(() => {});
    throw new AppError('CALL_FAILED', `We couldn’t place the call: ${err.message}`, 502);
  }
  return db('calls').where({ id: call.id }).first();
}

/** The call-back state of an outbound call, or null. */
export const callbackOf = (call) => json(call?.state).callback ?? null;

/**
 * The first words when a call-back is answered: { say, transferTo? }. Marks it opened so later turns go
 * to the normal receptionist. Returns null for other calls or once opened.
 */
export async function callbackOpening(ws, call) {
  const state = json(call.state);
  const cb = state.callback;
  if (!cb || cb.opened) return null;
  cb.opened = true;
  await patchCall(call, { state, answered_at: call.answered_at ?? new Date() });
  if (cb.mode === 'connect' && cb.agent) {
    const say = `Hello, this is ${ws.name} returning your call. Please hold while I connect you.`;
    await appendTranscript(call, 'ai', say);
    await markTransferred(call, cb.agent);
    return { say, transferTo: cb.agent };
  }
  const say = `Hello, this is ${ws.name} returning your call. How can I help you today?`;
  await appendTranscript(call, 'ai', say);
  return { say };
}
