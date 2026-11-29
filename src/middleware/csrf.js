/**
 * CSRF protection for cookie-authenticated routes: signed double-submit token.
 * The SPA reads the `csrf_token` cookie and echoes it in `X-CSRF-Token`.
 * The token is HMAC-signed, so a cookie planted by a sibling subdomain fails.
 */
import { env } from '../config/env.js';
import { hmac, randomToken, safeEqual } from '../lib/crypto.js';
import { AppError } from '../lib/errors.js';

export const CSRF_COOKIE = 'csrf_token';
const SECRET = () => `csrf:${env.SESSION_SECRET || 'dev-insecure-session-secret'}`;

export function issueToken() {
  const nonce = randomToken(18);
  return `${nonce}.${hmac(SECRET(), nonce).slice(0, 32)}`;
}

export function isValidToken(token) {
  if (typeof token !== 'string') return false;
  const [nonce, sig] = token.split('.');
  if (!nonce || !sig) return false;
  return safeEqual(sig, hmac(SECRET(), nonce).slice(0, 32));
}

function readCookie(req) {
  return req.cookies?.[CSRF_COOKIE];
}

export function setCsrfCookie(res, token) {
  res.cookie(CSRF_COOKIE, token, {
    httpOnly: false,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    path: '/',
    maxAge: 30 * 86400_000,
  });
}

/** Ensure a CSRF cookie exists (issued on any GET). */
export function csrfCookie() {
  return (req, res, next) => {
    const existing = readCookie(req);
    if (!existing || !isValidToken(existing)) {
      const t = issueToken();
      setCsrfCookie(res, t);
      req.csrfToken = t;
    } else {
      req.csrfToken = existing;
    }
    next();
  };
}

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

export function csrfProtect() {
  return (req, res, next) => {
    if (SAFE.has(req.method)) return next();
    const header = req.get('x-csrf-token');
    const cookie = readCookie(req);
    if (!header || !cookie || !safeEqual(header, cookie) || !isValidToken(header)) {
      return next(
        new AppError('CSRF_FAILED', 'Your session expired. Please refresh the page.', 403),
      );
    }
    next();
  };
}
