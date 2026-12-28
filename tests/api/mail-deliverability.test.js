/** Admin "Inbox check": SPF, DKIM and DMARC of the platform's From domain. */
import { describe, expect, it, afterAll, beforeAll } from 'vitest';
import { setDnsLookup, simulatedLookup } from '../../src/adapters/dns/index.js';
import { getSetting, setSetting } from '../../src/modules/platform/settings.service.js';
import { checkSenderDomain } from '../../src/modules/mail/deliverability.js';

let before;
beforeAll(async () => {
  before = await getSetting('email');
});
afterAll(async () => {
  setDnsLookup(null);
  await setSetting('email', { fromEmail: before.fromEmail });
});

const status = (r) => Object.fromEntries(r.checks.map((c) => [c.key, c.status]));

describe('inbox check for platform email', () => {
  it('flags a placeholder or free-mail From address', async () => {
    await setSetting('email', { fromEmail: 'no-reply@example.com' });
    expect(status(await checkSenderDomain()).from).toBe('bad');
    await setSetting('email', { fromEmail: 'someone@gmail.com' });
    expect(status(await checkSenderDomain()).from).toBe('bad');
  });

  it('reports missing SPF, DKIM and DMARC, then passes once they exist', async () => {
    await setSetting('email', { fromEmail: 'no-reply@mailtest.ng' });
    setDnsLookup(simulatedLookup({ 'MX mailtest.ng': ['10 mx.mailtest.ng'] }));
    let s = status(await checkSenderDomain());
    expect(s.spf).toBe('bad');
    expect(s.dmarc).toBe('bad');
    expect(['bad', 'warn']).toContain(s.dkim);
    setDnsLookup(
      simulatedLookup({
        'MX mailtest.ng': ['10 mx.mailtest.ng'],
        'TXT mailtest.ng': ['v=spf1 include:_spf.mail.hostinger.com ~all', 'v=spf1 -all'],
        'TXT _dmarc.mailtest.ng': ['v=DMARC1; p=none'],
        'CNAME hostingermail-a._domainkey.mailtest.ng': ['hostingermail-a.dkim.mail.hostinger.com'],
      }),
    );
    s = status(await checkSenderDomain());
    expect(s.spf).toBe('bad'); // two SPF records
    expect(s.dkim).toBe('ok');
    expect(s.dmarc).toBe('ok');
    setDnsLookup(
      simulatedLookup({
        'MX mailtest.ng': ['10 mx.mailtest.ng'],
        'TXT mailtest.ng': ['v=spf1 ip4:192.0.2.1 ~all'],
        'TXT _dmarc.mailtest.ng': ['v=DMARC1; p=none'],
        'TXT default._domainkey.mailtest.ng': ['v=DKIM1; k=rsa; p=MIIB'],
      }),
    );
    s = status(await checkSenderDomain());
    expect(s.spf).toBe('ok');
    expect(s.dkim).toBe('ok');
    expect(s.mx).toBe('ok');
  });
});
