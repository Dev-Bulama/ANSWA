import QRCode from 'qrcode';
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { hashPassword, verifyPassword, dummyVerify } from '../../lib/password.js';
import { encrypt, decrypt, randomToken, sha256 } from '../../lib/crypto.js';
import { generateSecret, verifyTotp, otpauthUrl } from '../../lib/totp.js';
import { newPublicId } from '../../lib/ids.js';
import { sendTemplate } from '../mail/mailer.js';
import { brandName, getSetting } from '../platform/settings.service.js';
import { env } from '../../config/env.js';
import { emit } from '../../lib/events.js';

const VERIFY_TTL_MS = 48 * 3600_000;
const EMAIL_CHANGE_TTL_MS = 24 * 3600_000;
const RESET_TTL_MS = 3600_000;

export function publicUser(u) {
  if (!u) return null;
  return {
    id: u.public_id,
    email: u.email,
    name: u.name,
    emailVerified: Boolean(u.email_verified_at),
    platformRole: u.platform_role ?? null,
    locale: u.locale,
    timezone: u.timezone,
    avatarUrl: u.avatar_url,
    twoFactorEnabled: Boolean(u.two_factor_enabled),
    createdAt: u.created_at,
  };
}

export async function assertPasswordPolicy(pw) {
  const { passwordMinLength } = await getSetting('security');
  if (pw.length < passwordMinLength) {
    throw new AppError('WEAK_PASSWORD', `Use at least ${passwordMinLength} characters`, 422, {
      details: { fields: { password: `Use at least ${passwordMinLength} characters` } },
    });
  }
  if (/^(.)\1+$/.test(pw) || /^(password|12345678|qwerty)/i.test(pw)) {
    throw new AppError('WEAK_PASSWORD', 'That password is too easy to guess', 422, {
      details: { fields: { password: 'That password is too easy to guess' } },
    });
  }
}

export async function createUser({
  name,
  email,
  password,
  trx = db,
  platformRole = null,
  verified = false,
}) {
  const existing = await trx('users').where({ email }).first('id');
  if (existing) {
    throw new AppError(
      'EMAIL_TAKEN',
      'An account with this email already exists. Try signing in.',
      409,
      {
        details: { fields: { email: 'An account with this email already exists' } },
      },
    );
  }
  const [id] = await trx('users').insert({
    public_id: newPublicId(),
    name,
    email,
    password_hash: await hashPassword(password),
    platform_role: platformRole,
    email_verified_at: verified ? new Date() : null,
    referral_code: randomToken(6).replace(/[-_]/g, 'x').slice(0, 8).toUpperCase(),
  });
  return trx('users').where({ id }).first();
}

export async function sendVerification(user) {
  const token = randomToken(32);
  await db('email_verifications').insert({
    user_id: user.id,
    token_hash: sha256(token),
    expires_at: new Date(Date.now() + VERIFY_TTL_MS),
  });
  await sendTemplate('verify_email', user.email, {
    name: user.name,
    buttonUrl: `${env.APP_URL}/app/verify-email?token=${token}`,
    buttonLabel: 'Confirm my email',
  });
  return token;
}

export async function verifyEmail(token) {
  const row = await db('email_verifications')
    .where({ token_hash: sha256(token) })
    .first();
  if (!row || row.used_at || new Date(row.expires_at) < new Date()) {
    throw new AppError(
      'INVALID_TOKEN',
      'This link is invalid or has expired. Request a new one.',
      400,
    );
  }
  await db.transaction(async (trx) => {
    await trx('email_verifications').where({ id: row.id }).update({ used_at: new Date() });
    await trx('users')
      .where({ id: row.user_id })
      .whereNull('email_verified_at')
      .update({ email_verified_at: new Date() });
  });
  return row.user_id;
}

/**
 * Change the sign-in email (D-188): check the password, make sure no other account uses the address,
 * and email a confirmation link to the new address. Nothing changes until the link is opened.
 */
export async function requestEmailChange(user, { newEmail, password }) {
  const email = String(newEmail).trim().toLowerCase();
  if (!(await verifyPassword(user.password_hash, password)))
    throw new AppError('INVALID_CREDENTIALS', 'Your password is incorrect', 401, {
      details: { fields: { password: 'Incorrect password' } },
    });
  if (email === String(user.email).toLowerCase())
    throw new AppError('VALIDATION_FAILED', 'That is already your email', 422, {
      details: { fields: { newEmail: 'That is already your email' } },
    });
  if (await db('users').where({ email }).whereNot({ id: user.id }).first('id'))
    throw new AppError('EMAIL_TAKEN', 'Another account already uses that email', 409, {
      details: { fields: { newEmail: 'Another account already uses that email' } },
    });
  // One open request at a time: a new one replaces the old link.
  await db('email_changes').where({ user_id: user.id }).whereNull('used_at').del();
  const token = randomToken(32);
  await db('email_changes').insert({
    user_id: user.id,
    new_email: email,
    token_hash: sha256(token),
    expires_at: new Date(Date.now() + EMAIL_CHANGE_TTL_MS),
  });
  await sendTemplate('email_change', email, {
    name: user.name,
    buttonUrl: `${env.APP_URL}/app/confirm-email?token=${token}`,
    buttonLabel: 'Confirm my new email',
  });
  return { pendingEmail: email };
}

export async function pendingEmailChange(userId) {
  const row = await db('email_changes')
    .where({ user_id: userId })
    .whereNull('used_at')
    .where('expires_at', '>', new Date())
    .orderBy('id', 'desc')
    .first();
  return row?.new_email ?? null;
}

export async function cancelEmailChange(userId) {
  await db('email_changes').where({ user_id: userId }).whereNull('used_at').del();
}

/** Open the link: the new address becomes the sign-in email (confirmed); the old one is told. */
export async function confirmEmailChange(token) {
  const row = await db('email_changes')
    .where({ token_hash: sha256(String(token)) })
    .first();
  if (!row || row.used_at || new Date(row.expires_at) < new Date())
    throw new AppError(
      'INVALID_TOKEN',
      'This link is invalid or has expired. Change your email again from your profile.',
      400,
    );
  const user = await db('users').where({ id: row.user_id }).whereNull('deleted_at').first();
  if (!user) throw new AppError('INVALID_TOKEN', 'This account no longer exists', 400);
  if (await db('users').where({ email: row.new_email }).whereNot({ id: user.id }).first('id'))
    throw new AppError('EMAIL_TAKEN', 'Another account started using that email meanwhile', 409);
  try {
    await db.transaction(async (trx) => {
      await trx('email_changes').where({ id: row.id }).update({ used_at: new Date() });
      await trx('users')
        .where({ id: user.id })
        .update({ email: row.new_email, email_verified_at: new Date() });
    });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY')
      throw new AppError('EMAIL_TAKEN', 'Another account already uses that email', 409);
    throw err;
  }
  await sendTemplate('email_changed', user.email, {
    name: user.name,
    newEmail: row.new_email,
  }).catch(() => {});
  emit('user.email_changed', { userId: user.id, from: user.email, to: row.new_email });
  return { userId: user.id, from: user.email, to: row.new_email };
}

/** Validate credentials. Returns the user or throws a generic error (no account enumeration). */
export async function checkCredentials(email, password) {
  const user = await db('users').where({ email }).whereNull('deleted_at').first();
  if (!user) {
    await dummyVerify(password);
    throw new AppError('INVALID_CREDENTIALS', 'Incorrect email or password', 401);
  }
  const ok = await verifyPassword(user.password_hash, password);
  if (!ok)
    throw new AppError('INVALID_CREDENTIALS', 'Incorrect email or password', 401, {
      details: { userId: user.id },
    });
  if (user.status !== 'active') {
    throw new AppError('ACCOUNT_SUSPENDED', 'This account is suspended. Contact support.', 403);
  }
  return user;
}

export async function recordLogin(req, { userId = null, email = null, success, reason = null }) {
  await db('login_history').insert({
    user_id: userId,
    email,
    ip: req.ip,
    user_agent: String(req.get('user-agent') ?? '').slice(0, 500),
    success,
    reason,
  });
}

export async function twoFactorRow(userId) {
  return db('two_factor').where({ user_id: userId }).first();
}

/** Verify a TOTP code, rejecting reuse of the same time step (replay). */
export async function checkTotp(userId, code) {
  const row = await twoFactorRow(userId);
  if (!row?.enabled_at) return false;
  const step = verifyTotp(decrypt(row.secret_enc), code);
  if (step == null || (row.last_used_step != null && step <= row.last_used_step)) return false;
  const n = await db('two_factor')
    .where({ id: row.id })
    .where((q) => q.whereNull('last_used_step').orWhere('last_used_step', '<', step))
    .update({ last_used_step: step });
  return n === 1;
}

export async function useRecoveryCode(userId, code) {
  const row = await twoFactorRow(userId);
  if (!row?.enabled_at) return false;
  const codes =
    typeof row.recovery_codes === 'string'
      ? JSON.parse(row.recovery_codes)
      : (row.recovery_codes ?? []);
  const hash = sha256(code.trim().toLowerCase());
  if (!codes.includes(hash)) return false;
  await db('two_factor')
    .where({ id: row.id })
    .update({ recovery_codes: JSON.stringify(codes.filter((c) => c !== hash)) });
  return true;
}

export async function startTwoFactorSetup(user) {
  const secret = generateSecret();
  await db('two_factor')
    .insert({ user_id: user.id, secret_enc: encrypt(secret), enabled_at: null })
    .onConflict('user_id')
    .merge(['secret_enc', 'updated_at']);
  const existing = await twoFactorRow(user.id);
  if (existing.enabled_at)
    throw new AppError('ALREADY_ENABLED', 'Two-factor authentication is already on', 409);
  const url = otpauthUrl({ secret, account: user.email, issuer: await brandName() });
  return {
    secret,
    otpauthUrl: url,
    qrDataUrl: await QRCode.toDataURL(url, { margin: 1, width: 220 }),
  };
}

export function generateRecoveryCodes(n = 10) {
  return Array.from({ length: n }, () => {
    const raw = randomToken(8)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .padEnd(8, '7')
      .slice(0, 8);
    return `${raw.slice(0, 4)}-${raw.slice(4)}`;
  });
}

export async function enableTwoFactor(user, code) {
  const row = await twoFactorRow(user.id);
  if (!row) throw new AppError('NO_SETUP', 'Start the setup again', 400);
  if (row.enabled_at)
    throw new AppError('ALREADY_ENABLED', 'Two-factor authentication is already on', 409);
  const step = verifyTotp(decrypt(row.secret_enc), code);
  if (step == null) {
    throw new AppError(
      'INVALID_CODE',
      'That code is not right. Check your authenticator app’s clock and try again.',
      400,
      {
        details: { fields: { code: 'Incorrect code' } },
      },
    );
  }
  const codes = generateRecoveryCodes();
  await db('two_factor')
    .where({ id: row.id })
    .update({
      enabled_at: new Date(),
      last_used_step: step,
      recovery_codes: JSON.stringify(codes.map((c) => sha256(c))),
    });
  await sendTemplate('two_factor_enabled', user.email, { name: user.name });
  return codes;
}

export async function disableTwoFactor(user, { password, code }) {
  if (!(await verifyPassword(user.password_hash, password))) {
    throw new AppError('INVALID_CREDENTIALS', 'Incorrect password', 401, {
      details: { fields: { password: 'Incorrect password' } },
    });
  }
  if (!(await checkTotp(user.id, code))) {
    throw new AppError('INVALID_CODE', 'Incorrect code', 400, {
      details: { fields: { code: 'Incorrect code' } },
    });
  }
  if (user.platform_role && (await getSetting('security')).requireAdmin2fa) {
    throw new AppError(
      'TWO_FACTOR_REQUIRED',
      'Platform staff must keep two-factor authentication on',
      403,
    );
  }
  await db('two_factor').where({ user_id: user.id }).delete();
}

export async function requestPasswordReset(email) {
  const user = await db('users').where({ email, status: 'active' }).whereNull('deleted_at').first();
  if (!user) return null;
  const token = randomToken(32);
  await db('password_resets').insert({
    user_id: user.id,
    token_hash: sha256(token),
    expires_at: new Date(Date.now() + RESET_TTL_MS),
  });
  await sendTemplate('reset_password', user.email, {
    name: user.name,
    buttonUrl: `${env.APP_URL}/app/reset-password?token=${token}`,
    buttonLabel: 'Choose a new password',
  });
  return token;
}

export async function resetPassword(token, password) {
  await assertPasswordPolicy(password);
  const row = await db('password_resets')
    .where({ token_hash: sha256(token) })
    .first();
  if (!row || row.used_at || new Date(row.expires_at) < new Date()) {
    throw new AppError(
      'INVALID_TOKEN',
      'This reset link is invalid or has expired. Request a new one.',
      400,
    );
  }
  await db.transaction(async (trx) => {
    await trx('password_resets').where({ id: row.id }).update({ used_at: new Date() });
    await trx('users')
      .where({ id: row.user_id })
      .update({ password_hash: await hashPassword(password) });
    // Sign out everywhere after a reset.
    const sids = await trx('user_sessions')
      .where({ user_id: row.user_id })
      .whereNull('revoked_at')
      .pluck('sid');
    await trx('user_sessions').where({ user_id: row.user_id }).update({ revoked_at: new Date() });
    if (sids.length) await trx('sessions').whereIn('sid', sids).delete();
  });
  // Resetting via email proves ownership of the address.
  await db('users')
    .where({ id: row.user_id })
    .whereNull('email_verified_at')
    .update({ email_verified_at: new Date() });
  await emit('user.password_reset', { userId: row.user_id });
  return row.user_id;
}

/** Revoke one device/session (or all except `exceptSid`). */
export async function revokeSessions(userId, { publicId, exceptSid } = {}) {
  const q = db('user_sessions').where({ user_id: userId }).whereNull('revoked_at');
  if (publicId) q.where({ public_id: publicId });
  if (exceptSid) q.whereNot({ sid: exceptSid });
  const rows = await q.clone().select('id', 'sid');
  if (!rows.length) return 0;
  await db('user_sessions')
    .whereIn(
      'id',
      rows.map((r) => r.id),
    )
    .update({ revoked_at: new Date() });
  await db('sessions')
    .whereIn(
      'sid',
      rows.map((r) => r.sid),
    )
    .delete();
  return rows.length;
}

/**
 * Soft-delete the account. Workspaces where the user is the only owner are
 * soft-deleted too; their data is purged by the retention job later.
 */
export async function deleteAccount(user) {
  await db.transaction(async (trx) => {
    const owned = await trx('workspace_members')
      .where({ user_id: user.id, role: 'owner' })
      .pluck('workspace_id');
    for (const wsId of owned) {
      const owners = await trx('workspace_members')
        .where({ workspace_id: wsId, role: 'owner' })
        .count({ n: '*' })
        .first();
      if (Number(owners.n) <= 1) {
        await trx('workspaces')
          .where({ id: wsId })
          .update({ status: 'deleted', deleted_at: new Date() });
      }
    }
    await trx('workspace_members').where({ user_id: user.id }).delete();
    await trx('users')
      .where({ id: user.id })
      .update({
        deleted_at: new Date(),
        status: 'suspended',
        // Free the email address for re-registration; keep a tombstone.
        email: `deleted+${user.public_id.toLowerCase()}@invalid.local`,
        name: 'Deleted user',
      });
    await trx('two_factor').where({ user_id: user.id }).delete();
  });
  await revokeSessions(user.id);
}
