/** Connect-flow metadata for messaging providers (labels, fields, help). */
export const TYPES = {
  whatsapp: {
    label: 'WhatsApp',
    blurb: 'Answer customers on the app most of them already use.',
    providers: ['meta', 'dialog360', 'twilio', 'manual'],
  },
  sms: {
    label: 'SMS',
    blurb: 'Two-way text messages on a local number or sender ID.',
    providers: ['termii', 'africastalking', 'twilio'],
  },
  telegram: {
    label: 'Telegram',
    blurb: 'Connect a bot from @BotFather in under a minute.',
    providers: ['telegram'],
  },
  messenger: {
    label: 'Facebook Messenger',
    blurb: 'Reply to messages sent to your Facebook Page.',
    providers: ['meta'],
  },
  instagram: {
    label: 'Instagram DMs',
    blurb: 'Reply to Instagram direct messages.',
    providers: ['meta'],
  },
};

const twilioFields = (wa) => [
  {
    name: 'accountSid',
    label: 'Account SID',
    placeholder: 'AC…',
    hint: 'Twilio Console → Account info',
  },
  { name: 'authToken', label: 'Auth token', secret: true },
  {
    name: 'from',
    label: wa ? 'WhatsApp sender number' : 'Twilio phone number',
    placeholder: '+15551234567',
  },
  ...(wa
    ? []
    : [
        {
          name: 'messagingServiceSid',
          label: 'Messaging Service SID',
          placeholder: 'MG…',
          optional: true,
          hint: 'Required for US A2P 10DLC traffic',
        },
      ]),
];

/** Fields per `${type}:${provider}` (provider "meta" for WhatsApp uses Embedded Signup instead). */
export const PROVIDERS = {
  'whatsapp:meta': {
    name: 'Official WhatsApp (recommended)',
    blurb:
      'Log in with Facebook and pick or create your WhatsApp Business number. No copying keys.',
    signup: true,
  },
  'whatsapp:dialog360': {
    name: '360dialog',
    blurb: 'Already have a 360dialog account? Paste your channel API key.',
    fields: [
      { name: 'apiKey', label: 'D360 API key', secret: true },
      {
        name: 'address',
        label: 'WhatsApp number',
        placeholder: '+2348012345678',
        optional: true,
        top: true,
      },
    ],
  },
  'whatsapp:twilio': {
    name: 'Twilio',
    blurb: 'Use a WhatsApp sender you set up in Twilio.',
    fields: twilioFields(true),
    webhookHelp: 'In Twilio, set the sender’s “A message comes in” URL to:',
  },
  'whatsapp:manual': {
    name: 'My own Meta app (advanced)',
    blurb: 'For developers with their own Meta app and permanent token.',
    fields: [
      { name: 'accessToken', label: 'Permanent access token', secret: true },
      { name: 'phoneNumberId', label: 'Phone number ID' },
      { name: 'wabaId', label: 'WhatsApp Business Account ID' },
      {
        name: 'appSecret',
        label: 'App secret',
        secret: true,
        hint: 'Used to check that webhooks really come from Meta',
      },
    ],
    webhookHelp:
      'In your Meta app → WhatsApp → Configuration, set this callback URL and verify token, then subscribe to “messages”:',
  },
  'sms:termii': {
    name: 'Termii',
    blurb: 'Nigeria’s popular SMS gateway. Uses your approved sender ID.',
    fields: [
      { name: 'apiKey', label: 'API key', secret: true, hint: 'Termii dashboard → API settings' },
      {
        name: 'senderId',
        label: 'Sender ID',
        placeholder: 'MyShop',
        hint: '3–11 characters, approved by Termii',
      },
    ],
    webhookHelp: 'Set this as the inbound/delivery webhook in your Termii dashboard:',
  },
  'sms:africastalking': {
    name: 'Africa’s Talking',
    blurb: 'SMS across Kenya, Nigeria, Uganda, Ghana and more.',
    fields: [
      {
        name: 'username',
        label: 'Username',
        hint: 'Your app username (not "sandbox" for live traffic)',
      },
      { name: 'apiKey', label: 'API key', secret: true },
      { name: 'from', label: 'Short code or sender ID', optional: true },
    ],
    webhookHelp: 'Set this as the Incoming Messages and Delivery Reports callback URL:',
  },
  'sms:twilio': {
    name: 'Twilio',
    blurb: 'US, UK and global numbers.',
    fields: twilioFields(false),
    webhookHelp: 'In Twilio, set the number’s “A message comes in” webhook to:',
  },
  'telegram:telegram': {
    name: 'Telegram bot',
    blurb: 'Message @BotFather, send /newbot, then paste the token it gives you.',
    fields: [{ name: 'botToken', label: 'Bot token', placeholder: '123456789:AA…', secret: true }],
  },
  'messenger:meta': {
    name: 'Facebook Page',
    blurb: 'Paste a Page access token with pages_messaging.',
    fields: [
      { name: 'pageId', label: 'Page ID' },
      { name: 'pageToken', label: 'Page access token', secret: true },
    ],
  },
  'instagram:meta': {
    name: 'Instagram professional account',
    blurb: 'Uses the Facebook Page linked to your Instagram account.',
    fields: [
      { name: 'pageId', label: 'Instagram account ID' },
      { name: 'pageToken', label: 'Page access token', secret: true },
    ],
  },
};

export function providerAllowed(options, type, provider) {
  const p = options?.providers?.[type];
  if (p == null) return false;
  if (typeof p === 'object') return Boolean(p[provider]);
  return Boolean(p);
}

export const STATUS_BADGE = {
  active: ['success', 'Connected'],
  pending: ['warning', 'Pending'],
  error: ['danger', 'Needs attention'],
  disconnected: ['secondary', 'Disconnected'],
};
