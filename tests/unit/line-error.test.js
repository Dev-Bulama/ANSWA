import { describe, expect, it } from 'vitest';
import { lineError } from '../../src/modules/receptionist/numbers.js';
import { AppError } from '../../src/lib/errors.js';

const err = (status, message) => Object.assign(new Error(`${status} ${message}`), { status });

describe('connect line errors', () => {
  it('turns provider failures into messages people can act on', () => {
    expect(lineError(err(401, 'Authentication failed'), 'US').message).toMatch(/Admin → Voice/);
    const ng = lineError(err(422, 'Country not supported'), 'NG');
    expect(ng).toBeInstanceOf(AppError);
    expect(ng.status).toBe(502);
    expect(ng.message).toMatch(/Nigeria/);
    expect(lineError(new Error('fetch failed'), 'US').message).toMatch(/try again/);
    const own = new AppError('NO_NUMBERS', 'none', 409);
    expect(lineError(own, 'US')).toBe(own);
  });
});
