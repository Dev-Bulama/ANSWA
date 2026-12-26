/**
 * Fake "demo" checkouts (shop, invoices, bookings, subscriptions) settle without any money moving.
 * They exist for local development and tests only (D-205): a live server must never accept them,
 * whatever DEMO_MODE says, or anyone could click "Pay" on the demo page and get goods, airtime or a
 * paid plan for free.
 */
import { env } from '../config/env.js';

export const demoMoneyAllowed = () => env.NODE_ENV !== 'production' && env.DEMO_MODE !== 'off';
