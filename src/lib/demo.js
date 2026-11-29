/**
 * Demo Mode status: which adapters are currently answering with mocks.
 * Shown as a badge in the dashboard and admin.
 */
import { env } from '../config/env.js';
import { resolveEmailSender } from '../adapters/email/index.js';

let cached = null;
let at = 0;

export async function demoStatus(force = false) {
  if (!force && cached && Date.now() - at < 30_000) return cached;
  const mocks = [];
  try {
    const sender = await resolveEmailSender();
    if (sender.isMock) mocks.push('email');
  } catch {
    // not configured & DEMO_MODE=off: not a mock, just unavailable
  }
  // Later phases add: ai, whatsapp, sms, voice, payments…
  cached = { mode: env.DEMO_MODE, active: env.DEMO_MODE === 'on' || mocks.length > 0, mocks };
  at = Date.now();
  return cached;
}

export function invalidateDemoStatus() {
  cached = null;
}
