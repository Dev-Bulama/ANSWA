/**
 * Domain registrar adapters (D-112, D-116). Providers:
 *   - resellerclub: domains + Linux hosting, sold by the platform (the one used for selling);
 *   - namecheap: connection test and availability only;
 *   - demo: everything works without money moving (Demo Mode, tests, screenshots).
 * Tests swap the whole driver with `setDomainDriverFactory`, or the network with `setProviderFetch`.
 */
import { namecheapDriver } from './namecheap.js';
import { resellerclubDriver } from './resellerclub.js';

const TAKEN = /^(google|facebook|amazon|taken|example)\./;
const state = { funds: true, seq: 1000, orders: new Map() };

/** Demo registrar: tests can simulate an empty reseller balance. */
export function setDemoRegistrarFunds(ok) {
  state.funds = ok;
}

const noFunds = () => {
  const err = new Error('Insufficient funds in your reseller account');
  err.insufficientFunds = true;
  return err;
};

const demo = {
  name: 'demo',
  async test() {
    return {
      ok: true,
      balance: state.funds ? '100.00' : '0.00',
      currency: 'USD',
      message: 'Demo registrar',
    };
  },
  async check(domains) {
    return domains.map((d) => {
      const available = !TAKEN.test(d);
      return { domain: d, available, status: available ? 'available' : 'regthroughothers' };
    });
  },
  async ensureCustomer(c) {
    return `demo-cust-${Buffer.from(c.email).toString('hex').slice(0, 12)}`;
  },
  async addContact() {
    state.seq += 1;
    return `demo-contact-${state.seq}`;
  },
  async register({ domain, years }) {
    if (!state.funds) throw noFunds();
    state.seq += 1;
    const orderId = `demo-${state.seq}`;
    const expiresAt = new Date(Date.now() + years * 365 * 86_400_000);
    state.orders.set(orderId, {
      domain,
      expiresAt,
      nameservers: ['ns1.demo-dns.test', 'ns2.demo-dns.test'],
    });
    return { orderId };
  },
  async renew({ orderId, years }) {
    if (!state.funds) throw noFunds();
    const o = state.orders.get(orderId);
    if (o) o.expiresAt = new Date(new Date(o.expiresAt).getTime() + years * 365 * 86_400_000);
    return {};
  },
  async details(orderId) {
    const o = state.orders.get(orderId);
    return { expiresAt: o?.expiresAt ?? null, nameservers: o?.nameservers ?? [] };
  },
  async setNameservers(orderId, nameservers) {
    const o = state.orders.get(orderId);
    if (o) o.nameservers = nameservers;
  },
  async activateDns() {},
  async addDnsRecord() {},
  async addHosting() {
    if (!state.funds) throw noFunds();
    state.seq += 1;
    return { orderId: `demo-host-${state.seq}` };
  },
  async hostingDetails(orderId) {
    return {
      ip: '203.0.113.10',
      panelUrl: 'https://cpanel.demo-hosting.test:2083',
      username: `site${String(orderId).replace(/\D/g, '').slice(-4)}`,
      expiresAt: null,
    };
  },
  async renewHosting() {
    if (!state.funds) throw noFunds();
    return {};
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
  if (cfg?.provider === 'resellerclub')
    return resellerclubDriver(cfg.config ?? {}, cfg.secrets ?? {});
  return demo;
}
