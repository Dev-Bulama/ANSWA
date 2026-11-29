import { db } from '../../db/knex.js';
import { newPublicId } from '../../lib/ids.js';

const regenerate = (req) =>
  new Promise((res, rej) => req.session.regenerate((e) => (e ? rej(e) : res())));
const save = (req) => new Promise((res, rej) => req.session.save((e) => (e ? rej(e) : res())));

/** Start an authenticated session (fresh session id to prevent fixation). */
export async function startSession(req, user, { impersonatorId = null, returnTo = null } = {}) {
  await regenerate(req);
  req.session.userId = Number(user.id);
  if (impersonatorId) {
    req.session.impersonatorId = Number(impersonatorId);
    req.session.impersonationReturnTo = returnTo;
  }
  await save(req);
  await db('user_sessions').insert({
    public_id: newPublicId(),
    user_id: user.id,
    sid: req.sessionID,
    ip: req.ip,
    user_agent: String(req.get('user-agent') ?? '').slice(0, 500),
    impersonator_id: impersonatorId,
    last_seen_at: new Date(),
  });
  if (!impersonatorId)
    await db('users').where({ id: user.id }).update({ last_login_at: new Date() });
}

/** Store a half-authenticated login awaiting the 2FA code. */
export async function startPending2fa(req, user) {
  await regenerate(req);
  req.session.pending2fa = { userId: Number(user.id), at: Date.now() };
  await save(req);
}

/** Replace the current session with one for another user (impersonation start/stop). */
export async function switchSession(req, user, opts) {
  await db('user_sessions').where({ sid: req.sessionID }).update({ revoked_at: new Date() });
  await startSession(req, user, opts);
}

export async function endSession(req) {
  const sid = req.sessionID;
  await db('user_sessions').where({ sid }).update({ revoked_at: new Date() });
  await new Promise((r) => req.session.destroy(() => r()));
}
