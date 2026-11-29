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
    key: 'contact_form',
    name: 'Contact form (to support)',
    subject: 'New contact message from {{name}}',
    body_html:
      '<p><strong>{{name}}</strong> ({{email}}) from {{company}} wrote:</p><blockquote style="border-left:3px solid #e5e7eb;margin:0;padding-left:12px;white-space:pre-wrap">{{message}}</blockquote>',
    variables: ['name', 'email', 'company', 'message'],
  },
];
