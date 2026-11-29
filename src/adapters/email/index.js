/**
 * Resolve the platform EmailSender from Admin → Settings → Email.
 * Missing credentials → Mock driver in Demo Mode, "not configured" error otherwise.
 */
import { env } from '../../config/env.js';
import { getSetting, getSecret } from '../../modules/platform/settings.service.js';
import { AppError } from '../../lib/errors.js';
import {
  mockDriver,
  smtpDriver,
  resendDriver,
  brevoDriver,
  sesDriver,
  mailgunDriver,
  postmarkDriver,
} from './drivers.js';

export const EMAIL_DRIVERS = ['mock', 'smtp', 'resend', 'brevo', 'ses', 'mailgun', 'postmark'];

async function build(driver, cfg) {
  switch (driver) {
    case 'smtp': {
      const password = await getSecret('email.smtp.password');
      return cfg.smtp.host ? smtpDriver({ ...cfg.smtp, password }) : null;
    }
    case 'resend': {
      const apiKey = await getSecret('email.resend.apiKey');
      return apiKey ? resendDriver({ apiKey, baseUrl: cfg.resend.baseUrl }) : null;
    }
    case 'brevo': {
      const apiKey = await getSecret('email.brevo.apiKey');
      return apiKey ? brevoDriver({ apiKey, baseUrl: cfg.brevo.baseUrl }) : null;
    }
    case 'ses': {
      const secretAccessKey = await getSecret('email.ses.secretAccessKey');
      return secretAccessKey && cfg.ses.accessKeyId
        ? sesDriver({ ...cfg.ses, secretAccessKey })
        : null;
    }
    case 'mailgun': {
      const apiKey = await getSecret('email.mailgun.apiKey');
      return apiKey && cfg.mailgun.domain ? mailgunDriver({ ...cfg.mailgun, apiKey }) : null;
    }
    case 'postmark': {
      const serverToken = await getSecret('email.postmark.serverToken');
      return serverToken ? postmarkDriver({ ...cfg.postmark, serverToken }) : null;
    }
    case 'mock':
      return mockDriver();
    default:
      return null;
  }
}

/** @returns {Promise<import('./interface.js').EmailSender>} */
export async function resolveEmailSender({ driver: override } = {}) {
  const cfg = await getSetting('email');
  const driver = override ?? cfg.driver;
  if (env.DEMO_MODE === 'on') return mockDriver();
  const built = driver === 'auto' ? null : await build(driver, cfg);
  if (built) return built;
  if (env.DEMO_MODE === 'auto') return mockDriver();
  throw new AppError(
    'EMAIL_NOT_CONFIGURED',
    'Email sending is not configured. Set it up in Admin → Settings → Email.',
    503,
  );
}
