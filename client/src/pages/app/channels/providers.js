/** Connect-flow metadata for messaging providers (labels, fields, help). */
export const TYPES = {
  whatsapp: {
    label: 'WhatsApp',
    blurb: 'Answer customers on the app most of them already use.',
    providers: ['gupshup_partner', 'meta', 'dialog360', 'gupshup', 'twilio', 'manual'],
  },
  sms: {
    label: 'SMS',
    blurb: 'Two-way text messages on a local number or sender ID.',
    providers: ['platform_sms', 'termii', 'africastalking', 'twilio'],
  },
  telegram: {
    label: 'Telegram',
    blurb: 'Connect a bot from @BotFather in under a minute.',
    providers: ['telegram'],
  },
  line: {
    label: 'LINE',
    blurb: 'Answer customers who message your LINE Official Account.',
    providers: ['line'],
  },
  viber: {
    label: 'Viber',
    blurb: 'Answer customers who message your Viber bot.',
    providers: ['viber'],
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

/**
 * Fields per `${type}:${provider}` (provider "meta" for WhatsApp uses Embedded Signup instead).
 * `steps` is the in-app setup guide ([text, link?]); `webhookHelp` shows after connecting.
 */
export const PROVIDERS = {
  'whatsapp:meta': {
    name: 'Official WhatsApp signup',
    blurb:
      'Log in with Facebook and pick or create your WhatsApp Business number. No copying keys.',
    signup: true,
  },
  'whatsapp:dialog360': {
    name: '360dialog',
    blurb:
      'Official WhatsApp partner. Flat monthly licence, no markup on WhatsApp’s fees. Best for high volume.',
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
    steps: [
      [
        'Create a 360dialog account and connect your number with Facebook',
        'https://hub.360dialog.com',
      ],
      ['Open the number in the 360dialog hub and generate an API key'],
      ['Paste the API key here. We set up the webhook for you'],
    ],
  },
  'whatsapp:gupshup_partner': {
    name: 'Enter your number',
    blurb:
      'The easiest way: type your WhatsApp number, log in with Facebook and verify it. No accounts or keys needed.',
    signup: true,
    partner: true,
  },
  'whatsapp:gupshup': {
    name: 'Gupshup (your own account)',
    blurb:
      'Official WhatsApp partner. Lowest cost: pay as you go, no monthly fee. About 15 minutes to set up.',
    fields: [
      { name: 'appName', label: 'Gupshup app name', placeholder: 'MyShopWhatsApp' },
      { name: 'apiKey', label: 'Gupshup API key', secret: true },
      { name: 'source', label: 'Your WhatsApp number', placeholder: '+2348012345678' },
      {
        name: 'appId',
        label: 'App ID',
        optional: true,
        hint: 'Only needed to create templates from here',
      },
    ],
    webhookHelp:
      'In Gupshup, open your app → Webhooks, paste this callback URL and tick Message and Message events:',
    steps: [
      ['Create a free Gupshup account', 'https://www.gupshup.io'],
      ['Create a WhatsApp app and give it a name (that’s your app name)'],
      [
        'Click “Go Live” and log in with Facebook to connect your business number. Gupshup is an official Meta partner, so this works straight away',
      ],
      ['Add credit to your Gupshup wallet (WhatsApp’s message fees are prepaid)'],
      ['Copy your API key (profile menu → API key) and paste it here with the app name and number'],
      ['After connecting, paste the callback URL we show you into Gupshup → Webhooks'],
    ],
  },
  'whatsapp:twilio': {
    name: 'Twilio',
    blurb:
      'Official partner with self-serve sender registration. Very reliable; a small fee per message.',
    fields: twilioFields(true),
    webhookHelp: 'In Twilio, set the sender’s “A message comes in” URL to:',
    steps: [
      ['Create a Twilio account and add billing', 'https://console.twilio.com'],
      [
        'Messaging → Senders → WhatsApp senders: register your number with Facebook (Twilio guides you)',
      ],
      [
        'Copy the Account SID and Auth token from the console home page; paste them here with the number',
      ],
      ['After connecting, paste the webhook URL we show you into the sender’s settings'],
    ],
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
  'sms:platform_sms': {
    name: 'Send SMS through us',
    blurb: 'Quickest: no SMS account or API key. Uses your plan’s SMS allowance.',
    platformSms: true,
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
    steps: [
      ['Create a Termii account and fund your wallet', 'https://accounts.termii.com'],
      ['Request a sender ID (Sender ID → Request); approval usually takes 1–3 days'],
      ['Copy your API key from the dashboard and paste it here with the sender ID'],
    ],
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
    steps: [
      [
        'Create an Africa’s Talking account and an app (not the sandbox)',
        'https://account.africastalking.com',
      ],
      ['Settings → API key: generate a key and note your app username'],
      ['Paste both here, then add the callback URL we show you under SMS → Callback URLs'],
    ],
  },
  'sms:twilio': {
    name: 'Twilio',
    blurb: 'US, UK and global numbers.',
    fields: twilioFields(false),
    webhookHelp: 'In Twilio, set the number’s “A message comes in” webhook to:',
    steps: [
      ['Create a Twilio account and buy a number with SMS', 'https://console.twilio.com'],
      ['US numbers: complete the US registration tab after connecting'],
      ['Paste the Account SID, Auth token and number here'],
    ],
  },
  'telegram:telegram': {
    name: 'Telegram bot',
    blurb: 'Message @BotFather, send /newbot, then paste the token it gives you.',
    fields: [{ name: 'botToken', label: 'Bot token', placeholder: '123456789:AA…', secret: true }],
    steps: [
      ['Open @BotFather in Telegram', 'https://t.me/BotFather'],
      ['Send /newbot, choose a name and a username ending in “bot”'],
      ['Copy the token it replies with and paste it here. We do the rest'],
    ],
  },
  'line:line': {
    name: 'LINE Official Account',
    blurb: 'Paste the channel access token and channel secret from the LINE Developers console.',
    fields: [
      {
        name: 'accessToken',
        label: 'Channel access token (long-lived)',
        secret: true,
        hint: 'Messaging API tab → Channel access token → Issue',
      },
      { name: 'channelSecret', label: 'Channel secret', secret: true, hint: 'Basic settings tab' },
    ],
    steps: [
      ['Create a LINE Official Account and turn on the Messaging API', 'https://manager.line.biz'],
      ['In the LINE Developers console, open the channel', 'https://developers.line.biz/console/'],
      ['Copy the channel secret (Basic settings) and issue a channel access token (Messaging API)'],
      ['Paste both here. We set the webhook for you'],
      [
        'In LINE Official Account Manager, turn off “Auto-response messages” so only your assistant replies',
      ],
    ],
  },
  'viber:viber': {
    name: 'Viber bot',
    blurb: 'Paste your bot’s token from the Viber Admin Panel.',
    fields: [
      {
        name: 'authToken',
        label: 'Bot token',
        secret: true,
        hint: 'Viber Admin Panel → your bot → Token',
      },
      {
        name: 'senderName',
        label: 'Name shown on replies',
        placeholder: 'Ada’s Kitchen',
        optional: true,
      },
    ],
    steps: [
      [
        'Create a bot in the Viber Admin Panel (new bots need a commercial agreement with Viber)',
        'https://partners.viber.com',
      ],
      ['Copy the bot token'],
      ['Paste it here. We set the webhook for you'],
    ],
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
