import { describe, expect, it } from 'vitest';
import { dohAsk, joinTxt } from '../../src/adapters/dns/doh.js';

const reply =
  (json, status = 200) =>
  async () =>
    new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });

describe('DNS over HTTPS lookups', () => {
  it('joins quoted TXT chunks and undoes escapes', () => {
    expect(joinTxt('"v=DKIM1; k=rsa; " "p=ABC"')).toBe('v=DKIM1; k=rsa; p=ABC');
    expect(joinTxt('"site-verification=sv-1"')).toBe('site-verification=sv-1');
    expect(joinTxt('v=spf1 -all')).toBe('v=spf1 -all');
    expect(joinTxt('"a\\"b\\059c"')).toBe('a"b;c');
  });

  it('parses TXT, MX and CNAME answers, filtering other record types', async () => {
    const txt = await dohAsk('https://doh.test/q', 'TXT', 'zatai.example', {
      fetchImpl: reply({
        Status: 0,
        Answer: [
          { type: 16, data: '"v=spf1 include:_spf.mail.hostinger.com ~all"' },
          { type: 16, data: '"site-verification=sv-da25"' },
          { type: 46, data: 'RRSIG junk' },
        ],
      }),
    });
    expect(txt).toEqual([
      'v=spf1 include:_spf.mail.hostinger.com ~all',
      'site-verification=sv-da25',
    ]);
    const mx = await dohAsk('https://doh.test/q', 'MX', 'zatai.example', {
      fetchImpl: reply({ Status: 0, Answer: [{ type: 15, data: '5 MX1.Hostinger.com.' }] }),
    });
    expect(mx).toEqual(['5 mx1.hostinger.com']);
    const cname = await dohAsk('https://doh.test/q', 'CNAME', 'a._domainkey.zatai.example', {
      fetchImpl: reply({
        Status: 0,
        Answer: [{ type: 5, data: 'hostingermail-a.dkim.mail.hostinger.com.' }],
      }),
    });
    expect(cname).toEqual(['hostingermail-a.dkim.mail.hostinger.com']);
  });

  it('treats NXDOMAIN as no answers and anything else odd as an error', async () => {
    expect(
      await dohAsk('https://doh.test/q', 'TXT', 'none.example', {
        fetchImpl: reply({ Status: 3 }),
      }),
    ).toEqual([]);
    await expect(
      dohAsk('https://doh.test/q', 'TXT', 'x.example', { fetchImpl: reply({ Status: 2 }) }),
    ).rejects.toThrow();
    await expect(
      dohAsk('https://doh.test/q', 'TXT', 'x.example', { fetchImpl: reply({ hello: 1 }) }),
    ).rejects.toThrow();
    await expect(
      dohAsk('https://doh.test/q', 'TXT', 'x.example', { fetchImpl: reply({}, 403) }),
    ).rejects.toThrow();
  });
});
