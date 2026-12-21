/** Build the driver for a channel row (decrypted credentials + platform settings). */
import { decrypt } from '../../lib/crypto.js';
import { getSetting } from '../../modules/platform/settings.service.js';
import { metaWhatsAppDriver, metaMessengerDriver } from './meta.js';
import { dialog360Driver } from './dialog360.js';
import { gupshupDriver } from './gupshup.js';
import { gupshupPartnerDriver } from './gupshup-partner.js';
import { twilioDriver } from './twilio.js';
import { termiiDriver, africasTalkingDriver } from './sms-africa.js';
import { telegramDriver } from './telegram.js';
import { lineDriver } from './line.js';
import { viberDriver } from './viber.js';
import { mockChannelDriver } from './mock.js';

let override = null;
/** Tests can force every channel onto a fake driver. */
export function setChannelDriverFactory(fn) {
  override = fn;
}

export function channelCredentials(channel) {
  if (!channel.credentials_enc) return {};
  try {
    return JSON.parse(decrypt(channel.credentials_enc));
  } catch {
    return {};
  }
}

export async function channelDriver(channel) {
  if (override) return override(channel);
  if (channel.provider === 'platform_sms') {
    // The platform's Termii account (D-127).
    const { platformSmsDriver } = await import('../../modules/messaging/platform-sms.js');
    return platformSmsDriver(channelCredentials(channel), channel);
  }
  return driverWith(channel.type, channel.provider, channelCredentials(channel));
}

/** A driver from plain credentials (the platform's own sender for billing alerts, D-079). */
export async function platformChannelDriver(type, provider, creds) {
  if (override) return override({ type, provider, platform: true });
  return driverWith(type, provider, creds);
}

async function driverWith(type, provider, creds) {
  const cfg = await getSetting('messaging');
  const channel = { type, provider };
  const key = `${channel.type}:${channel.provider}`;
  switch (key) {
    case 'whatsapp:meta':
    case 'whatsapp:manual':
      return metaWhatsAppDriver(creds, cfg.meta);
    case 'whatsapp:gupshup':
      return gupshupDriver(creds, cfg.gupshup);
    case 'whatsapp:gupshup_partner': {
      if (creds.demo) return gupshupPartnerDriver(creds, null);
      const { partnerClient } = await import('../../modules/messaging/gupshup-partner.js');
      return gupshupPartnerDriver(creds, await partnerClient());
    }
    case 'whatsapp:dialog360':
      return dialog360Driver(creds, cfg.dialog360);
    case 'whatsapp:twilio':
      return twilioDriver(creds, cfg.twilio, 'whatsapp');
    case 'sms:twilio':
      return twilioDriver(creds, cfg.twilio, 'sms');
    case 'sms:termii':
      return termiiDriver(creds, cfg.termii);
    case 'sms:africastalking':
      return africasTalkingDriver(creds, cfg.africastalking);
    case 'telegram:telegram':
      return telegramDriver(creds, cfg.telegram);
    case 'line:line':
      return lineDriver(creds, cfg.line);
    case 'viber:viber':
      return viberDriver(creds, cfg.viber);
    case 'messenger:meta':
      return metaMessengerDriver(creds, cfg.meta, 'messenger');
    case 'instagram:meta':
      return metaMessengerDriver(creds, cfg.meta, 'instagram');
    default:
      return mockChannelDriver(channel.type);
  }
}
