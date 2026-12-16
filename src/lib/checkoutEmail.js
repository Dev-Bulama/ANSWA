import { env } from '../config/env.js';

// Paystack and Flutterwave need an email on every checkout, but chat customers often give only a
// phone number. Paystack rejects reserved domains like `.invalid`, so the stand-in address uses
// the platform's own host (D-158). `checkoutEmail` also replaces malformed addresses typed in chat.
const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}$/i;
const PREFIX = 'pay-customer.';

function host() {
  try {
    const h = new URL(env.APP_URL).hostname.replace(/^www\./, '');
    return h.includes('.') && !/^[\d.]+$/.test(h) ? h : 'example.com';
  } catch {
    return 'example.com';
  }
}

/** @param {string|null|undefined} email @param {string} reference */
export function checkoutEmail(email, reference) {
  const e = String(email ?? '').trim();
  if (EMAIL.test(e)) return e;
  const local = String(reference)
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '');
  return `${PREFIX}${local}@${host()}`;
}

/** True for the stand-in address (don't send it to Stripe as the customer's own). */
export function isPlaceholderEmail(email) {
  return !email || String(email).startsWith(PREFIX) || String(email).endsWith('.invalid');
}
