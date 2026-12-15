/**
 * Option C: full mailbox providers. Each wizard explains the provider's own sign-up, then we generate the
 * exact DNS records it needs and check them live. Values the provider generates per customer
 * (verification codes, DKIM keys, Microsoft tenant) are pasted in by the user (`fields`).
 * Host names and MX values are the providers' published defaults; the guide links to their help pages.
 *
 * Providers change their formats (Microsoft's DKIM in 2025, Hostinger's CNAME DKIM) and some depend on the
 * account's region, so the table is never the only truth:
 *   - `accept` lists answer patterns per record purpose that the checker also counts as correct (older
 *     and newer formats, other regions), so a customer who copied the provider's own records passes;
 *   - a field with `options` renders as a select; `spfInclude` may be a function of the values.
 * Sources (checked Dec 2026): zoho.com/mail/help/zoho-smtp.html (regional MX), learn.microsoft.com
 * defender-office-365/email-authentication-dkim-configure (new DKIM format, May 2025), Hostinger support.
 */

const ZOHO_REGIONS = {
  com: { label: 'zoho.com (US and most countries)', mx: 'zoho.com', spf: 'zoho.com' },
  eu: { label: 'zoho.eu (Europe)', mx: 'zoho.eu', spf: 'zoho.eu' },
  in: { label: 'zoho.in (India)', mx: 'zoho.in', spf: 'zoho.in' },
  au: { label: 'zoho.com.au (Australia)', mx: 'zoho.com.au', spf: 'zoho.com.au' },
  jp: { label: 'zoho.jp (Japan)', mx: 'zoho.jp', spf: 'zoho.jp' },
  ca: { label: 'zohocloud.ca (Canada)', mx: 'zohocloud.ca', spf: 'zohocloud.ca' },
  sa: { label: 'zoho.sa (Saudi Arabia)', mx: 'zoho.sa', spf: 'zoho.sa' },
};
const zohoRegion = (v) => ZOHO_REGIONS[v.region] ?? ZOHO_REGIONS.com;

/**
 * Keep only the provider's own fields, checking each against its pattern or options.
 * Returns { values, errors } (errors keyed by field, for the wizard's inline messages).
 */
export function cleanMailboxValues(providerKey, input = {}) {
  const values = {};
  const errors = {};
  for (const f of MAILBOX_PROVIDERS[providerKey]?.fields ?? []) {
    const v = input[f.key];
    if (v === undefined) continue;
    if (v && f.options && !f.options.some((o) => o.value === v))
      errors[f.key] = 'Choose one of the options';
    else if (v && f.pattern && !new RegExp(f.pattern, 'i').test(v))
      errors[f.key] = `Expected something like ${f.placeholder}`;
    else values[f.key] = f.pattern ? v.replace(/\.$/, '') : v;
  }
  return { values, errors };
}
export const MAILBOX_PROVIDERS = {
  zoho: {
    label: 'Zoho Mail',
    price: 'Free plan for up to 5 users; paid plans from about $1 per user a month',
    signup: 'https://www.zoho.com/mail/zohomail-pricing.html',
    webmail: 'https://mail.zoho.com/',
    help: 'https://www.zoho.com/mail/help/adminconsole/domain-verification.html',
    steps: [
      'Sign up for Zoho Mail and choose “Sign up with a domain I already own”. Note the address you sign in at (zoho.com, zoho.eu, zoho.in…): that’s your data centre.',
      'Zoho shows a TXT verification code that looks like zoho-verification=zb12345678.zmverify.zoho.com. Paste it below.',
      'In Zoho’s admin console, open Domains → Email configuration → DKIM, add a selector and copy the TXT value. Paste it below.',
      'Add the records in the table to your DNS, then come back and check.',
    ],
    fields: [
      {
        key: 'region',
        label: 'Zoho data centre',
        optional: true,
        options: Object.entries(ZOHO_REGIONS).map(([value, r]) => ({ value, label: r.label })),
      },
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
      ...['mx', 'mx2', 'mx3'].map((h, i) => ({
        purpose: 'mx',
        type: 'MX',
        host: '@',
        value: `${h}.${zohoRegion(v).mx}`,
        priority: [10, 20, 50][i],
      })),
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
    spfInclude: (v) => zohoRegion(v).spf,
    accept: { mx: /^mx[23]?\.(zoho\.(com|eu|in|com\.au|jp|sa|com\.cn)|zohocloud\.ca)$/ },
  },
  google: {
    label: 'Google Workspace',
    price: 'From about $7 per user a month (14-day trial)',
    signup: 'https://workspace.google.com/',
    webmail: 'https://mail.google.com/',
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
    // Older Workspace accounts use the five aspmx.l.google.com records: still valid.
    accept: {
      mx: /^(smtp\.google\.com|(alt\d\.)?aspmx(\d)?\.l\.google\.com|aspmx\d\.googlemail\.com)$/,
    },
  },
  microsoft: {
    label: 'Microsoft 365',
    price: 'From about $6 per user a month',
    signup: 'https://www.microsoft.com/microsoft-365/business',
    webmail: 'https://outlook.office.com/mail/',
    help: 'https://learn.microsoft.com/microsoft-365/admin/get-help-with-domains/create-dns-records-at-any-dns-hosting-provider',
    steps: [
      'Sign up for Microsoft 365 and add your domain in the admin centre (Settings → Domains).',
      'Microsoft shows a TXT record that looks like MS=ms12345678. Paste it below.',
      'Paste your tenant’s initial domain (it ends in .onmicrosoft.com) so we can build the DKIM records.',
      'Domains added since 2025 get newer MX and DKIM values that only Microsoft can show you (MX ending in mx.microsoft, DKIM ending in dkim.mail.microsoft). If the admin centre shows those, paste them below and we’ll use them instead.',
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
      {
        key: 'mx',
        label: 'MX value from Microsoft (if different)',
        placeholder: 'yourdomain-com.x-v1.mx.microsoft',
        optional: true,
        pattern: '^[a-z0-9.-]+\\.(mx\\.microsoft|mail\\.protection\\.outlook\\.com)\\.?$',
      },
      ...[1, 2].map((n) => ({
        key: `dkim${n}`,
        label: `selector${n} DKIM value from Microsoft (if different)`,
        placeholder: `selector${n}-yourdomain-com._domainkey.yourcompany.x-v1.dkim.mail.microsoft`,
        optional: true,
        pattern: `^selector${n}-[a-z0-9-]+\\._domainkey\\.[a-z0-9.-]+\\.?$`,
      })),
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
          value: v.mx || `${dashed}.mail.protection.outlook.com`,
          priority: 0,
        },
        {
          purpose: 'autodiscover',
          type: 'CNAME',
          host: 'autodiscover',
          value: 'autodiscover.outlook.com',
        },
        ...(tenant || v.dkim1
          ? [1, 2].map((n) => ({
              purpose: 'dkim',
              type: 'CNAME',
              host: `selector${n}._domainkey`,
              value: v[`dkim${n}`] || `selector${n}-${dashed}._domainkey.${tenant}.onmicrosoft.com`,
            }))
          : []),
      ];
    },
    spfInclude: 'spf.protection.outlook.com',
    accept: {
      mx: /\.(mail\.protection\.outlook\.com|mx\.microsoft)$/,
      dkim: /^selector[12]-[a-z0-9-]+\._domainkey\.[a-z0-9-]+\.((onmicrosoft\.com)|([a-z0-9]-v1\.)?dkim\.mail\.microsoft)$/,
    },
  },
  titan: {
    label: 'Titan Email',
    price: 'Often included with hosting; standalone plans from about $1 per mailbox a month',
    signup: 'https://titan.email/',
    webmail: 'https://app.titan.email/',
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
    accept: { mx: /^mx\d\.titan\.email$/ },
  },
  hostinger: {
    label: 'Hostinger Email',
    price: 'Included with many Hostinger plans',
    signup: 'https://www.hostinger.com/business-email',
    webmail: 'https://mail.hostinger.com/',
    help: 'https://support.hostinger.com/en/articles/4456413',
    steps: [
      'In hPanel open Emails, choose your domain and create the mailboxes you need.',
      'Hostinger signs mail with three fixed DKIM CNAME records (hostingermail-a, -b and -c), so there is nothing to copy: they’re already in the table below.',
      'Add the records in the table to your DNS (hPanel can do it for you if your domain uses Hostinger’s nameservers), then check.',
    ],
    fields: [],
    records: () => [
      { purpose: 'mx', type: 'MX', host: '@', value: 'mx1.hostinger.com', priority: 5 },
      { purpose: 'mx', type: 'MX', host: '@', value: 'mx2.hostinger.com', priority: 10 },
      ...['a', 'b', 'c'].map((s) => ({
        purpose: 'dkim',
        type: 'CNAME',
        host: `hostingermail-${s}._domainkey`,
        value: `hostingermail-${s}.dkim.mail.hostinger.com`,
      })),
    ],
    spfInclude: '_spf.mail.hostinger.com',
    accept: { mx: /^mx\d\.hostinger\.com$/ },
  },
  // Mail that already works at the business's own host (D-149): nothing changes in DNS. They sign in
  // to the mailbox, and that successful login is what proves the domain is theirs (`keepDns`).
  namecheap: {
    label: 'Namecheap Private Email',
    keepDns: true,
    price: 'From about $1 per mailbox a month at Namecheap',
    signup: 'https://www.namecheap.com/hosting/email/',
    webmail: 'https://privateemail.com/',
    help: 'https://www.namecheap.com/support/knowledgebase/article.aspx/1179/2175/',
    steps: [
      'Keep your mailboxes at Namecheap: nothing changes in your DNS.',
      'Next, connect each mailbox with its address and password (the one you use at privateemail.com). We fill in Namecheap’s mail servers for you.',
    ],
    fields: [],
    records: () => [],
    spfInclude: null,
  },
  cpanel: {
    label: 'My web host’s email (cPanel)',
    keepDns: true,
    price:
      'Included with most hosting plans: WhoGoHost, Truehost, Qservers, Web4Africa, Namecheap or Bluehost hosting and others',
    signup: '',
    webmail: '',
    help: 'https://docs.cpanel.net/cpanel/email/email-accounts/',
    steps: [
      'Keep your mailboxes at your web host: nothing changes in your DNS.',
      'Next, connect each mailbox with its address and password (the one you use for webmail). We try mail.yourdomain first.',
      'If that doesn’t connect, open cPanel → Email Accounts → Connect Devices next to the mailbox. It shows the exact “Incoming server” and “Outgoing server” to use (sometimes a name like server123.yourhost.com).',
    ],
    fields: [],
    records: () => [],
    spfInclude: null,
  },
  other: {
    label: 'Another email provider',
    keepDns: true,
    price: 'Any provider that lets you read mail with IMAP and send with SMTP',
    signup: '',
    webmail: '',
    help: '',
    steps: [
      'Keep your mailboxes where they are: nothing changes in your DNS.',
      'Find your provider’s “IMAP and SMTP settings” (in its help pages or in the mailbox’s settings): the receiving (IMAP) server, the sending (SMTP) server and their ports.',
      'Next, connect each mailbox with its address, password and those servers.',
    ],
    fields: [],
    records: () => [],
    spfInclude: null,
  },
};

/** Providers whose DNS stays as it is (the mailbox login proves the domain, D-149). */
export const keepsDns = (d) =>
  d?.option === 'mailbox' && Boolean(MAILBOX_PROVIDERS[d.mailbox_provider]?.keepDns);

/** Tips that apply at every DNS provider (shown under the provider's steps). */
export const DNS_TIPS = [
  'Our “Host” is called Name, Host name or Record name at most providers. If they show your domain after the box, type only our host.',
  '“@” means the domain itself. If your provider doesn’t accept @, leave the name empty.',
  'Use the copy buttons so no character is lost, and don’t add quotes or spaces.',
  'Keep only one SPF record (a TXT that starts with v=spf1): edit the one you have instead of adding another.',
  'Changes usually show within an hour, sometimes up to 48 hours. Nothing breaks while you wait.',
];

/** Registrar-specific "add a DNS record" guides (steps; the dashboard shows them next to the table). */
export const REGISTRAR_GUIDES = {
  namecheap: {
    label: 'Namecheap',
    url: 'https://ap.www.namecheap.com/domains/list/',
    steps: [
      'Sign in and open Domain List → Manage next to your domain.',
      'Open the Advanced DNS tab.',
      'Under Host Records click Add New Record, choose the type, and paste Host and Value. For MX records use the Mail Settings section and choose Custom MX.',
      'Click the green tick to save each record.',
    ],
  },
  godaddy: {
    label: 'GoDaddy',
    url: 'https://dcc.godaddy.com/control/portfolio',
    steps: [
      'Sign in and open My Products → DNS next to your domain.',
      'Click Add New Record and choose the type.',
      'Paste the Name (use @ for the root) and Value, set Priority for MX records, and Save.',
    ],
  },
  hostinger: {
    label: 'Hostinger hPanel',
    url: 'https://hpanel.hostinger.com/domains',
    steps: [
      'Sign in at hpanel.hostinger.com. In the left menu click the globe icon (Domains), choose your domain, then open DNS / Nameservers.',
      'Scroll to Manage DNS records. You’ll see a row with Type, Name, Value (also called “Points to” or “Content”) and TTL. Click “+ Add more records” if you want several empty rows at once.',
      'Type: choose the type from our table (TXT, MX or CNAME).',
      'Name: type only the Host from our table. Hostinger already shows “.yourdomain” after the box, so for hostingermail-a._domainkey type exactly that, never the full domain. Where our Host is @, type @.',
      'Value: tap the copy button next to our Value and paste it. For MX records also fill Priority with the number we show. Leave TTL as it is (14400).',
      'Click Add Record (or Save when you filled several rows). Repeat until every record in our table is added.',
      'If Hostinger says the record already exists, find it in the list under the form: edit or delete it, then add ours. Keep only one TXT record that starts with v=spf1: edit it to our SPF value instead of adding a second one. The ownership record (site-verification=…) is a separate, new TXT record at @.',
      'Using Hostinger Email? hPanel → Emails → your domain can also add Hostinger’s own records (MX, SPF and the three DKIM records) for you.',
      'Come back here. Hostinger records usually turn green within 5–30 minutes; this page checks every 20 seconds.',
    ],
  },
  cloudflare: {
    label: 'Cloudflare',
    url: 'https://dash.cloudflare.com/',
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
    url: 'https://account.squarespace.com/domains',
    steps: [
      'Open Squarespace Domains (former Google Domains are managed here) → your domain → DNS → DNS Settings.',
      'Under Custom records click Add record, choose the type and paste Host and Data.',
      'Save. Remove the default Google Workspace MX preset first if you are moving away from it.',
    ],
  },
  aws: {
    label: 'Amazon Route 53',
    url: 'https://console.aws.amazon.com/route53/v2/hostedzones',
    steps: [
      'Open Route 53 → Hosted zones → your domain.',
      'Click Create record, leave the name empty for “@” (or type the host), choose the type and paste the value. For MX enter “priority host”, e.g. “10 mx1.example.com”.',
      'Click Create records. Put several values of the same type and host in one record, one per line.',
    ],
  },
  digitalocean: {
    label: 'DigitalOcean',
    url: 'https://cloud.digitalocean.com/networking/domains',
    steps: [
      'Open Networking → Domains → your domain.',
      'Choose the record type tab, paste the hostname (@ for the root) and value, set priority for MX.',
      'Click Create Record for each one.',
    ],
  },
};
