import { describe, expect, it } from 'vitest';
import { TOURS, tourKeyFor } from '../../client/src/lib/tours.js';

describe('page tours', () => {
  it('picks the most specific tour for a dashboard path', () => {
    expect(tourKeyFor('')).toBe('');
    expect(tourKeyFor('orders')).toBe('orders');
    expect(tourKeyFor('orders/products')).toBe('orders/products');
    expect(tourKeyFor('orders/products/01ABC')).toBe('orders/products/:id');
    expect(tourKeyFor('orders/01ABC')).toBe('orders/:id');
    expect(tourKeyFor('inbox/123')).toBe('inbox*');
    expect(tourKeyFor('campaigns/new')).toBe('campaigns/new');
    expect(tourKeyFor('campaigns/9/edit')).toBe('campaigns/:id/edit');
    expect(tourKeyFor('toolkit/sites/5/security')).toBe('toolkit/sites/:id*');
    expect(tourKeyFor('email/domains/new')).toBe('email/domains*');
    expect(tourKeyFor('settings/payments')).toBe('settings/payments');
  });

  it('has a tour for every sidebar page, with short spoken steps', () => {
    for (const path of [
      'inbox',
      'bots',
      'channels',
      'receptionist',
      'contacts',
      'orders',
      'bookings',
      'campaigns',
      'reviews',
      'content',
      'growth',
      'email',
      'toolkit',
      'analytics',
      'domains',
      'integrations',
      'settings/workspace',
      'billing',
      'help',
    ]) {
      expect(tourKeyFor(path), path).not.toBeNull();
    }
    for (const [key, tour] of Object.entries(TOURS)) {
      expect(tour.steps.length, key).toBeGreaterThan(0);
      for (const s of tour.steps) {
        expect(s.title && s.text, key).toBeTruthy();
        expect(s.text.length, `${key}: ${s.title}`).toBeLessThan(320);
      }
    }
  });
});
