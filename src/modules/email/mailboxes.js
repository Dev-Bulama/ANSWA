/**
 * Option C: full mailbox providers. Each wizard explains the provider's own sign-up, then we generate the
 * exact DNS records it needs and check them live. Values the provider generates per customer
 * (verification codes, DKIM keys, Microsoft tenant) are pasted in by the user (`fields`).
 * Host names and MX values are the providers' published defaults; the guide links to their help pages.
 */
export const MAILBOX_PROVIDERS = {
  zoho: {
    label: 'Zoho Mail',
    price: 'Free plan for up to 5 users; paid plans from about $1 per user a month',
    signup: 'https://www.zoho.com/mail/zohomail-pricing.html',
    help: 'https://www.zoho.com/mail/help/adminconsole/domain-verification.html',
    steps: [
      'Sign up for Zoho Mail and choose “Sign up with a domain I already own”.',
      'Zoho shows a TXT verification code that looks like zoho-verification=zb12345678.zmverify.zoho.com. Paste it below.',
      'In Zoho’s admin console, open Domains → Email configuration → DKIM, add a selector and copy the TXT value. Paste it below.',
      'Add the records in the table to your DNS, then come back and check.',
    ],
    fields: [
      {
        key: 'verification',
        label: 'Zoho verification code',
        placeholder: 'zoho-verification=zb12345678.zmverify.zoho.com',
        pattern: '^zoho-verification=\\S+$',
      },
      {
        key: 'dkimSelector',
        label: 'DKIM selector',
        placeholder: 'zmail',
        optional: true,
        pattern: '^[a-z0-9._-]{1,63}$',
      },
      {
        key: 'dkim',
        label: 'DKIM TXT value',
        placeholder: 'v=DKIM1; k=rsa; p=…',
        optional: true,
        pattern: '^v=DKIM1',
      },
    ],
    records: (v) => [
      {
        purpose: 'provider',
        type: 'TXT',
        host: '@',
        value: v.verification || 'zoho-verification=(paste your code)',
      },
      { purpose: 'mx', type: 'MX', host: '@', value: 'mx.zoho.com', priority: 10 },
      { purpose: 'mx', type: 'MX', host: '@', value: 'mx2.zoho.com', priority: 20 },
      { purpose: 'mx', type: 'MX', host: '@', value: 'mx3.zoho.com', priority: 50 },
      ...(v.dkim
        ? [
            {
              purpose: 'dkim',
              type: 'TXT',
              host: `${v.dkimSelector || 'zmail'}._domainkey`,
              value: v.dkim,
            },
          ]
        : []),
    ],
    spfInclude: 'zoho.com',
  },
  google: {
    label: 'Google Workspace',
    price: 'From about $7 per user a month (14-day trial)',
    signup: 'https://workspace.google.com/',
    help: 'https://support.google.com/a/answer/140034',
    steps: [
      'Sign up for Google Workspace with your domain.',
      'In the setup screens Google shows a TXT verification record starting with google-site-verification=. Paste it below.',
      'After verifying, open Admin console → Apps → Google Workspace → Gmail → Authenticate email, generate a DKIM key and paste the TXT value below.',
      'Add the records in the table to your DNS, then come back and check.',
    ],
    fields: [
      {
        key: 'verification',
        label: 'Google verification record',
        placeholder: 'google-site-verification=…',
        pattern: '^google-site-verification=\\S+$',
      },
      {
        key: 'dkim',
        label: 'DKIM TXT value (google._domainkey)',
        placeholder: 'v=DKIM1; k=rsa; p=…',
        optional: true,
        pattern: '^v=DKIM1',
      },
    ],
    records: (v) => [
      {
        purpose: 'provider',
        type: 'TXT',
        host: '@',
        value: v.verification || 'google-site-verification=(paste your code)',
      },
      { purpose: 'mx', type: 'MX', host: '@', value: 'smtp.google.com', priority: 1 },
      ...(v.dkim
        ? [{ purpose: 'dkim', type: 'TXT', host: 'google._domainkey', value: v.dkim }]
        : []),
    ],
    spfInclude: '_spf.google.com',
  },
  microsoft: {
    label: 'Microsoft 365',
    price: 'From about $6 per user a month',
    signup: 'https://www.microsoft.com/microsoft-365/business',
    help: 'https://learn.microsoft.com/microsoft-365/admin/get-help-with-domains/create-dns-records-at-any-dns-hosting-provider',
    steps: [
      'Sign up for Microsoft 365 and add your domain in the admin centre (Settings → Domains).',
      'Microsoft shows a TXT record that looks like MS=ms12345678. Paste it below.',
      'Paste your tenant’s initial domain (it ends in .onmicrosoft.com) so we can build the DKIM records.',
      'Add the records in the table to your DNS, then come back and check.',
    ],
    fields: [
      {
        key: 'verification',
        label: 'Microsoft verification record',
        placeholder: 'MS=ms12345678',
        pattern: '^MS=ms\\d+$',
      },
      {
        key: 'tenant',
        label: 'Initial domain',
        placeholder: 'yourcompany.onmicrosoft.com',
        optional: true,
        pattern: '^[a-z0-9-]+\\.onmicrosoft\\.com$',
      },
    ],
    records: (v, domain) => {
      const dashed = domain.replace(/\./g, '-');
      const tenant = (v.tenant || '').replace(/\.onmicrosoft\.com$/, '');
      return [
        {
          purpose: 'provider',
          type: 'TXT',
          host: '@',
          value: v.verification || 'MS=(paste your code)',
        },
        {
          purpose: 'mx',
          type: 'MX',
          host: '@',
          value: `${dashed}.mail.protection.outlook.com`,
          priority: 0,
        },
        {
          purpose: 'autodiscover',
          type: 'CNAME',
          host: 'autodiscover',
          value: 'autodiscover.outlook.com',
        },
        ...(tenant
          ? ['selector1', 'selector2'].map((s) => ({
              purpose: 'dkim',
              type: 'CNAME',
              host: `${s}._domainkey`,
              value: `${s}-${dashed}._domainkey.${tenant}.onmicrosoft.com`,
            }))
          : []),
      ];
    },
    spfInclude: 'spf.protection.outlook.com',
  },
  titan: {
    label: 'Titan Email',
    price: 'Often included with hosting; standalone plans from about $1 per mailbox a month',
    signup: 'https://titan.email/',
    help: 'https://support.titan.email/hc/en-us/articles/900000215446',
    steps: [
      'Create your Titan account (or open it from your hosting panel) and add your domain.',
      'In Titan’s control panel open Domain → DNS records and copy the DKIM TXT value. Paste it below.',
      'Add the records in the table to your DNS, then come back and check.',
    ],
    fields: [
      {
        key: 'dkim',
        label: 'DKIM TXT value (titan1._domainkey)',
        placeholder: 'v=DKIM1; k=rsa; p=…',
        optional: true,
        pattern: '^v=DKIM1',
      },
    ],
    records: (v) => [
      { purpose: 'mx', type: 'MX', host: '@', value: 'mx1.titan.email', priority: 10 },
      { purpose: 'mx', type: 'MX', host: '@', value: 'mx2.titan.email', priority: 20 },
      ...(v.dkim
        ? [{ purpose: 'dkim', type: 'TXT', host: 'titan1._domainkey', value: v.dkim }]
        : []),
    ],
    spfInclude: 'spf.titan.email',
  },
  hostinger: {
    label: 'Hostinger Email',
    price: 'Included with many Hostinger plans',
    signup: 'https://www.hostinger.com/business-email',
    help: 'https://support.hostinger.com/en/articles/4456413',
    steps: [
      'In hPanel open Emails, choose your domain and create the mailboxes you need.',
      'hPanel → Emails → Email configuration shows a DKIM record. Paste its TXT value below.',
      'Add the records in the table to your DNS (hPanel can do it for you if your domain uses Hostinger’s nameservers), then check.',
    ],
    fields: [
      {
        key: 'dkim',
        label: 'DKIM TXT value (hostingermail1._domainkey)',
        placeholder: 'v=DKIM1; k=rsa; p=…',
        optional: true,
        pattern: '^v=DKIM1',
      },
    ],
    records: (v) => [
      { purpose: 'mx', type: 'MX', host: '@', value: 'mx1.hostinger.com', priority: 5 },
      { purpose: 'mx', type: 'MX', host: '@', value: 'mx2.hostinger.com', priority: 10 },
      ...(v.dkim
        ? [{ purpose: 'dkim', type: 'TXT', host: 'hostingermail1._domainkey', value: v.dkim }]
        : []),
    ],
    spfInclude: '_spf.mail.hostinger.com',
  },
};

/** Registrar-specific "add a DNS record" guides (steps; the dashboard shows them next to the table). */
export const REGISTRAR_GUIDES = {
  namecheap: {
    label: 'Namecheap',
    steps: [
      'Sign in and open Domain List → Manage next to your domain.',
      'Open the Advanced DNS tab.',
      'Under Host Records click Add New Record, choose the type, and paste Host and Value. For MX records use the Mail Settings section and choose Custom MX.',
      'Click the green tick to save each record.',
    ],
  },
  godaddy: {
    label: 'GoDaddy',
    steps: [
      'Sign in and open My Products → DNS next to your domain.',
      'Click Add New Record and choose the type.',
      'Paste the Name (use @ for the root) and Value, set Priority for MX records, and Save.',
    ],
  },
  hostinger: {
    label: 'Hostinger hPanel',
    steps: [
      'Open hPanel → Domains → your domain → DNS / Nameservers.',
      'In Manage DNS records choose the type, paste Name and Points to / Content, set Priority for MX records.',
      'Click Add Record. To replace existing MX records, delete the old ones first.',
    ],
  },
  cloudflare: {
    label: 'Cloudflare',
    steps: [
      'Open your site in the Cloudflare dashboard → DNS → Records.',
      'Click Add record, choose the type and paste Name and Content (CNAME records must be “DNS only”, grey cloud).',
      'Or paste a scoped API token above and we’ll add everything for you.',
    ],
  },
  whogohost: {
    label: 'Whogohost',
    steps: [
      'Sign in to the client area → Domains → My Domains → Manage Domain.',
      'Open DNS Management (or Manage DNS).',
      'Add each record with Host Name, Record Type and Address, set Priority for MX, then Save Changes.',
    ],
  },
  qservers: {
    label: 'Qservers',
    steps: [
      'Sign in to the client area → Domains → My Domains → Manage.',
      'Open DNS Management.',
      'Add each record (Host, Type, Value, Priority for MX) and save. If your domain points to Qservers hosting, use cPanel → Zone Editor instead.',
    ],
  },
  truehost: {
    label: 'Truehost',
    steps: [
      'Sign in to the client area → Domains → My Domains → Manage Domain.',
      'Open Manage DNS (or use cPanel → Zone Editor if the domain uses Truehost hosting).',
      'Add each record with its Host, Type and Value (and Priority for MX), then save.',
    ],
  },
  squarespace: {
    label: 'Google Domains / Squarespace',
    steps: [
      'Open Squarespace Domains (former Google Domains are managed here) → your domain → DNS → DNS Settings.',
      'Under Custom records click Add record, choose the type and paste Host and Data.',
      'Save. Remove the default Google Workspace MX preset first if you are moving away from it.',
    ],
  },
};
