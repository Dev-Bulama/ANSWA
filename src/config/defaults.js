/**
 * Default values for platform_settings keys. The database value always wins.
 * No brand name lives here: it's set by the seed/admin (branding.name).
 * Provider model names, API versions and base URLs also live here as defaults
 * (added per phase) and are overridable in Admin → Settings.
 */
export const SETTING_DEFAULTS = {
  branding: {
    name: '',
    tagline: '',
    logoUrl: '',
    logoDarkUrl: '',
    faviconUrl: '',
    primaryColor: '#4f46e5',
    accentColor: '#10b981',
    supportEmail: '',
    supportWhatsapp: '',
    defaultCurrency: 'NGN',
    defaultLocale: 'en-NG',
    legalEntity: '',
    address: '',
  },
  security: {
    requireAdmin2fa: true,
    sessionDays: 30,
    passwordMinLength: 10,
    allowRegistration: true,
  },
  email: {
    // auto = mock in Demo Mode when the selected provider has no credentials
    driver: 'auto',
    fromName: '',
    fromEmail: 'no-reply@example.com',
    replyTo: '',
    smtp: { host: '', port: 587, secure: false, user: '' },
    resend: { baseUrl: 'https://api.resend.com' },
    brevo: { baseUrl: 'https://api.brevo.com/v3' },
    ses: { region: 'us-east-1', accessKeyId: '' },
    mailgun: { baseUrl: 'https://api.mailgun.net/v3', domain: '' },
    postmark: { baseUrl: 'https://api.postmarkapp.com', messageStream: 'outbound' },
  },
  storage: {
    driver: 'local',
    s3: { endpoint: '', region: 'auto', bucket: '', accessKeyId: '', forcePathStyle: true },
    signedUrlTtlSeconds: 900,
  },
  maintenance: { enabled: false, message: 'We are doing some quick maintenance. Back shortly.' },
  marketing: {
    heroTitle: 'Your 24/7 AI front desk',
    heroSubtitle:
      'Answers every chat, WhatsApp and phone call, captures every lead, books jobs and takes payments.',
    announcement: '',
  },
};

/** Keys whose values are encrypted secrets (stored in value_enc, never sent to the browser). */
export const SECRET_KEYS = [
  'email.smtp.password',
  'email.resend.apiKey',
  'email.brevo.apiKey',
  'email.ses.secretAccessKey',
  'email.mailgun.apiKey',
  'email.postmark.serverToken',
  'storage.s3.secretAccessKey',
];

/** Feature flags (module toggles) seeded on install. coming_soon renders a teaser. */
export const FEATURE_FLAGS = [
  { key: 'inbox', label: 'Unified inbox', comingSoon: false },
  { key: 'bots', label: 'Bots & training', comingSoon: false },
  { key: 'channels', label: 'Channels', comingSoon: false },
  { key: 'voice', label: 'AI Receptionist', comingSoon: false },
  { key: 'crm', label: 'Contacts & leads', comingSoon: false },
  { key: 'commerce', label: 'Orders & products', comingSoon: false },
  { key: 'bookings', label: 'Bookings', comingSoon: false },
  { key: 'campaigns', label: 'Campaigns', comingSoon: false },
  { key: 'reviews', label: 'Reviews', comingSoon: false },
  { key: 'content', label: 'Content Studio', comingSoon: false },
  { key: 'business_email', label: 'Business Email', comingSoon: false },
  { key: 'toolkit', label: 'Website Toolkit', comingSoon: false },
  { key: 'analytics', label: 'Analytics', comingSoon: false },
  { key: 'domains', label: 'Domains & Hosting', comingSoon: true },
  { key: 'messenger_instagram', label: 'Messenger & Instagram', comingSoon: true },
  { key: 'email_reseller', label: 'Mailbox reseller provisioning', comingSoon: true },
  { key: 'agency', label: 'Agency & white-label', comingSoon: false },
];
