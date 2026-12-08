/**
 * Business email provider resolution (Phase 9B). Admin → Settings → Business Email picks the sending and
 * inbound providers; keys are platform secrets. Demo Mode, a 'mock' choice or a missing key → mock driver.
 * Tests swap the whole thing with `setMailDriverFactory`.
 */
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { getSetting, getSecret } from '../../modules/platform/settings.service.js';
import {
  mockMailDriver,
  resendMailDriver,
  mailgunMailDriver,
  postmarkMailDriver,
  sesMailDriver,
  brevoMailDriver,
} from './providers.js';

export const SENDING_PROVIDERS = ['mock', 'resend', 'mailgun', 'postmark', 'ses', 'brevo'];
export const INBOUND_PROVIDERS = ['mock', 'resend', 'mailgun', 'postmark', 'cloudflare'];

let factory = null;
export function setMailDriverFactory(fn) {
  factory = fn ?? null;
}

async function build(name, cfg) {
  const p = cfg.providers ?? {};
  switch (name) {
    case 'resend': {
      const apiKey = await getSecret('businessEmail.resend.apiKey');
      return apiKey ? resendMailDriver({ apiKey, ...p.resend }) : null;
    }
    case 'mailgun': {
      const apiKey = await getSecret('businessEmail.mailgun.apiKey');
      return apiKey ? mailgunMailDriver({ apiKey, ...p.mailgun }) : null;
    }
    case 'postmark': {
      const [accountToken, serverToken] = await Promise.all([
        getSecret('businessEmail.postmark.accountToken'),
        getSecret('businessEmail.postmark.serverToken'),
      ]);
      return serverToken ? postmarkMailDriver({ accountToken, serverToken, ...p.postmark }) : null;
    }
    case 'ses': {
      const secretAccessKey = await getSecret('businessEmail.ses.secretAccessKey');
      return secretAccessKey && p.ses?.accessKeyId
        ? sesMailDriver({ ...p.ses, secretAccessKey })
        : null;
    }
    case 'brevo': {
      const apiKey = await getSecret('businessEmail.brevo.apiKey');
      return apiKey ? brevoMailDriver({ apiKey, ...p.brevo }) : null;
    }
    case 'mock':
      return mockMailDriver();
    default:
      return null;
  }
}

/**
 * The driver for a provider name (a domain keeps the provider it was set up with).
 * @param {string} name
 * @param {{ strict?: boolean }} [opts] strict → throw when the provider isn't configured (outside demo)
 */
export async function mailDriver(name, { strict = true } = {}) {
  if (factory) return factory(name);
  if (env.DEMO_MODE === 'on' || name === 'mock') return mockMailDriver();
  const cfg = await getSetting('businessEmail');
  const d = await build(name, cfg);
  if (d) return d;
  if (!strict) return null;
  throw new AppError(
    'EMAIL_PROVIDER_NOT_CONFIGURED',
    'Business email isn’t set up on this platform yet. Please contact support.',
    503,
  );
}

/**
 * Whether real domains can use the Business inbox: Demo Mode (simulated mail), a test swap, or a real
 * sending provider with its key. Without one, new domains would get placeholder records
 * (*.demo-mail.invalid) that break the customer's mail if they publish them.
 */
export async function providersReady() {
  if (factory || env.DEMO_MODE === 'on') return true;
  const cfg = await getSetting('businessEmail');
  const real = async (name) => name && name !== 'mock' && Boolean(await build(name, cfg));
  if (!(await real(cfg.sendingProvider))) return false;
  return cfg.inboundProvider === 'cloudflare' || real(cfg.inboundProvider);
}

/** Which providers new domains use right now. */
export async function currentProviders() {
  const cfg = await getSetting('businessEmail');
  if (env.DEMO_MODE === 'on') return { sending: 'mock', inbound: 'mock' };
  return { sending: cfg.sendingProvider, inbound: cfg.inboundProvider };
}
