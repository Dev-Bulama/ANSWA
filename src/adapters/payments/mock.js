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
