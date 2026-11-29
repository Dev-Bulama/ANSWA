import { describe, expect, it } from 'vitest';
import { isBlockedIp, assertSafeUrl, resolvePublic, safeFetch } from '../../src/lib/ssrf.js';

describe('SSRF protection', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fe80::1',
    'fc00::1',
    'fd12:3456::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '64:ff9b::a9fe:a9fe',
    '2002:c0a8:0101::1',
  ])('blocks %s', (ip) => expect(isBlockedIp(ip)).toBe(true));

  it.each(['8.8.8.8', '1.1.1.1', '102.89.34.11', '2606:4700:4700::1111'])(
    'allows public %s',
    (ip) => expect(isBlockedIp(ip)).toBe(false),
  );

  it('rejects bad schemes, credentials, odd ports and local names', () => {
    for (const u of [
      'file:///etc/passwd',
      'gopher://x',
      'ftp://example.com',
      'http://user:pw@example.com',
      'http://example.com:22',
      'http://localhost/',
      'http://foo.internal/',
      'http://[::1]/',
      'http://169.254.169.254/latest/meta-data',
    ]) {
      expect(() => assertSafeUrl(u), u).toThrow();
    }
    expect(assertSafeUrl('https://example.com/a?b=1').hostname).toBe('example.com');
  });

  it('rejects hostnames that resolve to private addresses (even one of many)', async () => {
    const privateOnly = async () => [{ address: '10.0.0.5', family: 4 }];
    const mixed = async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ];
    await expect(resolvePublic('evil.example', privateOnly)).rejects.toMatchObject({
      code: 'SSRF_BLOCKED',
    });
    await expect(resolvePublic('evil.example', mixed)).rejects.toMatchObject({
      code: 'SSRF_BLOCKED',
    });
    await expect(
      resolvePublic('ok.example', async () => [{ address: '93.184.216.34', family: 4 }]),
    ).resolves.toMatchObject({ address: '93.184.216.34' });
  });

  it('safeFetch never connects to a private address', async () => {
    await expect(
      safeFetch('http://rebind.example/', {
        resolver: async () => [{ address: '127.0.0.1', family: 4 }],
      }),
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
  });
});
