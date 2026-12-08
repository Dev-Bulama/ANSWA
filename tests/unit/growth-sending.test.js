import { describe, it, expect } from 'vitest';
import { notBusinessEmail } from '../../src/modules/growth/enrich.js';
import { sendingWindow } from '../../src/modules/growth/service.js';

describe('growth sending helpers', () => {
  it('flags other companies’ compliance/legal addresses, keeps the business’s own', () => {
    expect(notBusinessEmail('tip-offs@deloitte.com.ng', 'chickenrepublic.com')).toBe(true);
    expect(notBusinessEmail('privacy@agency.example', 'shop.example')).toBe(true);
    expect(notBusinessEmail('info@shop.example', 'shop.example')).toBe(false);
    expect(notBusinessEmail('legal@shop.example', 'shop.example')).toBe(false);
    expect(notBusinessEmail('hello@agency.example', 'shop.example')).toBe(false);
    expect(notBusinessEmail('tuja@gmail.com', null)).toBe(false);
  });

  it('opens on weekday office hours and points to the next opening otherwise', () => {
    // Tuesday 8 Dec 2026, 20:43 in Lagos (UTC+1) → closed until Wednesday 08:00.
    const evening = sendingWindow('Africa/Lagos', new Date('2026-12-08T19:43:00Z'));
    expect(evening.open).toBe(false);
    expect(new Date(evening.nextAt).toISOString()).toBe('2026-12-09T07:00:00.000Z');
    const morning = sendingWindow('Africa/Lagos', new Date('2026-12-09T09:00:00Z'));
    expect(morning).toMatchObject({ open: true, nextAt: null });
    // Saturday → Monday 08:00.
    const sat = sendingWindow('Africa/Lagos', new Date('2026-12-12T10:00:00Z'));
    expect(new Date(sat.nextAt).toISOString()).toBe('2026-12-14T07:00:00.000Z');
  });
});
