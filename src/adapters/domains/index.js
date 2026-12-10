/**
 * Domain registrar adapters (Phase 11, Domains & Hosting is "coming soon"): only what the admin needs
 * now: test the connection and check if a name is free. Providers: Namecheap (XML API) and a mock.
 * Tests swap the whole driver with `setDomainDriverFactory`, or the network with `setProviderFetch`.
 */
import { namecheapDriver } from './namecheap.js';

const mock = {
  name: 'demo',
  async test() {
    return { ok: true, balance: '100.00', currency: 'USD', message: 'Demo registrar' };
  },
  async check(domains) {
    return domains.map((d) => ({ domain: d, available: !/^(google|facebook|amazon)\./.test(d) }));
  },
};

let factory = null;
export function setDomainDriverFactory(fn) {
  factory = fn;
}

/** @param {{provider:string, config:object, secrets:object}} cfg */
export function domainDriver(cfg) {
  if (factory) return factory(cfg);
  if (cfg?.provider === 'namecheap') return namecheapDriver(cfg.config ?? {}, cfg.secrets ?? {});
  return mock;
}
