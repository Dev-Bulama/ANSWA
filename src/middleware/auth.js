/**
 * Session → user. Attaches req.ctx = { user, impersonatorId }.
 * Revoked or suspended sessions are destroyed on the next request.
 */
import { db } from '../db/knex.js';
import { AppError, unauthorized, forbidden } from '../lib/errors.js';
import { platformCan } from '../config/permissions.js';
import { getSetting } from '../modules/platform/settings.service.js';

const TOUCH_EVERY_MS = 5 * 60_000;

export function loadUser() {
  return async (req, res, next) => {
    req.ctx ??= {};
    const userId = req.session?.userId;
    if (!userId) return next();
    try {
      const [user, device] = await Promise.all([
        db('users').where({ id: userId }).whereNull('deleted_at').first(),
        db('user_sessions').where({ sid: req.sessionID }).first(),
      ]);
      if (!user || user.status !== 'active' || !device || device.revoked_at) {
        await new Promise((r) => req.session.destroy(() => r()));
        return next();
      }
      const twoFactor = await db('two_factor')
        .where({ user_id: user.id })
        .whereNotNull('enabled_at')
        .first('id');
      user.two_factor_enabled = Boolean(twoFactor);
      req.ctx.user = user;
      req.ctx.impersonatorId = req.session.impersonatorId ?? null;
      req.ctx.device = device;
      const last = device.last_seen_at ? new Date(device.last_seen_at).getTime() : 0;
      if (Date.now() - last > TOUCH_EVERY_MS) {
        db('user_sessions')
          .where({ id: device.id })
          .update({ last_seen_at: new Date(), ip: req.ip })
          .catch(() => {});
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireAuth() {
  return (req, res, next) => (req.ctx?.user ? next() : next(unauthorized()));
}

/** Guard for /api/admin: platform role + permission, 2FA enforced, no impersonation. */
export function requirePlatform(permission = 'admin.access') {
  return async (req, res, next) => {
    const user = req.ctx?.user;
    if (!user) return next(unauthorized());
    if (req.ctx.impersonatorId) {
      return next(forbidden('Stop impersonating to use the admin panel'));
    }
    if (!user.platform_role || !platformCan(user.platform_role, permission))
      return next(forbidden());
    const security = await getSetting('security');
    if (security.requireAdmin2fa && !user.two_factor_enabled) {
      return next(
        new AppError(
          'TWO_FACTOR_REQUIRED',
          'Turn on two-factor authentication to use the admin panel',
          403,
          {
            cta: ['enable_2fa'],
          },
        ),
      );
    }
    next();
  };
}

/** Block money-moving / destructive actions while impersonating. */
export function notWhileImpersonating() {
  return (req, res, next) =>
    req.ctx?.impersonatorId
      ? next(forbidden('This action is blocked while impersonating'))
      : next();
}
