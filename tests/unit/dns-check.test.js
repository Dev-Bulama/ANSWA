/** Email DNS checker: provider codes not pasted, and records the domain's own nameserver already serves. */
import { describe, expect, it, afterAll } from 'vitest';
import { setDnsLookup } from '../../src/adapters/dns/index.js';
import { checkRecord, matches } from '../../src/modules/email/dns.js';

afterAll(() => setDnsLookup(null));

const google = {
  purpose: 'provider',
  type: 'TXT',
  host: '@',
  value: 'google-site-verification=(paste your code)',
};

describe('email DNS checker', () => {
  it('accepts an existing Google verification when no code was pasted', () => {
    expect(matches(google, 'google-site-verification=uKwzHmglk6Sh7')).toBe(true);
    expect(matches(google, 'google-site-verification=')).toBe(false);
    expect(matches(google, 'v=spf1 include:_spf.google.com -all')).toBe(false);
    const pasted = { ...google, value: 'google-site-verification=abc' };
    expect(matches(pasted, 'google-site-verification=abc')).toBe(true);
    expect(matches(pasted, 'google-site-verification=xyz')).toBe(false);
  });

  it('finds the Google row instead of "wrong value"', async () => {
    setDnsLookup(async () => [
      {
        server: '1.1.1.1',
        answers: ['google-site-verification=one', 'google-site-verification=two'],
      },
      { server: '8.8.8.8', answers: ['google-site-verification=one'] },
    ]);
    expect((await checkRecord(google, 'divine.example')).status).toBe('ok');
  });

  it('says when the domain’s own nameserver already has the record', async () => {
    const own = { purpose: 'ownership', type: 'TXT', host: '@', value: 'site-verification=sv-1' };
    setDnsLookup(async () => [
      { server: '1.1.1.1', answers: ['v=spf1 -all'] },
      { server: '8.8.8.8', answers: ['v=spf1 -all'] },
      { server: 'authoritative 1.2.3.4', answers: ['v=spf1 -all', 'site-verification=sv-1'] },
    ]);
    const r = await checkRecord(own, 'divine.example');
    expect(r).toMatchObject({ status: 'propagating', authoritative: true });
    setDnsLookup(async () => [
      { server: '1.1.1.1', answers: ['site-verification=sv-1'] },
      { server: '8.8.8.8', answers: [] },
    ]);
    expect((await checkRecord(own, 'divine.example')).authoritative).toBe(false);
  });
});
