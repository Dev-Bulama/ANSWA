import { describe, expect, it } from 'vitest';
import { maskPii } from '../../src/lib/logger.js';

describe('maskPii', () => {
  it('masks emails and phone numbers but keeps dates, amounts and ids', () => {
    const out = maskPii({
      msg: 'sent to ada.obi@example.com on 2026-12-02 for 3500000',
      to: '+234 803 123 4567',
      local: '08031234567',
      id: '01JBILLINV0000000000000099',
      nested: [{ email: 'x@y.co' }],
    });
    expect(out.msg).toBe('sent to a…@example.com on 2026-12-02 for 3500000');
    expect(out.to).toBe('…67');
    expect(out.local).toBe('…67');
    expect(out.id).toBe('01JBILLINV0000000000000099');
    expect(out.nested[0].email).toBe('x…@y.co');
  });
});
