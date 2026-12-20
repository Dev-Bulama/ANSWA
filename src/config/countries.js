/**
 * Country defaults applied when a workspace is created (currency, timezone,
 * locale, channel strategy). NG → WhatsApp-first, US → Voice/SMS-first.
 */
export const COUNTRIES = {
  NG: {
    name: 'Nigeria',
    currency: 'NGN',
    timezone: 'Africa/Lagos',
    locale: 'en-NG',
    channels: ['whatsapp', 'web', 'sms'],
  },
  US: {
    name: 'United States',
    currency: 'USD',
    timezone: 'America/New_York',
    locale: 'en-US',
    channels: ['voice', 'sms', 'web'],
  },
  GH: {
    name: 'Ghana',
    currency: 'GHS',
    timezone: 'Africa/Accra',
    locale: 'en-GH',
    channels: ['whatsapp', 'web', 'sms'],
  },
  KE: {
    name: 'Kenya',
    currency: 'KES',
    timezone: 'Africa/Nairobi',
    locale: 'en-KE',
    channels: ['whatsapp', 'web', 'sms'],
  },
  ZA: {
    name: 'South Africa',
    currency: 'ZAR',
    timezone: 'Africa/Johannesburg',
    locale: 'en-ZA',
    channels: ['whatsapp', 'web', 'sms'],
  },
  GB: {
    name: 'United Kingdom',
    currency: 'GBP',
    timezone: 'Europe/London',
    locale: 'en-GB',
    channels: ['web', 'whatsapp', 'voice'],
  },
  CA: {
    name: 'Canada',
    currency: 'CAD',
    timezone: 'America/Toronto',
    locale: 'en-CA',
    channels: ['voice', 'sms', 'web'],
  },
};

/** Billing currencies offered on plans (others pay in USD). */
export const BILLING_CURRENCIES = ['NGN', 'USD'];

export function countryDefaults(code) {
  return (
    COUNTRIES[code] ?? {
      name: code,
      currency: 'USD',
      timezone: 'UTC',
      locale: 'en',
      channels: ['web', 'whatsapp'],
    }
  );
}

export const INDUSTRIES = [
  'restaurant',
  'retail',
  'fashion',
  'real_estate',
  'clinic',
  'salon',
  'school',
  'home_services',
  'law_firm',
  'auto_repair',
  'music_artist',
  'other',
];
