import {
  Home,
  Inbox,
  Bot,
  Radio,
  PhoneCall,
  Users,
  ShoppingBag,
  CalendarDays,
  Megaphone,
  Star,
  Sparkles,
  Mail,
  ShieldCheck,
  BarChart3,
  Globe,
  Puzzle,
  Settings,
  CreditCard,
  LifeBuoy,
  Rocket,
  LayoutTemplate,
  Zap,
} from 'lucide-react';

/**
 * Dashboard sidebar (order from the brief, Section 9). `phase` marks modules
 * that aren't built yet; their page explains what's coming and when.
 * `flag` ties an item to an admin feature flag.
 */
export const WORKSPACE_NAV = [
  { key: 'home', label: 'Home', icon: Home, path: '' },
  {
    key: 'inbox',
    label: 'Inbox',
    icon: Inbox,
    path: 'inbox',
    flag: 'inbox',
    blurb:
      'Every chat, WhatsApp message, SMS, email and call in one real-time inbox, with AI suggested replies and smooth handoff from the bot to your team.',
  },
  {
    key: 'bots',
    label: 'Bots & Training',
    icon: Bot,
    path: 'bots',
    flag: 'bots',
    blurb:
      'Train your AI on your website, documents, FAQs and products. Test it in the playground and see the sources behind every answer.',
  },
  {
    key: 'channels',
    label: 'Channels',
    icon: Radio,
    path: 'channels',
    flag: 'channels',
    blurb:
      'Put the chat widget on your website in one click, then connect WhatsApp, SMS and Telegram.',
  },
  {
    key: 'receptionist',
    label: 'AI Receptionist',
    icon: PhoneCall,
    path: 'receptionist',
    flag: 'voice',
    blurb:
      'Get a phone number or forward your line. Your AI answers calls, books jobs, transfers urgent calls and texts back missed callers.',
  },
  {
    key: 'contacts',
    label: 'Contacts & Leads',
    icon: Users,
    path: 'contacts',
    flag: 'crm',
    blurb:
      'Contacts created automatically from every channel, lead scoring, a pipeline board, tasks and reminders.',
  },
  {
    key: 'orders',
    label: 'Orders & Products',
    icon: ShoppingBag,
    path: 'orders',

    flag: 'commerce',
    blurb:
      'Your catalogue, in-chat checkout and payment links with Paystack, Flutterwave, Stripe and PayPal.',
  },
  {
    key: 'bookings',
    label: 'Bookings',
    icon: CalendarDays,
    path: 'bookings',

    flag: 'bookings',
    blurb: 'Services, staff availability, Google Calendar sync, deposits and automatic reminders.',
  },
  {
    key: 'campaigns',
    label: 'Campaigns',
    icon: Megaphone,
    path: 'campaigns',
    flag: 'campaigns',
    blurb: 'Broadcasts to opted-in customers on WhatsApp, SMS and email, with revenue attribution.',
  },
  {
    key: 'automations',
    label: 'Automations',
    icon: Zap,
    path: 'automations',
    blurb:
      'Ready-made follow-ups: thank-yous, reorder reminders, win-backs, rebooking and team tasks.',
  },
  {
    key: 'reviews',
    label: 'Reviews',
    icon: Star,
    path: 'reviews',
    flag: 'reviews',
    blurb: 'Automatic review requests after every order or appointment, and AI-drafted replies.',
  },
  {
    key: 'content',
    label: 'Content Studio',
    icon: Sparkles,
    path: 'content',
    flag: 'content',
    blurb: 'On-brand images, captions and ad copy in English, Pidgin, Yoruba, Hausa and Igbo.',
  },
  {
    key: 'growth',
    label: 'Growth Agent',
    icon: Rocket,
    path: 'growth',
    flag: 'growth',
    blurb:
      'An AI that finds businesses who need what you sell, emails them and follows up until they respond.',
  },
  {
    key: 'email',
    label: 'Business Email',
    icon: Mail,
    path: 'email',
    flag: 'business_email',
    blurb: 'Send and receive as info@yourbusiness.com, right in your inbox, with guided DNS setup.',
  },
  {
    key: 'sites',
    label: 'Website builder',
    icon: LayoutTemplate,
    path: 'sites',
    flag: 'sites',
    blurb:
      'Build a website or sales page in minutes: AI writes it, buttons open WhatsApp, chat or your shop, forms become leads.',
  },
  {
    key: 'toolkit',
    label: 'Website Toolkit',
    icon: ShieldCheck,
    path: 'toolkit',
    flag: 'toolkit',
    blurb: 'SEO audits with AI fixes, uptime and SSL monitoring and passive security checks.',
  },
  {
    key: 'analytics',
    label: 'Analytics',
    icon: BarChart3,
    path: 'analytics',
    flag: 'analytics',
    blurb:
      'The revenue, leads and bookings your AI front desk brought in, plus the questions it couldn’t answer.',
  },
  {
    key: 'domains',
    label: 'Domains & Hosting',
    icon: Globe,
    path: 'domains',
    flag: 'domains',
    blurb: 'Buy a domain and hosting for your business without leaving the dashboard.',
  },
  {
    key: 'integrations',
    label: 'Integrations',
    icon: Puzzle,
    path: 'integrations',
    blurb: 'Connect Zapier, Make, Google Sheets, webhooks and the developer API.',
  },
  { key: 'settings', label: 'Settings', icon: Settings, path: 'settings' },
  {
    key: 'billing',
    label: 'Billing',
    icon: CreditCard,
    path: 'billing',
    blurb:
      'Your plan, usage, invoices, add-ons and top-ups, paid with Paystack, Flutterwave or Stripe.',
  },
  {
    key: 'help',
    label: 'Help',
    icon: LifeBuoy,
    path: 'help',
    blurb: 'Guides, video walkthroughs, the support assistant and tickets.',
  },
];

export const SETTINGS_NAV = [
  { key: 'workspace', label: 'Business profile', path: 'settings/workspace' },
  { key: 'team', label: 'Team', path: 'settings/team' },
  { key: 'profile', label: 'My profile', path: 'settings/profile' },
  { key: 'security', label: 'Security', path: 'settings/security' },
  { key: 'ai', label: 'AI keys & usage', path: 'settings/ai' },
  { key: 'inbox', label: 'Inbox & saved replies', path: 'settings/inbox' },
  { key: 'crm', label: 'Contacts & pipeline', path: 'settings/crm' },
  { key: 'notifications', label: 'Notifications', path: 'settings/notifications' },
  { key: 'payments', label: 'Payments', path: 'settings/payments' },
];
