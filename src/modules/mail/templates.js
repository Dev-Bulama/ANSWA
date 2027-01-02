/**
 * Default system email templates. Seeded into `email_templates`, where admins
 * can edit them. {{{button}}} is rendered by the mailer from buttonUrl/buttonLabel.
 */
export const DEFAULT_TEMPLATES = [
  {
    key: 'verify_email',
    name: 'Verify email address',
    subject: 'Confirm your email for {{brand}}',
    body_html:
      '<h1 style="font-size:22px;margin:0 0 12px">Welcome, {{name}}!</h1><p>Please confirm your email address so we can keep your account secure.</p>{{{button}}}<p style="color:#6b7280;font-size:13px">This link expires in 48 hours. If you didn\'t create an account, you can ignore this email.</p>',
    variables: ['name', 'brand', 'buttonUrl'],
  },
  {
    key: 'email_change',
    name: 'Confirm new email address',
    subject: 'Confirm your new email for {{brand}}',
    body_html:
      '<h1 style="font-size:22px;margin:0 0 12px">Confirm your new email</h1><p>Hi {{name}}, you asked to sign in to {{brand}} with this address from now on. Click the button to confirm it.</p>{{{button}}}<p style="color:#6b7280;font-size:13px">This link expires in 24 hours. Until you confirm, your old address keeps working. If you didn\'t ask for this, ignore this email.</p>',
    variables: ['name', 'brand', 'buttonUrl'],
  },
  {
    key: 'email_changed',
    name: 'Email address changed (to the old address)',
    subject: 'Your {{brand}} email was changed',
    body_html:
      "<p>Hi {{name}}, the email you use to sign in to {{brand}} was changed to <strong>{{newEmail}}</strong>.</p><p>If this wasn't you, reply to this email or contact support right away.</p>",
    variables: ['name', 'brand', 'newEmail'],
  },
  {
    key: 'reset_password',
    name: 'Reset password',
    subject: 'Reset your {{brand}} password',
    body_html:
      '<h1 style="font-size:22px;margin:0 0 12px">Reset your password</h1><p>Hi {{name}}, we received a request to reset your password.</p>{{{button}}}<p style="color:#6b7280;font-size:13px">This link expires in 1 hour. If you didn\'t ask for this, you can ignore this email: your password won\'t change.</p>',
    variables: ['name', 'brand', 'buttonUrl'],
  },
  {
    key: 'invitation',
    name: 'Team invitation',
    subject: '{{inviter}} invited you to {{workspace}} on {{brand}}',
    body_html:
      '<h1 style="font-size:22px;margin:0 0 12px">You\'re invited</h1><p>{{inviter}} invited you to join <strong>{{workspace}}</strong> as {{role}}.</p>{{{button}}}<p style="color:#6b7280;font-size:13px">This invitation expires in 7 days.</p>',
    variables: ['inviter', 'workspace', 'role', 'brand', 'buttonUrl'],
  },
  {
    key: 'welcome',
    name: 'Welcome',
    subject: 'Your AI front desk is ready',
    body_html:
      '<h1 style="font-size:22px;margin:0 0 12px">Welcome to {{brand}}, {{name}}</h1><p>Your workspace <strong>{{workspace}}</strong> is ready. Add your website and your AI assistant will learn your business in minutes.</p>{{{button}}}',
    variables: ['name', 'workspace', 'brand', 'buttonUrl'],
  },
  {
    key: 'two_factor_enabled',
    name: 'Two-factor enabled',
    subject: 'Two-factor authentication is on',
    body_html:
      "<p>Hi {{name}}, two-factor authentication was just turned on for your {{brand}} account.</p><p>If this wasn't you, reset your password right away and contact support.</p>",
    variables: ['name', 'brand'],
  },
  {
    key: 'admin_alert',
    name: 'Platform alert (to staff)',
    subject: '[Alert] {{title}}',
    body_html: '<h1 style="font-size:20px;margin:0 0 12px">{{title}}</h1><p>{{body}}</p>',
    variables: ['name', 'title', 'body'],
  },
  {
    key: 'chat_transcript',
    name: 'Chat transcript (to visitor)',
    subject: 'Your conversation with {{business}}',
    body_html:
      '<h1 style="font-size:20px;margin:0 0 12px">Your chat with {{business}}</h1><p style="color:#6b7280">Here is a copy of your conversation.</p><div style="border-top:1px solid #e5e7eb;padding-top:12px">{{{transcript}}}</div>',
    variables: ['business', 'transcript', 'brand'],
  },
  {
    key: 'widget_install',
    name: 'Widget install instructions (to developer)',
    subject: '{{sender}} asked you to add a chat assistant to {{business}}’s website',
    body_html:
      '<h1 style="font-size:20px;margin:0 0 12px">Add the chat assistant to {{business}}’s website</h1><p>{{sender}} would like the {{business}} AI chat assistant on their website. Paste this snippet just before the closing <code>&lt;/body&gt;</code> tag on every page:</p>{{{snippet}}}<p style="white-space:pre-wrap">{{note}}</p><p>On WordPress, Shopify, Wix, Squarespace, Webflow or Google Tag Manager, use the site’s “custom code” or “footer scripts” setting and paste the same snippet. The chat button appears in the bottom corner once the page reloads.</p>{{{button}}}',
    variables: ['sender', 'business', 'snippet', 'note', 'buttonUrl', 'brand'],
  },
  {
    key: 'notification',
    name: 'Notification (to a team member)',
    subject: '{{title}}',
    body_html:
      '<p>Hi {{name}},</p><h1 style="font-size:20px;margin:0 0 12px">{{title}}</h1><p style="white-space:pre-wrap">{{body}}</p>{{{button}}}<p style="color:#6b7280;font-size:13px">Change which emails you get in Settings → Notifications.</p>',
    variables: ['name', 'title', 'body', 'buttonUrl', 'brand'],
  },
  {
    key: 'contact_form',
    name: 'Contact form (to support)',
    subject: 'New contact message from {{name}}',
    body_html:
      '<p><strong>{{name}}</strong> ({{email}}) from {{company}} wrote:</p><blockquote style="border-left:3px solid #e5e7eb;margin:0;padding-left:12px;white-space:pre-wrap">{{message}}</blockquote>',
    variables: ['name', 'email', 'company', 'message'],
  },
  {
    key: 'order_receipt',
    name: 'Order confirmation (to customer)',
    subject: 'Your order #{{number}} from {{business}}',
    body_html:
      '<h1 style="font-size:20px;margin:0 0 12px">Thanks for your order, {{name}}!</h1><p>{{business}} has received order <strong>#{{number}}</strong>.</p>{{{items}}}<p style="font-size:16px"><strong>Total: {{total}}</strong> · {{paymentStatus}}</p><p>{{fulfilment}}</p>{{{button}}}<p style="color:#6b7280;font-size:13px">Reply to the chat any time if you have a question about your order.</p>',
    variables: [
      'name',
      'business',
      'number',
      'items',
      'total',
      'paymentStatus',
      'fulfilment',
      'buttonUrl',
    ],
  },
  {
    key: 'weekly_digest',
    name: 'Weekly results digest (to the business)',
    subject: '{{business}}: your week with {{brand}}',
    body_html:
      '<h1 style="font-size:20px;margin:0 0 12px">Your last 7 days</h1><p>Hi {{name}}, here is what your AI front desk did for <strong>{{business}}</strong> this week.</p>{{{details}}}{{{button}}}<p style="color:#6b7280;font-size:13px">Turn this email off in Analytics → Weekly email.</p>',
    variables: ['name', 'business', 'details', 'buttonUrl'],
  },
  {
    key: 'monthly_earnings',
    name: 'Monthly "what we earned you" report (to the business)',
    subject: '{{business}}: what your AI front desk did in {{month}}',
    body_html:
      '<h1 style="font-size:20px;margin:0 0 12px">Your {{month}} report</h1><p>Hi {{name}}, here is what {{brand}} did for <strong>{{business}}</strong> last month.</p>{{{details}}}{{{button}}}<p style="color:#6b7280;font-size:13px">Turn this report off in Analytics.</p>',
    variables: ['name', 'business', 'month', 'details', 'buttonUrl'],
  },
  {
    key: 'support_ticket',
    name: 'Support ticket update',
    subject: '[#{{number}}] {{subject}}',
    body_html:
      '<h1 style="font-size:20px;margin:0 0 12px">{{headline}}</h1><p>Hi {{name}},</p><div style="white-space:pre-wrap;border-left:3px solid #e5e7eb;padding-left:12px;margin:12px 0">{{message}}</div>{{{button}}}',
    variables: ['name', 'number', 'subject', 'headline', 'message', 'buttonUrl'],
  },
  {
    key: 'waitlist_joined',
    name: 'Waitlist confirmation',
    subject: 'You’re on the list for {{feature}}',
    body_html:
      '<h1 style="font-size:20px;margin:0 0 12px">You’re on the list</h1><p>Thanks! We’ll email you the moment <strong>{{feature}}</strong> is ready in {{brand}}.</p>',
    variables: ['feature'],
  },
  {
    key: 'sales_document',
    name: 'Quote or invoice (to the business’s customer)',
    subject: 'Your {{kind}} {{number}} from {{business}}',
    body_html:
      '<h1 style="font-size:20px;margin:0 0 12px">{{business}} sent you a {{kind}}</h1><p>Hi {{name}}, {{intro}}</p><p style="font-size:16px"><strong>{{number}} · {{total}}</strong></p><p>{{due}}</p>{{{button}}}<p style="color:#6b7280;font-size:13px">Reply to this email if you have any questions about this {{kind}}.</p>',
    variables: ['name', 'business', 'kind', 'number', 'total', 'due', 'intro', 'buttonUrl'],
  },
  {
    key: 'setup_reminder',
    name: 'Finish setting up (accounts that never set up)',
    subject: '{{subject}}',
    body_html:
      '<h1 style="font-size:22px;margin:0 0 12px">{{headline}}</h1><p>Hi {{name}}, {{intro}}</p>{{{button}}}<p style="color:#6b7280;font-size:13px">{{note}}</p>',
    variables: ['name', 'brand', 'subject', 'headline', 'intro', 'note', 'deleteOn', 'buttonUrl'],
  },
  {
    key: 'payment_alert',
    name: 'Payment alert (to the business)',
    subject: '{{subject}}',
    body_html:
      '<h1 style="font-size:20px;margin:0 0 12px">{{headline}}</h1><p>Hi {{name}}, {{intro}}</p>{{{details}}}{{{button}}}<p style="color:#6b7280;font-size:13px">Sent by your AI assistant for {{business}}. Change these alerts in Settings → Payments.</p>',
    variables: ['name', 'subject', 'headline', 'intro', 'details', 'business', 'buttonUrl'],
  },
  {
    key: 'dns_records_request',
    name: 'DNS records request (to the owner’s web person)',
    subject: '{{sender}} needs DNS records added for {{domain}}',
    body_html:
      '<h1 style="font-size:20px;margin:0 0 12px">Please add the email DNS records for {{domain}}</h1><p>Hi{{greeting}}, {{sender}} of <strong>{{business}}</strong> is setting up business email and asked you to add a few DNS records for <strong>{{domain}}</strong>{{where}}.</p><p>The page below lists every record with copy buttons, the steps for the DNS provider and a live checklist that turns green as the records are found.</p>{{{button}}}<p>{{note}}</p><p style="color:#6b7280;font-size:13px">The page shows only the DNS records: it gives no access to {{business}}’s account. Reply to {{senderEmail}} with any questions.</p>',
    variables: [
      'sender',
      'senderEmail',
      'business',
      'domain',
      'greeting',
      'where',
      'note',
      'buttonUrl',
    ],
  },
  {
    key: 'monitor_alert',
    name: 'Website monitor alert (to escalation contacts)',
    subject: '{{title}}',
    body_html:
      '<h1 style="font-size:20px;margin:0 0 12px">{{title}}</h1><p>Hi {{name}},</p><p>{{body}}</p><p style="color:#6b7280;font-size:13px">You get these because you’re an alert contact for {{site}}.</p>',
    variables: ['name', 'title', 'body', 'site'],
  },
  {
    key: 'order_update',
    name: 'Order status update (to customer)',
    subject: 'Order #{{number}}: {{status}}',
    body_html:
      '<h1 style="font-size:20px;margin:0 0 12px">{{headline}}</h1><p>{{detail}}</p>{{{button}}}<p style="color:#6b7280;font-size:13px">{{business}}</p>',
    variables: ['number', 'status', 'headline', 'detail', 'business', 'buttonUrl'],
  },
  {
    key: 'booking_confirmed',
    name: 'Booking confirmation (to customer)',
    subject: 'Booked: {{service}} on {{when}}',
    body_html:
      '<h1 style="font-size:20px;margin:0 0 12px">You’re booked, {{name}}!</h1><p><strong>{{service}}</strong>{{withStaff}}<br>{{when}} ({{timezone}})<br>{{location}}</p><p>{{depositNote}}</p>{{{button}}}<p style="color:#6b7280;font-size:13px">Need to change it? Use the button above to reschedule or cancel. The calendar invite is attached as a link on that page.</p>',
    variables: [
      'name',
      'service',
      'withStaff',
      'when',
      'timezone',
      'location',
      'depositNote',
      'business',
      'buttonUrl',
    ],
  },
  {
    key: 'booking_reminder',
    name: 'Booking reminder (to customer)',
    subject: 'Reminder: {{service}} {{relative}}',
    body_html:
      '<h1 style="font-size:20px;margin:0 0 12px">See you {{relative}}!</h1><p><strong>{{service}}</strong> at {{business}}<br>{{when}} ({{timezone}})<br>{{location}}</p>{{{button}}}',
    variables: ['service', 'relative', 'when', 'timezone', 'location', 'business', 'buttonUrl'],
  },
  {
    key: 'booking_cancelled',
    name: 'Booking cancelled (to customer)',
    subject: 'Cancelled: {{service}} on {{when}}',
    body_html:
      '<h1 style="font-size:20px;margin:0 0 12px">Your booking was cancelled</h1><p>{{service}} on {{when}} ({{timezone}}) is cancelled. {{reason}}</p>{{{button}}}<p style="color:#6b7280;font-size:13px">{{business}}</p>',
    variables: ['service', 'when', 'timezone', 'reason', 'business', 'buttonUrl'],
  },
  {
    key: 'billing_receipt',
    name: 'Billing: payment receipt',
    subject: 'Receipt {{number}}: {{total}} paid to {{brand}}',
    body_html:
      '<h1 style="font-size:20px;margin:0 0 12px">Thanks, payment received</h1><p>We received <strong>{{total}}</strong> for {{workspace}}: {{description}}.</p><p>Invoice <strong>{{number}}</strong> · paid {{paidAt}}</p>{{{button}}}<p style="color:#6b7280;font-size:13px">The PDF invoice is available in Billing.</p>',
    variables: ['number', 'total', 'workspace', 'description', 'paidAt', 'brand', 'buttonUrl'],
  },
  {
    key: 'billing_payment_failed',
    name: 'Billing: payment failed',
    subject: 'Action needed: we couldn’t charge your card for {{workspace}}',
    body_html:
      '<h1 style="font-size:20px;margin:0 0 12px">Your payment didn’t go through</h1><p>We tried to charge <strong>{{total}}</strong> for {{workspace}} ({{plan}}) but it failed: {{reason}}.</p><p>{{nextStep}}</p>{{{button}}}<p style="color:#6b7280;font-size:13px">Your plan stays active until {{graceUntil}}.</p>',
    variables: ['workspace', 'plan', 'total', 'reason', 'nextStep', 'graceUntil', 'buttonUrl'],
  },
  {
    key: 'billing_action_required',
    name: 'Billing: confirm a payment',
    subject: 'Please confirm your {{total}} payment for {{workspace}}',
    body_html:
      '<h1 style="font-size:20px;margin:0 0 12px">Your bank needs you to confirm a payment</h1><p>Your {{plan}} renewal of <strong>{{total}}</strong> needs a quick confirmation from you before it can go through.</p>{{{button}}}',
    variables: ['workspace', 'plan', 'total', 'buttonUrl'],
  },
  {
    key: 'billing_renewal_reminder',
    name: 'Billing: upcoming renewal',
    subject: 'Your {{plan}} plan renews on {{date}}',
    body_html:
      '<h1 style="font-size:20px;margin:0 0 12px">Renewal coming up</h1><p>{{workspace}} renews on <strong>{{date}}</strong> for <strong>{{total}}</strong>. {{method}}</p>{{{button}}}',
    variables: ['workspace', 'plan', 'date', 'total', 'method', 'buttonUrl'],
  },
  {
    key: 'billing_trial_ending',
    name: 'Billing: trial ending',
    subject: 'Your {{plan}} trial ends on {{date}}',
    body_html:
      '<h1 style="font-size:20px;margin:0 0 12px">Keep everything running</h1><p>Your free trial of {{plan}} for {{workspace}} ends on <strong>{{date}}</strong>. Choose a plan to keep your channels, assistant and data working without interruption.</p>{{{button}}}',
    variables: ['workspace', 'plan', 'date', 'buttonUrl'],
  },
  {
    key: 'billing_downgraded',
    name: 'Billing: moved to the Free plan',
    subject: '{{workspace}} is now on the Free plan',
    body_html:
      '<h1 style="font-size:20px;margin:0 0 12px">You’re on the Free plan now</h1><p>{{reason}} Your data is safe. Features beyond the Free plan are paused until you choose a plan again.</p>{{{button}}}',
    variables: ['workspace', 'reason', 'buttonUrl'],
  },
];
