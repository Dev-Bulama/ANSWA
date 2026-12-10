/**
 * ResellerClub (LogicBoxes) HTTP API, used to resell domains and Linux hosting (D-116).
 *
 * Every call carries `auth-userid` (reseller ID) and `api-key`; responses are JSON, errors come back as
 * `{ status: 'ERROR', message }` (sometimes with an HTTP error status). Base URLs live in platform
 * settings (`domains.resellerclub`): live `https://httpapi.com/api`, test `https://test.httpapi.com/api`,
 * and availability checks on `https://domaincheck.httpapi.com/api` (live only). The calling server's
 * IP must be allowed in the reseller panel (Settings → API).
 *
 * Endpoints (ResellerClub knowledge base): domains/available, domains/register (invoice-option
 * NoInvoice: the order runs and the cost comes off the reseller balance), domains/renew,
 * domains/details, domains/modify-ns, customers/details + customers/signup, contacts/add,
 * dns/activate + dns/manage/add-*-record, singledomainhosting/linux/<region>/add|details|renew,
 * billing/reseller-balance. Response field names for the balance and hosting details are read
 * defensively because the docs couldn't be fetched from the build environment: confirm them with the
 * sandbox (Admin → Domains → Test connection shows the raw balance answer).
 */
import crypto from 'node:crypto';
import { providerFetch } from '../http.js';

const DEFAULTS = {
  liveUrl: 'https://httpapi.com/api',
  testUrl: 'https://test.httpapi.com/api',
  checkUrl: 'https://domaincheck.httpapi.com/api',
};

/** Domain → { label, tld }: "shop.com.ng" → { label: 'shop', tld: 'com.ng' }. */
export function splitDomain(domain) {
  const d = String(domain).toLowerCase().trim();
  const i = d.indexOf('.');
  return i < 0 ? { label: d, tld: '' } : { label: d.slice(0, i), tld: d.slice(i + 1) };
}

function encode(params) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    for (const one of Array.isArray(v) ? v : [v]) q.append(k, String(one));
  }
  return q;
}

/** A registrar error the admin can act on: low balance is retried after a top-up. */
function registrarError(message, extra = {}) {
  const err = new Error(message || 'The registrar returned an error');
  err.insufficientFunds = /insufficient|not enough|low balance|funds|balance/i.test(message ?? '');
  Object.assign(err, extra);
  return err;
}

const failed = (j) =>
  j &&
  typeof j === 'object' &&
  (String(j.status ?? '').toLowerCase() === 'error' ||
    String(j.actionstatus ?? '').toLowerCase() === 'failed');

export function resellerclubDriver(config, secrets) {
  const cfg = { ...DEFAULTS, ...config };
  const base = cfg.sandbox ? cfg.testUrl : cfg.liveUrl;
  const auth = { 'auth-userid': cfg.resellerId ?? '', 'api-key': secrets.apiKey ?? '' };
  const region = /^[a-z]{2}$/.test(cfg.hostingRegion ?? '') ? cfg.hostingRegion : 'us';

  async function call(method, path, params = {}, { host = base } = {}) {
    const q = encode({ ...auth, ...params });
    let r;
    try {
      r =
        method === 'GET'
          ? await providerFetch(`${host}/${path}?${q}`, { method: 'GET' })
          : await providerFetch(`${host}/${path}`, {
              method: 'POST',
              headers: { 'content-type': 'application/x-www-form-urlencoded' },
              body: q.toString(),
            });
    } catch (err) {
      throw registrarError(err.body?.message ?? err.message, { status: err.status });
    }
    if (failed(r.json)) throw registrarError(r.json.message ?? r.json.actionstatusdesc);
    return r.json ?? r.text;
  }

  return {
    name: 'resellerclub',

    async test() {
      const j = await call('GET', 'billing/reseller-balance.json', {
        'reseller-id': cfg.resellerId,
      });
      const balance =
        j?.availablebalance ??
        j?.sellingcurrencybalance ??
        j?.accountingcurrencybalance ??
        j?.balance ??
        null;
      return {
        ok: true,
        balance: balance == null ? null : String(balance),
        currency: j?.sellingcurrencysymbol ?? j?.accountingcurrencysymbol ?? null,
        message: cfg.sandbox ? 'Connected to the ResellerClub test server' : 'Connected',
        raw: j,
      };
    },

    /** [{ domain, available, status }] */
    async check(domains) {
      const parts = domains.map(splitDomain);
      const j = await call(
        'GET',
        'domains/available.json',
        {
          'domain-name': [...new Set(parts.map((p) => p.label))],
          tlds: [...new Set(parts.map((p) => p.tld))],
        },
        { host: cfg.sandbox ? base : cfg.checkUrl },
      );
      return domains.map((d) => {
        const hit = j?.[d] ?? j?.[d.toLowerCase()] ?? {};
        const status = String(hit.status ?? 'unknown').toLowerCase();
        return { domain: d, available: status === 'available', status };
      });
    },

    /** The registrar customer for a business (looked up by email, created when missing). */
    async ensureCustomer(c) {
      try {
        const j = await call('GET', 'customers/details.json', { username: c.email });
        if (j?.customerid) return String(j.customerid);
      } catch (err) {
        if (err.insufficientFunds) throw err;
      }
      const j = await call('POST', 'customers/signup.json', {
        username: c.email,
        passwd: `${crypto.randomBytes(9).toString('base64url')}A1!`,
        name: c.name,
        company: c.company || c.name,
        'address-line-1': c.address,
        city: c.city,
        state: c.state,
        country: c.country,
        zipcode: c.zipcode || '000000',
        'phone-cc': c.phoneCc,
        phone: c.phone,
        'lang-pref': 'en',
      });
      return String(typeof j === 'object' ? (j.customerid ?? j.entityid ?? j) : j).trim();
    },

    async addContact(customerId, c) {
      const j = await call('POST', 'contacts/add.json', {
        name: c.name,
        company: c.company || c.name,
        email: c.email,
        'address-line-1': c.address,
        city: c.city,
        state: c.state,
        country: c.country,
        zipcode: c.zipcode || '000000',
        'phone-cc': c.phoneCc,
        phone: c.phone,
        'customer-id': customerId,
        type: 'Contact',
      });
      return String(typeof j === 'object' ? (j.entityid ?? j.contactid ?? j) : j).trim();
    },

    /** Register a domain; the cost comes off the reseller balance. Returns { orderId }. */
    async register({ domain, years, nameservers, customerId, contactId, privacy = true }) {
      const j = await call('POST', 'domains/register.json', {
        'domain-name': domain,
        years,
        ns: nameservers,
        'customer-id': customerId,
        'reg-contact-id': contactId,
        'admin-contact-id': contactId,
        'tech-contact-id': contactId,
        'billing-contact-id': contactId,
        'invoice-option': 'NoInvoice',
        'purchase-privacy': privacy,
        'protect-privacy': privacy,
      });
      return { orderId: String(j?.entityid ?? j?.orderid ?? ''), raw: j };
    },

    async renew({ orderId, years, expiresAt }) {
      const j = await call('POST', 'domains/renew.json', {
        'order-id': orderId,
        years,
        'exp-date': Math.floor(new Date(expiresAt).getTime() / 1000),
        'invoice-option': 'NoInvoice',
      });
      return { raw: j };
    },

    /** { expiresAt, nameservers } */
    async details(orderId) {
      const j = await call('GET', 'domains/details.json', {
        'order-id': orderId,
        options: 'All',
      });
      const ns = Object.keys(j ?? {})
        .filter((k) => /^ns\d+$/.test(k))
        .sort()
        .map((k) => j[k]);
      return {
        expiresAt: j?.endtime ? new Date(Number(j.endtime) * 1000) : null,
        nameservers: ns,
        raw: j,
      };
    },

    async setNameservers(orderId, nameservers) {
      await call('POST', 'domains/modify-ns.json', { 'order-id': orderId, ns: nameservers });
    },

    async activateDns(orderId) {
      await call('POST', 'dns/activate.json', { 'order-id': orderId });
    },

    /** type A | CNAME | MX | TXT; host is relative ('@' or '' for the domain itself). */
    async addDnsRecord(domain, { type, host, value, priority, ttl = 14400 }) {
      const path = {
        A: 'add-ipv4-record',
        CNAME: 'add-cname-record',
        MX: 'add-mx-record',
        TXT: 'add-txt-record',
      }[type];
      if (!path) throw registrarError(`Record type ${type} isn’t supported`);
      await call('POST', `dns/manage/${path}.json`, {
        'domain-name': domain,
        host: host === '@' ? '' : host,
        value,
        ttl,
        priority: type === 'MX' ? (priority ?? 10) : undefined,
      });
    },

    async addHosting({ domain, customerId, months, planId }) {
      const j = await call('POST', `singledomainhosting/linux/${region}/add.json`, {
        'domain-name': domain,
        'customer-id': customerId,
        months,
        'plan-id': planId,
        'invoice-option': 'NoInvoice',
      });
      return { orderId: String(j?.entityid ?? j?.orderid ?? ''), raw: j };
    },

    /** { ip, panelUrl, username, expiresAt } (best effort; see the header). */
    async hostingDetails(orderId) {
      const j = await call('GET', `singledomainhosting/linux/${region}/details.json`, {
        'order-id': orderId,
      });
      return {
        ip: j?.ipaddress ?? j?.ip ?? null,
        panelUrl: j?.cpanelurl ?? j?.controlpanelurl ?? j?.panelurl ?? null,
        username: j?.siteadminusername ?? j?.username ?? null,
        expiresAt: j?.endtime ? new Date(Number(j.endtime) * 1000) : null,
        raw: j,
      };
    },

    async renewHosting({ orderId, months }) {
      const j = await call('POST', `singledomainhosting/linux/${region}/renew.json`, {
        'order-id': orderId,
        months,
        'invoice-option': 'NoInvoice',
      });
      return { raw: j };
    },
  };
}
