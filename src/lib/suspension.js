/**
 * What people see when the platform suspends their account or business (D-203): a plain message, the reason
 * the admin typed (if any) and how to reach support.
 */
import { AppError } from './errors.js';
import { getSetting } from '../modules/platform/settings.service.js';

async function supportLine() {
  const b = await getSetting('branding').catch(() => null);
  return b?.supportEmail
    ? `If you think this is a mistake, email ${b.supportEmail}.`
    : 'If you think this is a mistake, contact support.';
}

const reasonText = (r) =>
  r
    ? ` Reason: ${String(r)
        .trim()
        .replace(/[.\s]+$/, '')}.`
    : '';

/** Thrown at sign-in for users whose status isn't active. */
export async function accountBlocked(user) {
  const banned = user.status === 'banned';
  const msg = banned
    ? `This account has been closed and can no longer sign in.${reasonText(user.suspension_reason)} ${await supportLine()}`
    : `This account has been suspended, so you can’t sign in right now.${reasonText(user.suspension_reason)} ${await supportLine()}`;
  return new AppError(banned ? 'ACCOUNT_BANNED' : 'ACCOUNT_SUSPENDED', msg, 403, {
    details: { reason: user.suspension_reason ?? null },
  });
}

/** Thrown when a suspended workspace tries to change something. */
export async function workspaceBlocked(ws) {
  return new AppError(
    'WORKSPACE_SUSPENDED',
    `This business account is suspended: you can view it, but changes, chats and public pages are paused.${reasonText(ws.suspension_reason)} ${await supportLine()}`,
    403,
    { details: { reason: ws.suspension_reason ?? null } },
  );
}
