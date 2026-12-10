/**
 * Demo gateway: the "checkout" is our own /pay/demo/:reference page with Pay
 * and Decline buttons. Used in Demo Mode and when a business hasn't connected
 * a gateway yet (D-059).
 */
import { env } from '../../config/env.js';

export function mockPaymentDriver() {
  return {
    provider: 'demo',
    isMock: true,
    async createCheckout(p) {
      return {
        url: `${env.APP_URL.replace(/\/$/, '')}/pay/demo/${encodeURIComponent(p.reference)}`,
        providerRef: null,
      };
    },
    /** Demo "virtual account": the transfer page offers a button that simulates the money arriving. */
    async transferAccount(p) {
      const digits = String(
        [...String(p.reference)].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 1e10, 7),
      ).padStart(10, '9');
      return {
        bankName: 'Demo Bank',
        accountNumber: digits.slice(0, 10),
        accountName: `${p.businessName ?? 'Business'} (demo)`.slice(0, 80),
        expiresAt: p.expiresAt ?? null,
        providerRef: null,
      };
    },
    verifySignature: () => false, // demo payments never arrive by webhook
    parse: () => [],
    async verify(payment) {
      return {
        status: payment.status === 'succeeded' ? 'succeeded' : 'pending',
        amount: Number(payment.amount),
        currency: payment.currency,
      };
    },
    async check() {
      return { ok: true, testMode: true };
    },
  };
}
