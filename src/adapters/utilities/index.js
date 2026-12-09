/**
 * Utility (VTU) providers: sell electricity tokens, airtime, data and TV renewals from the business's
 * own provider wallet (D-110). `utilityDriver(account)` builds a driver for a workspace's connected
 * account (an `integrations` row), or the demo driver in Demo Mode. Tests swap it with
 * `setUtilityDriverFactory`; HTTP goes through `providerFetch` (`setProviderFetch`).
 *
 * Driver: check() → {balance}; verify({serviceId, account, meterType}) → {name, address};
 * plans(serviceId) → [{code, name, amount}]; purchase({requestId, serviceId, account, variationCode,
 * meterType, amount, phone, service}) → {status: 'delivered'|'pending'|'failed', token, units,
 * reference, message}; requery(requestId) → same shape as purchase.
 */
import crypto from 'node:crypto';
import { decrypt } from '../../lib/crypto.js';
import { getSetting } from '../../modules/platform/settings.service.js';
import { vtpassDriver } from './vtpass.js';
import { mockUtilityDriver } from './mock.js';

let override = null;
export function setUtilityDriverFactory(fn) {
  override = fn;
}

export function utilityCredentials(account) {
  if (!account?.credentials_enc) return {};
  try {
    return JSON.parse(decrypt(account.credentials_enc));
  } catch {
    return {};
  }
}

export async function utilityDriver(account) {
  if (override) return override(account);
  if (!account || account.provider === 'demo') return mockUtilityDriver();
  const cfg = await getSetting('utilities');
  if (account.provider === 'vtpass') {
    const creds = utilityCredentials(account);
    const config = typeof account.config === 'string' ? JSON.parse(account.config) : account.config;
    return vtpassDriver(creds, {
      baseUrl: config?.sandbox ? cfg.vtpass.sandboxUrl : cfg.vtpass.liveUrl,
    });
  }
  return mockUtilityDriver();
}

/**
 * A request id the provider accepts: VTpass wants it to start with the current date and time in
 * Lagos (YYYYMMDDHHmm) followed by anything unique.
 */
export function newRequestId(now = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Lagos',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}${p.month}${p.day}${p.hour}${p.minute}${crypto.randomBytes(6).toString('hex')}`;
}
