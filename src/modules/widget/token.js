/**
 * Visitor tokens: the widget runs on third-party sites, so it can't use our
 * session cookie. Each conversation gets an HMAC-signed bearer token that the
 * widget keeps in localStorage and sends as X-Widget-Token (D-033).
 */
import crypto from 'node:crypto';
import { env } from '../../config/env.js';
import { hmac, safeEqual } from '../../lib/crypto.js';

const TTL_DAYS = 90;
const secret = () => `widget-token:${env.SESSION_SECRET || 'dev-only-secret'}`;
const b64 = (s) => Buffer.from(s).toString('base64url');

/** @param {{conversation: string, bot: string, visitor: string}} claims */
export function signVisitorToken({ conversation, bot, visitor }, now = Date.now()) {
  const payload = b64(
    JSON.stringify({ c: conversation, b: bot, v: visitor, e: now + TTL_DAYS * 86_400_000 }),
  );
  return `${payload}.${hmac(secret(), payload, 'sha256', 'base64url')}`;
}

/** @returns {{conversation: string, bot: string, visitor: string} | null} */
export function verifyVisitorToken(token, now = Date.now()) {
  const [payload, sig] = String(token || '').split('.');
  if (!payload || !sig || payload.length > 400) return null;
  if (!safeEqual(sig, hmac(secret(), payload, 'sha256', 'base64url'))) return null;
  try {
    const c = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!c.e || c.e < now) return null;
    return { conversation: c.c, bot: c.b, visitor: c.v };
  } catch {
    return null;
  }
}

/** Random visitor id the widget generates once per browser. */
export const newVisitorId = () => crypto.randomBytes(12).toString('base64url');
export const VISITOR_ID = /^[A-Za-z0-9_-]{12,40}$/;
