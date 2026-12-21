/** Build a payment driver for a workspace's payment account row (or the demo gateway). */
import { decrypt } from '../../lib/crypto.js';
import { getSetting } from '../../modules/platform/settings.service.js';
import { paystackDriver } from './paystack.js';
import { flutterwaveDriver } from './flutterwave.js';
import { stripeDriver } from './stripe.js';
import { paypalDriver } from './paypal.js';
import { mockPaymentDriver } from './mock.js';

let override = null;
export function setPaymentDriverFactory(fn) {
  override = fn;
}

export function accountCredentials(account) {
  if (!account?.credentials_enc) return {};
  try {
    return JSON.parse(decrypt(account.credentials_enc));
  } catch {
    return {};
  }
}

export async function paymentDriver(account) {
  if (override) return override(account);
  if (!account || account.provider === 'demo') return mockPaymentDriver();
  const cfg = await getSetting('payments');
  const creds = accountCredentials(account);
  switch (account.provider) {
    case 'paystack':
      return paystackDriver(creds, cfg.paystack);
    case 'flutterwave':
      return flutterwaveDriver(creds, cfg.flutterwave, account);
    case 'stripe':
      return stripeDriver(creds, cfg.stripe);
    case 'paypal':
      return paypalDriver(creds, cfg.paypal);
    default:
      return mockPaymentDriver();
  }
}
