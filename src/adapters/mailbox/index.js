/**
 * Done-for-you mailbox reseller adapters (Zoho partner, Titan partner, Google Workspace reseller,
 * Microsoft CSP). Scaffolded only: each needs a signed partner agreement and partner API credentials,
 * so the feature ships as "Coming soon" with a waitlist (feature flag `email_reseller`, D-095).
 *
 *   provision({ domain, mailboxes: [{ localPart, name }], plan }) → { orderId }
 *   cancel(orderId)
 */
import { AppError } from '../../lib/errors.js';

export const RESELLERS = {
  zoho: { label: 'Zoho Mail', program: 'Zoho Partner (reseller) programme' },
  titan: { label: 'Titan Email', program: 'Titan partner API' },
  google: { label: 'Google Workspace', program: 'Google Workspace Reseller API' },
  microsoft: { label: 'Microsoft 365', program: 'Microsoft Cloud Solution Provider (CSP)' },
};

function notYet(key) {
  return async () => {
    throw new AppError(
      'RESELLER_NOT_AVAILABLE',
      `${RESELLERS[key].label} mailboxes can’t be ordered here yet. Join the waitlist and we’ll tell you when they can.`,
      409,
    );
  };
}

let factory = (key) => ({ key, isMock: false, provision: notYet(key), cancel: notYet(key) });

export function setResellerFactory(fn) {
  factory = fn ?? ((key) => ({ key, isMock: false, provision: notYet(key), cancel: notYet(key) }));
}

export function resellerDriver(key) {
  if (!RESELLERS[key]) throw new AppError('NOT_FOUND', 'Unknown mailbox provider', 404);
  return factory(key);
}
