import * as marketers from '../marketers/service.js';
import { rawPhoto, storeAvatar } from '../../lib/avatar.js';
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { validate } from '../../middleware/validate.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { requireAuth, notWhileImpersonating } from '../../middleware/auth.js';
import { AppError, unauthorized } from '../../lib/errors.js';
import { audit } from '../../lib/audit.js';
import { verifyPassword, hashPassword } from '../../lib/password.js';
import { getSetting } from '../platform/settings.service.js';
import * as s from './schemas.js';
import * as auth from './service.js';
import { startSession, startPending2fa, endSession, switchSession } from './session.js';
import {
  createWorkspace,
  listForUser,
  publicWorkspace,
  acceptInvitation,
  previewInvitation,
} from '../workspaces/service.js';
import { sendTemplate } from '../mail/mailer.js';
import { env } from '../../config/env.js';

import { checkSignup } from './signup-guard.js';
import * as inactive from './inactive.js';

export const authRouter = Router();

const emailKey = (req) => `${req.ip}:${String(req.body?.email ?? '').toLowerCase()}`;
const loginLimiter = rateLimit({
  name: 'login',
  limit: 10,
  windowSec: 900,
  key: emailKey,
  persist: true,
});
const ipLimiter = rateLimit({ name: 'auth-ip', limit: 60, windowSec: 900, persist: true });
const emailLimiter = rateLimit({
  name: 'auth-email',
  limit: 5,
  windowSec: 3600,
  key: emailKey,
  persist: true,
});
const twoFaLimiter = rateLimit({
  name: '2fa',
  limit: 8,
  windowSec: 900,
  key: (req) => `${req.ip}:${req.session?.pending2fa?.userId ?? req.ctx?.user?.id ?? 'x'}`,
  persist: true,
});

async function mePayload(req) {
  const user = req.ctx.user;
  const workspaces = (await listForUser(user.id)).map((w) => publicWorkspace(w, w.role));
  let impersonator = null;
  if (req.ctx.impersonatorId) {
    const imp = await db('users').where({ id: req.ctx.impersonatorId }).first('name', 'email');
    impersonator = imp ? { name: imp.name, email: imp.email } : null;
  }
  return {
    user: { ...auth.publicUser(user), pendingEmail: await auth.pendingEmailChange(user.id) },
    workspaces,
    impersonator,
    marketer: Boolean(await marketers.marketerFor(user.id)),
    // D-224: shown as a banner until the business is set up.
    deletion: await inactive.deletionNotice(user),
  };
}

authRouter.get('/me', async (req, res) => {
  if (!req.ctx.user) {
    return res.json({
      user: null,
      pending2fa: Boolean(req.session?.pending2fa),
      csrfToken: req.csrfToken,
    });
  }
  res.json({ ...(await mePayload(req)), csrfToken: req.csrfToken });
});

authRouter.post('/register', ipLimiter, validate({ body: s.registerSchema }), async (req, res) => {
  const security = await getSetting('security');
  const body = req.valid.body;
  if (!security.allowRegistration && !body.inviteToken) {
    throw new AppError('REGISTRATION_CLOSED', 'Sign-ups are currently closed', 403);
  }
  await auth.assertPasswordPolicy(body.password);
  // D-204: blocklist, throwaway emails, sign-ups per network, bot trap. Invited people skip the limits.
  if (!body.inviteToken)
    await checkSignup({ email: body.email, name: body.name, ip: req.ip, honeypot: body.website2 });
  let invite = null;
  if (body.inviteToken) invite = await previewInvitation(body.inviteToken);
  const asMarketer = Boolean(body.asMarketer) && !invite;
  if (asMarketer && !(await marketers.settings()).enabled)
    throw new AppError('MARKETERS_CLOSED', 'The marketer programme isn’t open right now.', 403);
  // A wrong marketer ID is reported before the account exists, so they can fix it.
  const marketer =
    !invite && !asMarketer && body.marketerId ? await marketers.findByCode(body.marketerId) : null;

  const { user, workspace } = await db.transaction(async (trx) => {
    const user = await auth.createUser({
      name: body.name,
      email: body.email,
      password: body.password,
      trx,
    });
    if (asMarketer) await marketers.becomeMarketer(user.id, { phone: body.phone, trx });
    // Invited users join the inviter's workspace instead of getting their own; marketers don't need one.
    const workspace =
      invite || asMarketer
        ? null
        : await createWorkspace({
            trx,
            userId: user.id,
            name: body.workspaceName || `${body.name.split(' ')[0]}'s business`,
            country: body.country ?? 'NG',
          });
    return { user, workspace };
  });

  if (invite && invite.email.toLowerCase() === user.email) {
    await acceptInvitation(user, body.inviteToken);
  } else {
    await auth.sendVerification(user);
  }
  if (workspace) {
    if (marketer) await marketers.recordSignup(marketer, workspace, user.id).catch(() => null);
    const ref = req.cookies?.ref ?? body.ref;
    if (ref) {
      const { recordSignup } = await import('../referrals/service.js');
      await recordSignup(String(ref).toUpperCase(), workspace, user.id).catch(() => null);
      res.clearCookie('ref');
    }
    // A Growth Agent prospect of the platform's own workspace signed up (D-108).
    const { recordGrowthSignup } = await import('../growth/service.js');
    await recordGrowthSignup({ user, workspace, token: req.cookies?.gref }).catch(() => null);
    if (req.cookies?.gref) res.clearCookie('gref');
    await sendTemplate(
      'welcome',
      user.email,
      {
        name: user.name,
        workspace: workspace.name,
        buttonUrl: `${env.APP_URL}/app/w/${workspace.public_id}`,
        buttonLabel: 'Open my dashboard',
      },
      { delayMs: 60_000 },
    );
  }
  await startSession(req, user);
  await auth.recordLogin(req, {
    userId: user.id,
    email: user.email,
    success: true,
    reason: 'register',
  });
  await audit(req, 'auth.register', {
    actorId: user.id,
    targetType: 'user',
    targetId: user.public_id,
  });
  req.ctx.user = await db('users').where({ id: user.id }).first();
  res.status(201).json(await mePayload(req));
});

authRouter.post(
  '/login',
  ipLimiter,
  loginLimiter,
  validate({ body: s.loginSchema }),
  async (req, res) => {
    const { email, password } = req.valid.body;
    let user;
    try {
      user = await auth.checkCredentials(email, password);
    } catch (err) {
      await auth.recordLogin(req, {
        email,
        userId: err.details?.userId ?? null,
        success: false,
        reason: err.code,
      });
      if (err.details?.userId) delete err.details;
      throw err;
    }
    const tf = await auth.twoFactorRow(user.id);
    if (tf?.enabled_at) {
      await startPending2fa(req, user);
      return res.json({ twoFactorRequired: true });
    }
    await startSession(req, user);
    await auth.recordLogin(req, { userId: user.id, email, success: true });
    req.ctx.user = user;
    res.json(await mePayload(req));
  },
);

authRouter.post(
  '/login/2fa',
  twoFaLimiter,
  validate({ body: s.login2faSchema }),
  async (req, res) => {
    const pending = req.session?.pending2fa;
    if (!pending || Date.now() - pending.at > 10 * 60_000) {
      throw new AppError(
        'LOGIN_EXPIRED',
        'Your sign-in expired. Please enter your password again.',
        401,
      );
    }
    const user = await db('users')
      .where({ id: pending.userId, status: 'active' })
      .whereNull('deleted_at')
      .first();
    if (!user) throw unauthorized();
    const body = req.valid.body;
    const ok = body.code
      ? await auth.checkTotp(user.id, body.code)
      : await auth.useRecoveryCode(user.id, body.recoveryCode);
    if (!ok) {
      await auth.recordLogin(req, {
        userId: user.id,
        email: user.email,
        success: false,
        reason: 'BAD_2FA',
      });
      throw new AppError('INVALID_CODE', 'That code is not right. Try again.', 400, {
        details: { fields: { code: 'Incorrect code' } },
      });
    }
    await startSession(req, user);
    await auth.recordLogin(req, {
      userId: user.id,
      email: user.email,
      success: true,
      reason: body.code ? '2fa' : 'recovery_code',
    });
    if (body.recoveryCode) await audit(req, 'auth.recovery_code_used', { actorId: user.id });
    const fresh = await db('users').where({ id: user.id }).first();
    fresh.two_factor_enabled = true;
    req.ctx.user = fresh;
    res.json(await mePayload(req));
  },
);

authRouter.post('/logout', async (req, res) => {
  if (req.session) await endSession(req);
  res.json({ ok: true });
});

authRouter.post('/verify-email', validate({ body: s.tokenSchema }), async (req, res) => {
  await auth.verifyEmail(req.valid.body.token);
  res.json({ ok: true });
});

authRouter.post('/verify-email/resend', requireAuth(), emailLimiter, async (req, res) => {
  if (req.ctx.user.email_verified_at) return res.json({ ok: true, alreadyVerified: true });
  await auth.sendVerification(req.ctx.user);
  res.json({ ok: true });
});

authRouter.post(
  '/forgot-password',
  ipLimiter,
  emailLimiter,
  validate({ body: s.forgotSchema }),
  async (req, res) => {
    await auth.requestPasswordReset(req.valid.body.email);
    // Same answer whether or not the account exists.
    res.json({ ok: true });
  },
);

authRouter.post(
  '/reset-password',
  ipLimiter,
  validate({ body: s.resetSchema }),
  async (req, res) => {
    const userId = await auth.resetPassword(req.valid.body.token, req.valid.body.password);
    await audit(req, 'auth.password_reset', { actorId: userId });
    res.json({ ok: true });
  },
);

// ---- signed-in account management ---------------------------------------------

authRouter.patch(
  '/profile',
  requireAuth(),
  validate({ body: s.profileSchema }),
  async (req, res) => {
    const { name, locale, timezone } = req.valid.body;
    const patch = {};
    if (name) patch.name = name;
    if (locale) patch.locale = locale;
    if (timezone !== undefined) patch.timezone = timezone;
    if (Object.keys(patch).length) await db('users').where({ id: req.ctx.user.id }).update(patch);
    req.ctx.user = { ...req.ctx.user, ...patch };
    res.json({ user: auth.publicUser(req.ctx.user) });
  },
);

// ---- change sign-in email (D-188) ----
authRouter.post(
  '/email',
  requireAuth(),
  notWhileImpersonating(),
  twoFaLimiter,
  validate({ body: s.emailChangeSchema }),
  async (req, res) => {
    const out = await auth.requestEmailChange(req.ctx.user, req.valid.body);
    await audit(req, 'auth.email_change_requested');
    res.json(out);
  },
);
authRouter.delete('/email', requireAuth(), notWhileImpersonating(), async (req, res) => {
  await auth.cancelEmailChange(req.ctx.user.id);
  res.json({ ok: true });
});
authRouter.post(
  '/email/confirm',
  ipLimiter,
  validate({ body: s.tokenSchema }),
  async (req, res) => {
    const out = await auth.confirmEmailChange(req.valid.body.token);
    await audit(req, 'auth.email_changed', { actorId: out.userId });
    res.json({ ok: true, email: out.to });
  },
);

/** Profile picture (see `storeAvatar`). */
authRouter.post('/avatar', requireAuth(), notWhileImpersonating(), rawPhoto, async (req, res) => {
  const url = await storeAvatar(req.body, { userId: req.ctx.user.id });
  await db('users').where({ id: req.ctx.user.id }).update({ avatar_url: url });
  req.ctx.user = { ...req.ctx.user, avatar_url: url };
  await audit(req, 'auth.avatar_changed');
  res.json({ user: auth.publicUser(req.ctx.user) });
});

authRouter.delete('/avatar', requireAuth(), notWhileImpersonating(), async (req, res) => {
  await db('users').where({ id: req.ctx.user.id }).update({ avatar_url: null });
  req.ctx.user = { ...req.ctx.user, avatar_url: null };
  res.json({ user: auth.publicUser(req.ctx.user) });
});

authRouter.post(
  '/password',
  requireAuth(),
  notWhileImpersonating(),
  twoFaLimiter,
  validate({ body: s.passwordChangeSchema }),
  async (req, res) => {
    const { currentPassword, newPassword } = req.valid.body;
    if (!(await verifyPassword(req.ctx.user.password_hash, currentPassword))) {
      throw new AppError('INVALID_CREDENTIALS', 'Your current password is incorrect', 401, {
        details: { fields: { currentPassword: 'Incorrect password' } },
      });
    }
    await auth.assertPasswordPolicy(newPassword);
    await db('users')
      .where({ id: req.ctx.user.id })
      .update({ password_hash: await hashPassword(newPassword) });
    const revoked = await auth.revokeSessions(req.ctx.user.id, { exceptSid: req.sessionID });
    await audit(req, 'auth.password_changed', { meta: { otherSessionsRevoked: revoked } });
    res.json({ ok: true, otherSessionsRevoked: revoked });
  },
);

authRouter.post('/2fa/setup', requireAuth(), notWhileImpersonating(), async (req, res) => {
  res.json(await auth.startTwoFactorSetup(req.ctx.user));
});

authRouter.post(
  '/2fa/enable',
  requireAuth(),
  notWhileImpersonating(),
  twoFaLimiter,
  validate({ body: s.enable2faSchema }),
  async (req, res) => {
    const recoveryCodes = await auth.enableTwoFactor(req.ctx.user, req.valid.body.code);
    await audit(req, 'auth.2fa_enabled');
    res.json({ recoveryCodes });
  },
);

authRouter.post(
  '/2fa/disable',
  requireAuth(),
  notWhileImpersonating(),
  twoFaLimiter,
  validate({ body: s.disable2faSchema }),
  async (req, res) => {
    await auth.disableTwoFactor(req.ctx.user, req.valid.body);
    await audit(req, 'auth.2fa_disabled');
    res.json({ ok: true });
  },
);

authRouter.get('/sessions', requireAuth(), async (req, res) => {
  const rows = await db('user_sessions')
    .where({ user_id: req.ctx.user.id })
    .whereNull('revoked_at')
    .orderBy('last_seen_at', 'desc')
    .limit(50);
  res.json({
    sessions: rows.map((r) => ({
      id: r.public_id,
      ip: r.ip,
      userAgent: r.user_agent,
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
      current: r.sid === req.sessionID,
      impersonated: Boolean(r.impersonator_id),
    })),
  });
});

authRouter.delete(
  '/sessions/:id',
  requireAuth(),
  validate({ params: s.idParam }),
  async (req, res) => {
    const n = await auth.revokeSessions(req.ctx.user.id, { publicId: req.valid.params.id });
    if (!n) throw new AppError('NOT_FOUND', 'Session not found', 404);
    await audit(req, 'auth.session_revoked', {
      targetType: 'session',
      targetId: req.valid.params.id,
    });
    res.json({ ok: true });
  },
);

authRouter.post('/sessions/revoke-others', requireAuth(), async (req, res) => {
  const n = await auth.revokeSessions(req.ctx.user.id, { exceptSid: req.sessionID });
  await audit(req, 'auth.sessions_revoked', { meta: { count: n } });
  res.json({ ok: true, revoked: n });
});

authRouter.post(
  '/delete-account',
  requireAuth(),
  notWhileImpersonating(),
  twoFaLimiter,
  validate({ body: s.deleteAccountSchema }),
  async (req, res) => {
    if (!(await verifyPassword(req.ctx.user.password_hash, req.valid.body.password))) {
      throw new AppError('INVALID_CREDENTIALS', 'Incorrect password', 401, {
        details: { fields: { password: 'Incorrect password' } },
      });
    }
    if (req.ctx.user.platform_role === 'owner') {
      throw new AppError('PLATFORM_OWNER', 'The platform owner account can’t be deleted here', 403);
    }
    await audit(req, 'auth.account_deleted', {
      targetType: 'user',
      targetId: req.ctx.user.public_id,
    });
    await auth.deleteAccount(req.ctx.user);
    res.json({ ok: true });
  },
);

authRouter.post('/stop-impersonating', requireAuth(), async (req, res) => {
  const adminId = req.ctx.impersonatorId;
  if (!adminId) throw new AppError('NOT_IMPERSONATING', 'You are not impersonating anyone', 400);
  const admin = await db('users').where({ id: adminId }).first();
  const returnTo = req.session.impersonationReturnTo ?? '/app/admin/users';
  await audit(req, 'admin.impersonation_ended', {
    actorId: adminId,
    targetType: 'user',
    targetId: req.ctx.user.public_id,
  });
  await switchSession(req, admin);
  res.json({ ok: true, returnTo });
});

// ---- invitations (cross-workspace) ----------------------------------------------

authRouter.get('/invitations/:token', async (req, res) => {
  const inv = await previewInvitation(req.params.token);
  const existing = await db('users')
    .where({ email: inv.email })
    .whereNull('deleted_at')
    .first('id');
  res.json({
    email: inv.email,
    role: inv.role,
    workspace: inv.workspace_name,
    inviter: inv.inviter,
    hasAccount: Boolean(existing),
  });
});

authRouter.post(
  '/invitations/accept',
  requireAuth(),
  validate({ body: s.tokenSchema }),
  async (req, res) => {
    const workspaceId = await acceptInvitation(req.ctx.user, req.valid.body.token);
    res.json({ ok: true, workspaceId });
  },
);

// ---- browser push subscriptions (per user, any device) ----
authRouter.get('/push/public-key', requireAuth(), async (req, res) => {
  const { vapidKeys } = await import('../../adapters/push/index.js');
  res.json({ publicKey: (await vapidKeys()).publicKey });
});
authRouter.post(
  '/push/subscriptions',
  requireAuth(),
  rateLimit({
    name: 'push-sub',
    limit: 20,
    windowSec: 3600,
    key: (req) => String(req.ctx.user.id),
  }),
  validate({
    body: z.object({
      endpoint: z.url({ protocol: /^https$/ }).max(1000),
      keys: z.object({ p256dh: z.string().min(20).max(255), auth: z.string().min(8).max(255) }),
    }),
  }),
  async (req, res) => {
    const { sha256 } = await import('../../lib/crypto.js');
    const b = req.valid.body;
    await db.raw(
      `INSERT INTO push_subscriptions (user_id, endpoint, endpoint_hash, p256dh, auth, user_agent)
       VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), p256dh = VALUES(p256dh), auth = VALUES(auth)`,
      [
        req.ctx.user.id,
        b.endpoint,
        sha256(b.endpoint),
        b.keys.p256dh,
        b.keys.auth,
        String(req.get('user-agent') ?? '').slice(0, 255),
      ],
    );
    res.status(201).json({ ok: true });
  },
);
authRouter.delete(
  '/push/subscriptions',
  requireAuth(),
  validate({ body: z.object({ endpoint: z.string().max(1000) }) }),
  async (req, res) => {
    const { sha256 } = await import('../../lib/crypto.js');
    await db('push_subscriptions')
      .where({ user_id: req.ctx.user.id, endpoint_hash: sha256(req.valid.body.endpoint) })
      .delete();
    res.json({ ok: true });
  },
);
