import { describe, it, expect } from 'vitest';
import { checkoutEmail, isPlaceholderEmail } from '../../src/lib/checkoutEmail.js';

describe('checkout email (D-158)', () => {
  it('keeps a real address', () => {
    expect(checkoutEmail(' ada@shop.ng ', 'ORD-1')).toBe('ada@shop.ng');
  });

  it('uses a valid stand-in when there is no email or it is malformed', () => {
    for (const bad of [null, '', '08119281144', 'ada@', 'ada@shop', 'a b@shop.ng']) {
      const e = checkoutEmail(bad, 'ORD-01KABC');
      expect(e).toMatch(/^pay-customer\.ord-01kabc@[a-z0-9.-]+\.[a-z]{2,}$/);
      expect(e).not.toMatch(/\.invalid$/);
      expect(isPlaceholderEmail(e)).toBe(true);
    }
    expect(isPlaceholderEmail('ada@shop.ng')).toBe(false);
  });
});
