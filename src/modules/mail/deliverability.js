/**
 * Will platform emails (confirmations, password resets) reach the inbox? Checks the DNS of the
 * domain in Admin → Settings → Email → From address: SPF, DKIM and DMARC, plus the From/provider
 * basics. Gmail, Yahoo and Outlook send mail from unauthenticated domains to spam or reject it.
 */
import { dnsLookup } from '../../adapters/dns/index.js';
import { countSpfLookups } from '../email/dns.js';
import { getSetting } from '../platform/settings.service.js';
import { resolveEmailSender } from '../../adapters/email/index.js';

/** What each provider's SPF include looks like and where its DKIM selector usually lives. */
export const PROVIDER_HINTS = {
  resend: {
    spf: ['amazonses.com'],
    selectors: ['resend'],
    where: 'Resend → Domains → your domain',
    spfOnSubdomain: 'send',
  },
  brevo: {
    spf: ['spf.brevo.com', 'spf.sendinblue.com'],
    selectors: ['brevo1', 'brevo2', 'mail'],
    where: 'Brevo → Senders, domains & IPs → Domains → Authenticate',
  },
  mailgun: {
    spf: ['mailgun.org'],
    selectors: ['smtp', 'mx', 'k1', 'krs', 'mailo', 'pic'],
    where: 'Mailgun → Sending → Domains → DNS records',
  },
  postmark: {
    spf: ['spf.mtasv.net'],
    selectors: [],
    where: 'Postmark → Sender signatures → DNS settings',
  },
  ses: {
    spf: ['amazonses.com'],
    selectors: [],
    where: 'Amazon SES → Identities → your domain → DKIM',
  },
  smtp: {
    spf: [],
    selectors: ['hostingermail-a', 'hostingermail-b', 'default', 'google', 'selector1', 'zoho'],
    where:
      'your email host’s DNS / email authentication page (Hostinger: Emails → Email authentication)',
  },
};

const COMMON_SELECTORS = [
  'default',
  'google',
  'selector1',
  'selector2',
  'k1',
  's1',
  's2',
  'mail',
  'dkim',
  'smtp',
  'mx',
  'zoho',
  'resend',
  'brevo1',
  'brevo2',
  'hostingermail-a',
  'hostingermail-b',
  'hostingermail-c',
];

const answersOf = async (type, name) => {
  const res = await dnsLookup(type, name).catch(() => []);
  return [...new Set(res.flatMap((r) => r.answers ?? []).map((a) => String(a).trim()))];
};

/** Free-mail domains can't be authenticated by anyone but their owner. */
const FREE_MAIL =
  /^(gmail|googlemail|yahoo|ymail|outlook|hotmail|live|icloud|aol|proton|protonmail)\./i;

export async function checkSenderDomain() {
  const cfg = await getSetting('email');
  const fromEmail = String(cfg.fromEmail ?? '').trim();
  const domain = fromEmail.split('@')[1]?.toLowerCase() ?? '';
  let driver = cfg.driver;
  try {
    const s = await resolveEmailSender();
    driver = s.isMock ? 'mock' : s.name || driver;
  } catch {
    driver = 'none';
  }
  const hint = PROVIDER_HINTS[driver] ?? PROVIDER_HINTS.smtp;
  const checks = [];
  const add = (key, label, status, detail, fix = null) =>
    checks.push({ key, label, status, detail, fix });

  if (driver === 'mock' || driver === 'none')
    add(
      'provider',
      'Sending provider',
      'bad',
      driver === 'mock'
        ? 'Emails are only simulated (Demo Mode or no provider keys): nobody receives them.'
        : 'No email provider is set up, so emails are not sent at all.',
      'Choose a provider above (Resend, Brevo, Mailgun, Postmark, SES or SMTP) and add its key.',
    );
  else add('provider', 'Sending provider', 'ok', `Sending through ${driver}.`);

  if (!domain || /(^|\.)example\.(com|org|net)$/.test(domain)) {
    add(
      'from',
      'From address',
      'bad',
      `“${fromEmail || 'empty'}” is a placeholder address.`,
      'Set the From address to one on your own domain, e.g. no-reply@yourdomain.com.',
    );
    return { domain, fromEmail, driver, checks, ok: false };
  }
  if (FREE_MAIL.test(domain)) {
    add(
      'from',
      'From address',
      'bad',
      `${fromEmail} is a free mailbox: Gmail/Yahoo/Outlook reject or spam mail sent “as” them by other servers.`,
      'Use an address on your own domain, e.g. no-reply@yourdomain.com.',
    );
    return { domain, fromEmail, driver, checks, ok: false };
  }
  add('from', 'From address', 'ok', `${fromEmail} is on your own domain.`);

  // SPF
  const spfHost = hint.spfOnSubdomain ? `${hint.spfOnSubdomain}.${domain}` : domain;
  const spfs = (await answersOf('TXT', domain)).filter((t) => /^"?v=spf1/i.test(t));
  const subSpfs = hint.spfOnSubdomain
    ? (await answersOf('TXT', spfHost)).filter((t) => /^"?v=spf1/i.test(t))
    : [];
  const spf = (subSpfs[0] ?? spfs[0] ?? '').replace(/^"|"$/g, '');
  if (spfs.length > 1)
    add(
      'spf',
      'SPF',
      'bad',
      `${domain} has ${spfs.length} SPF records. Only one is allowed, so all of them fail.`,
      'Merge them into one TXT record that starts with v=spf1 and lists every include.',
    );
  else if (!spf)
    add(
      'spf',
      'SPF',
      'bad',
      `No SPF record on ${spfHost}.`,
      `Add the SPF (TXT) record shown in ${hint.where}.`,
    );
  else {
    const lookups = await countSpfLookups(spf).catch(() => 0);
    const missing = hint.spf.length && !hint.spf.some((inc) => spf.includes(inc));
    if (lookups > 10)
      add(
        'spf',
        'SPF',
        'bad',
        `SPF needs ${lookups} DNS lookups (the limit is 10), so it fails.`,
        'Remove includes for services you no longer use.',
      );
    else if (missing)
      add(
        'spf',
        'SPF',
        'warn',
        `SPF exists but doesn’t mention ${driver} (${hint.spf[0]}).`,
        `Add the include from ${hint.where}.`,
      );
    else add('spf', 'SPF', 'ok', spf);
  }

  // DKIM: the strongest signal. Try the provider's selectors, then common ones.
  const selectors = [...new Set([...hint.selectors, ...COMMON_SELECTORS])];
  const hits = await Promise.all(
    selectors.map(async (sel) => {
      const name = `${sel}._domainkey.${domain}`;
      const [txt, cname] = await Promise.all([answersOf('TXT', name), answersOf('CNAME', name)]);
      return txt.some((t) => /p=/.test(t)) || cname.length ? sel : null;
    }),
  );
  const found = hits.find(Boolean) ?? null;
  if (found) add('dkim', 'DKIM', 'ok', `Signing key found (${found}._domainkey).`);
  else
    add(
      'dkim',
      'DKIM',
      hint.selectors.length ? 'bad' : 'warn',
      hint.selectors.length
        ? `No DKIM key found for ${domain}.`
        : `Couldn’t find a DKIM key under the usual names (${driver} uses a name unique to your account).`,
      `Copy the DKIM record(s) from ${hint.where} into your DNS, then click Verify there.`,
    );

  // DMARC
  const dmarc = (await answersOf('TXT', `_dmarc.${domain}`)).find((t) => /v=DMARC1/i.test(t));
  if (!dmarc)
    add(
      'dmarc',
      'DMARC',
      'bad',
      `No DMARC record. Gmail and Yahoo require one for bulk senders and trust mail less without it.`,
      `Add a TXT record: host _dmarc, value v=DMARC1; p=none; rua=mailto:dmarc@${domain}`,
    );
  else add('dmarc', 'DMARC', 'ok', dmarc.replace(/^"|"$/g, ''));

  // Reverse: does the domain receive mail? Some filters distrust senders that can't receive replies.
  const mx = await answersOf('MX', domain);
  if (!mx.length)
    add(
      'mx',
      'Can receive replies',
      'warn',
      `${domain} has no MX record, so replies bounce and some filters trust it less.`,
      'Set up a mailbox (or forwarding) for the domain.',
    );
  else add('mx', 'Can receive replies', 'ok', `${mx.length} mail server(s).`);

  return { domain, fromEmail, driver, checks, ok: checks.every((c) => c.status === 'ok') };
}
