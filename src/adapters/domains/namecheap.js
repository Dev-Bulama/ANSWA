/**
 * Namecheap API (https://www.namecheap.com/support/api/intro/): GET {base}/xml.response with global
 * parameters ApiUser, ApiKey, UserName, ClientIp and Command. Responses are XML:
 * <ApiResponse Status="OK|ERROR"><Errors><Error Number="…">text</Error></Errors><CommandResponse>…
 * Production https://api.namecheap.com, sandbox https://api.sandbox.namecheap.com. The calling server's
 * IP must be whitelisted in the Namecheap account (Profile → Tools → API Access).
 */
import { providerFetch } from '../http.js';

const attr = (tag, name) => tag.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? null;

export function namecheapDriver(config, secrets) {
  const base = config.sandbox ? 'https://api.sandbox.namecheap.com' : 'https://api.namecheap.com';
  async function call(command, params = {}) {
    const q = new URLSearchParams({
      ApiUser: config.apiUser ?? '',
      ApiKey: secrets.apiKey ?? '',
      UserName: config.apiUser ?? '',
      ClientIp: config.clientIp ?? '',
      Command: command,
      ...params,
    });
    const r = await providerFetch(`${base}/xml.response?${q}`, { method: 'GET' });
    const xml = r.text ?? '';
    if (!/Status="OK"/.test(xml)) {
      const err = xml.match(/<Error[^>]*>([^<]*)<\/Error>/)?.[1] ?? `HTTP ${r.status}`;
      throw new Error(err.trim());
    }
    return xml;
  }
  return {
    name: 'namecheap',
    async test() {
      const xml = await call('namecheap.users.getBalances');
      const tag = xml.match(/<UserGetBalancesResult[^>]*>/)?.[0] ?? '';
      return {
        ok: true,
        balance: attr(tag, 'AvailableBalance'),
        currency: attr(tag, 'Currency'),
        message: 'Connected',
      };
    },
    async check(domains) {
      const xml = await call('namecheap.domains.check', { DomainList: domains.join(',') });
      return [...xml.matchAll(/<DomainCheckResult[^>]*>/g)].map(([tag]) => ({
        domain: attr(tag, 'Domain'),
        available: attr(tag, 'Available') === 'true',
        premium: attr(tag, 'IsPremiumName') === 'true',
      }));
    },
  };
}
