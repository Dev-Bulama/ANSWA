/** Demo Mode utility provider: delivers instantly with a made-up token (nothing is really bought). */
import crypto from 'node:crypto';

const digits = (n) => Array.from(crypto.randomBytes(n), (b) => String(b % 10)).join('');

export function mockUtilityDriver() {
  return {
    name: 'demo',
    async check() {
      return { balance: 500000 };
    },
    async verify({ account }) {
      if (/^0+$/.test(String(account))) return { ok: false, message: 'Not found' };
      return { ok: true, name: 'DEMO CUSTOMER', address: '12 Sample Street' };
    },
    async plans() {
      return [
        { code: 'demo-1gb', name: '1GB · 30 days', amount: 100000 },
        { code: 'demo-2gb', name: '2GB · 30 days', amount: 200000 },
        { code: 'demo-5gb', name: '5GB · 30 days', amount: 450000 },
      ];
    },
    async purchase(p) {
      const reference = `DEMO-${digits(10)}`;
      if (p.service === 'electricity')
        return {
          status: 'delivered',
          token: digits(20).replace(/(\d{4})(?=\d)/g, '$1-'),
          units: (p.amount / 100 / 225).toFixed(1),
          reference,
          message: 'Demo token: not a real purchase',
        };
      return { status: 'delivered', token: null, units: null, reference, message: 'Demo delivery' };
    },
    async requery() {
      return { status: 'delivered', token: null, units: null, reference: null, message: null };
    },
  };
}
