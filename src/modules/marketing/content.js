/**
 * Marketing content used by the EJS site. Admin-managed landing sections arrive
 * in Phase 12 (CMS); these are the defaults. Brand name is injected at render.
 */
export const FEATURES = [
  {
    slug: 'ai-chatbot',
    icon: 'chat',
    title: 'AI chatbot trained on your business',
    short:
      'Learns your website, documents and products in minutes, then answers customers 24/7 with sources.',
    points: [
      'Trains on your website, PDFs, FAQs and catalogue',
      'Answers with citations, says "I don’t know" instead of guessing',
      'One line of code or a WordPress plugin to install',
      'Hosted chat page and QR code if you have no website',
      'Popups that start chats: on your pricing page, after a scroll, or as visitors leave',
      'Customers rate every chat; you see your satisfaction score and hear about bad ones',
    ],
  },
  {
    slug: 'growth-agent',
    icon: 'megaphone',
    title: 'AI Growth Agent that finds customers for you',
    short:
      'Finds businesses that need what you sell, emails them personally, follows up until they buy and answers their replies, on autopilot.',
    points: [
      'Finds businesses by type and city (Google and map listings) and reads their websites',
      'Writes a short, personal first email about their business, not a mass mailing',
      'Follows up within minutes of a click, then on a schedule until they buy',
      'Answers replies with AI and hands you the ones a person should take',
      'Interested people become leads in your CRM; paid orders mark them as customers',
      'Unsubscribe link, daily limits and consent rules built in to protect your domain',
    ],
    steps: [
      [
        'Tell it what you sell',
        'Describe your offer, pick the kinds of businesses and the cities. AI can write the description for you.',
      ],
      [
        'It finds and writes',
        'Every day it finds new businesses, checks their website for an email address and how they handle customers, and writes each one a personal note.',
      ],
      [
        'It follows up until they buy',
        'Someone clicks? A follow-up lands minutes later, then each email takes a new angle: how it works, results, price, common worries, a direct question.',
      ],
      [
        'You get customers',
        'Replies are answered for you, hot leads go to your CRM, and you see who became a customer.',
      ],
    ],
  },
  {
    slug: 'whatsapp',
    icon: 'whatsapp',
    title: 'WhatsApp Business, connected in one click',
    short:
      'Connect your number with Meta’s official API and let AI reply instantly, with your team stepping in any time.',
    points: [
      'Official WhatsApp Cloud API with Embedded Signup',
      'Templates, buttons, catalogues and voice notes',
      '24-hour window awareness and opt-out handling',
      'Click-to-WhatsApp links and QR codes',
    ],
  },
  {
    slug: 'facebook-instagram',
    icon: 'chat',
    title: 'Facebook & Instagram on autopilot',
    short:
      'AI answers your Facebook and Instagram DMs and comments, and posts your designs on schedule.',
    points: [
      'Messenger and Instagram DMs answered by AI in the same inbox',
      'Replies to comments on your posts automatically',
      'Post or schedule flyers from the Content Studio to your Page and Instagram',
      'Facebook lead ads go straight into your CRM',
    ],
  },
  {
    slug: 'reviews',
    icon: 'star',
    title: 'Google reviews, answered for you',
    short:
      'Connect your Google Business Profile: AI replies to every review, posts updates and keeps your hours right, while customers are asked for reviews at the right moment.',
    points: [
      'Automatic AI replies to Google reviews: good ones go out at once, low ones wait for your OK',
      'Post offers and news to your Google listing in Search and Maps',
      'Opening hours kept in sync with your booking hours',
      'Automatic review requests after every sale or visit, with one link for everyone',
      'All your reviews and replies in one dashboard',
    ],
  },
  {
    slug: 'ai-receptionist',
    icon: 'phone',
    title: 'AI receptionist for every call',
    short:
      'Answers calls in a natural voice, books jobs, takes messages and transfers urgent calls to you.',
    points: [
      'Get a local number or forward your existing line',
      'Books appointments and captures caller details',
      'Missed-call text-back within seconds',
      'Transcripts, summaries and instant alerts',
    ],
  },
  {
    slug: 'unified-inbox',
    icon: 'inbox',
    title: 'One inbox for every channel',
    short:
      'Website chat, WhatsApp, SMS, email and calls in one place, with AI suggested replies for your team.',
    points: [
      'Real-time inbox on desktop and phone',
      'Automatic handoff from AI to a human',
      'AI copilot: suggest, summarise, translate',
      'Notes, assignments and canned replies',
    ],
  },
  {
    slug: 'crm',
    icon: 'users',
    title: 'Leads & CRM that fill themselves',
    short:
      'Every conversation becomes a contact. Score leads, track deals and never forget a follow-up.',
    points: [
      'Auto-created, deduplicated contacts',
      'Pipeline board, tasks and reminders',
      'Lead scoring with AI',
      'CSV import/export and Zapier triggers',
    ],
  },
  {
    slug: 'commerce',
    icon: 'cart',
    title: 'Sell and get paid inside the chat',
    short: 'Customers browse, order and pay without leaving WhatsApp or your website chat.',
    points: [
      'Catalogue with variants and stock',
      'Paystack, Flutterwave, Stripe and PayPal payment links',
      '“Where is my order?” answered automatically',
      'Abandoned-inquiry follow-ups',
      'Product cards with photos and “Add to cart” buttons in WhatsApp and chat',
      'A loud alarm, and a phone call if you want, the moment a payment lands',
      'Bank transfers with receipt checks, and branded receipts',
    ],
  },
  {
    slug: 'airtime-data-bills',
    icon: 'zap',
    title: 'Automate your airtime, data and bills business',
    short:
      'Already sell airtime, data, electricity tokens or TV renewals? Your customers order and pay in your chat, and your own VTpass wallet delivers instantly. We don’t sell recharge ourselves: we automate your sales.',
    points: [
      'Connect your own VTpass account once: every network, DisCo and TV plan is filled in for you to review',
      'Set your own service charge on every sale',
      'Meter and smart-card numbers checked before payment',
      'Tokens delivered in the chat, by SMS and on the receipt, with automatic retries',
    ],
  },
  {
    slug: 'bookings',
    icon: 'calendar',
    title: 'Bookings & appointments',
    short:
      'Let customers book over chat, WhatsApp, SMS or phone, with reminders that cut no-shows.',
    points: [
      'Staff availability and buffers',
      'Google Calendar sync',
      'Deposits and reminders',
      'Hosted booking page',
    ],
  },
  {
    slug: 'campaigns',
    icon: 'megaphone',
    title: 'Broadcasts & campaigns',
    short:
      'Send WhatsApp, SMS and email campaigns to opted-in customers and see the revenue they bring.',
    points: [
      'Segments and personalisation',
      'Consent enforcement built in',
      'A/B tests and drip sequences',
      'Revenue attribution',
    ],
  },
  {
    slug: 'content-studio',
    icon: 'sparkles',
    title: 'AI Content Studio',
    short:
      'Create on-brand flyers, product shots and captions in English, Pidgin, Yoruba, Hausa and Igbo.',
    points: [
      'Image generation with your Brand Kit',
      'Captions, ad copy and descriptions',
      'Content calendar',
      'Link-in-bio page',
    ],
  },
  {
    slug: 'website-toolkit',
    icon: 'shield',
    title: 'Website Toolkit',
    short:
      'SEO audits, uptime and SSL monitoring and passive security checks, explained in plain English.',
    points: [
      'One-click SEO audit with AI fixes',
      'Uptime, SSL and domain expiry alerts',
      'Security headers and email records check',
      'Public status page',
      'AI search check: does ChatGPT or Google’s AI recommend you? Plus the fixes',
    ],
  },
  {
    slug: 'business-email',
    icon: 'mail',
    title: 'Professional business email',
    short: 'Send and receive as info@yourbusiness.com, right inside the same inbox as your chats.',
    points: [
      'Guided DNS setup with live checker',
      'Shared team inboxes and aliases',
      'AI email assistant',
      'Works with Zoho, Google Workspace and Microsoft 365',
    ],
  },
  {
    slug: 'domains-hosting',
    icon: 'globe',
    title: 'Domains & hosting, bought in your dashboard',
    short:
      'Search for yourbusiness.com or .com.ng, pay by card or bank transfer, and it’s registered in your name in minutes.',
    points: [
      'Search every popular ending (.com, .com.ng, .ng, .net, .org) and see the price in your currency',
      'Pay by card or bank transfer; registered in your business’s name',
      'Optional website hosting, pointed at your new domain for you',
      'One click adds your business email records: nothing to copy and paste',
      'Auto-renew with your saved card and reminders before anything expires',
    ],
    steps: [
      ['Search', 'Type your business name and pick an ending that’s free.'],
      ['Pay', 'Pay by card or bank transfer. Add hosting if you need a website.'],
      ['It’s yours', 'We register it within minutes and tell you when it’s ready.'],
      ['Connect email', 'Click “Connect business email” and the records are added for you.'],
    ],
  },
  {
    slug: 'analytics',
    icon: 'chart',
    title: 'Analytics that show the money',
    short: 'See the revenue, leads and bookings your AI front desk brought in, every week.',
    points: [
      'Revenue generated, front and centre',
      'Unanswered questions to improve your AI',
      'Busiest hours and channels',
      'Weekly email digest',
      'Monthly “what we earned you” report by email and WhatsApp',
      'CSV and PDF reports',
    ],
  },
  {
    slug: 'developer-api',
    icon: 'globe',
    title: 'Developer API, webhooks and Zapier',
    short:
      'Connect anything: a REST API with scoped keys, signed webhooks, Zapier, Make and Google Sheets.',
    points: [
      'Scoped API keys you can revoke any time',
      'Push leads in from any website form',
      'Signed webhooks for new chats, orders, bookings and more',
      'OpenAPI spec and copy-paste examples',
      'Two-way HubSpot contact sync',
    ],
  },
];

export const INDUSTRIES = [
  {
    slug: 'restaurants',
    title: 'Restaurants',
    pitch:
      'Take orders on WhatsApp, share the menu, collect payment and answer “Una dey open?” at 11pm.',
  },
  {
    slug: 'retail',
    title: 'Retail & Supermarkets',
    pitch: 'Answer stock and price questions instantly, take orders and broadcast weekly promos.',
  },
  {
    slug: 'fashion',
    title: 'Fashion',
    pitch: 'Share catalogues with sizes, book fittings and create Instagram-ready content.',
  },
  {
    slug: 'real-estate',
    title: 'Real Estate',
    pitch: 'Qualify buyers and tenants, share listings and book viewings while you’re on site.',
  },
  {
    slug: 'clinics',
    title: 'Clinics',
    pitch:
      'Book appointments, send reminders and answer common questions without storing medical details.',
  },
  {
    slug: 'salons',
    title: 'Salons & Spas',
    pitch:
      'Fill your calendar with bookings over WhatsApp and cut no-shows with reminders and deposits.',
  },
  {
    slug: 'schools',
    title: 'Schools',
    pitch: 'Answer admission and fees questions for parents, any time of day.',
  },
  {
    slug: 'home-services',
    title: 'HVAC, Plumbing & Home Services',
    pitch: 'Never miss a job: AI answers every call, books visits and texts back missed callers.',
  },
  {
    slug: 'law-firms',
    title: 'Law Firms',
    pitch: 'Screen new enquiries, book consultations and route urgent matters to the right lawyer.',
  },
  {
    slug: 'auto-repair',
    title: 'Auto Repair',
    pitch: 'Give quotes ranges, book service slots and update customers when their car is ready.',
  },
];

export const INTEGRATIONS = [
  { name: 'WhatsApp Business (Meta)', category: 'Messaging' },
  { name: '360dialog', category: 'Messaging' },
  { name: 'Twilio', category: 'Voice & SMS' },
  { name: 'Termii', category: 'SMS' },
  { name: "Africa's Talking", category: 'SMS' },
  { name: 'Telegram', category: 'Messaging' },
  { name: 'OpenAI', category: 'AI' },
  { name: 'Anthropic Claude', category: 'AI' },
  { name: 'Paystack', category: 'Payments' },
  { name: 'Flutterwave', category: 'Payments' },
  { name: 'Stripe', category: 'Payments' },
  { name: 'Google Calendar', category: 'Bookings' },
  { name: 'Google Sheets', category: 'CRM' },
  { name: 'WordPress', category: 'Website' },
  { name: 'Shopify', category: 'Website' },
  { name: 'Zapier & Make', category: 'Automation' },
  { name: 'Cloudflare', category: 'Email & DNS' },
  { name: 'Zoho Mail', category: 'Email' },
];

export const LEGAL_SLUGS = [
  'terms',
  'privacy',
  'acceptable-use',
  'dpa',
  'cookies',
  'ndpr-gdpr',
  'ai-use',
];
