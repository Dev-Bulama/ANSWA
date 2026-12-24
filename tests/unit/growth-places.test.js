import { describe, expect, it } from 'vitest';
import { builtinPlaces, checkPlaces } from '../../src/modules/growth/places.js';

describe('Suggest places (D-196)', () => {
  it('flags a US state put in Canada, and leaves real places alone', () => {
    expect(
      checkPlaces(['Hamilton, Canada', 'Ontario, Canada', 'Ohio, Canada', 'Ikeja, Lagos']),
    ).toEqual([
      { from: 'Ohio, Canada', to: 'Ohio, USA', why: 'Ohio is a US state, not in Canada' },
    ]);
    expect(checkPlaces(['Toronto, Ontario, USA'])[0].to).toBe('Toronto, Ontario, Canada');
  });

  it('lists cities in the named region first, skipping ones already listed', () => {
    const out = builtinPlaces({
      area: 'Ontario, Canada',
      country: 'NG',
      count: 5,
      existing: ['Hamilton, Canada'],
    });
    expect(out).toHaveLength(5);
    expect(out.every((p) => p.endsWith('Ontario, Canada'))).toBe(true);
    expect(out.some((p) => p.startsWith('Hamilton'))).toBe(false);
    expect(builtinPlaces({ area: 'Texas', count: 3 })[0]).toBe('Houston, Texas, USA');
    expect(builtinPlaces({ area: '', country: 'GH', count: 2 })).toEqual([
      'Accra, Greater Accra, Ghana',
      'East Legon, Greater Accra, Ghana',
    ]);
  });
});
