/**
 * SIP telephony providers for AI phone calling (D-217). ElevenLabs talks SIP, so any provider that
 * gives a Nigerian (or other) number with SIP in and out works; the catalogue only describes what
 * each one can do. `automation` says what we verified can be done by API: none of the three can buy
 * numbers or create customer accounts by API (checked December 2026), so their numbers are bought
 * by hand and kept in the platform's number pool. Add a provider here (or as "custom" in Admin) to
 * support more; new API-capable providers get a driver with `buyNumber` and `automation: 'api'`.
 *
 *   SIP_PROVIDERS            catalogue (facts shown to admins and businesses)
 *   checkSipHost({ host, port, transport }) → { ok, detail }   (DNS + TCP reachability)
 *   setSipChecker(fn)        tests swap the network check
 */
import dns from 'node:dns/promises';
import net from 'node:net';

export const SIP_PROVIDERS = [
  {
    key: 'sixx',
    name: '6X Communications',
    website: 'https://6xcom.com',
    automation: 'manual',
    defaults: { host: '', port: 5060, transport: 'udp' },
    facts: {
      numbers: 'Not listed on their site: ask their sales team.',
      outbound:
        'Nigeria from $0.02/min on the wholesale page, $0.19/min for mobiles on the live rates page: confirm in writing.',
      inbound: 'Not listed.',
      sip: 'SIP trunk or dedicated IP.',
      prepaid: 'Yes (wholesale account).',
      reseller: 'Wholesale/partner programme.',
      api: 'Their API covers SMS, lookups and verification, not voice or numbers.',
      subaccounts: 'Not verified.',
      kyc: 'Wholesale account approval.',
      billing: 'Prepaid balance, usage in their portal.',
    },
  },
  {
    key: 'flynumber',
    name: 'FlyNumber',
    website: 'https://www.flynumber.com',
    automation: 'manual',
    defaults: { host: 'sip.flynumber.com', port: 5060, transport: 'udp' },
    facts: {
      numbers: 'Nigerian local numbers, $19.95 a month, no contract.',
      outbound: 'Per minute from a prepaid balance (rate not published).',
      inbound: 'Included in the monthly fee.',
      sip: 'Forwards a number to any SIP address (set in their panel).',
      prepaid: 'Yes.',
      reseller: 'Not found.',
      api: 'None found: numbers and forwarding are set in their web panel.',
      subaccounts: 'Not found.',
      kyc: 'Some countries need ID or proof of address.',
      billing: 'Monthly number fee plus prepaid minutes.',
    },
  },
  {
    key: 'cloudyvoice',
    name: 'CloudyVoice',
    website: 'https://cloudyvoice.com',
    automation: 'manual',
    defaults: { host: '', port: 5060, transport: 'udp' },
    facts: {
      numbers: 'Not clear: mainly outgoing calls.',
      outbound: 'Nigeria from $0.066/min (mobile), after account approval.',
      inbound: 'Not clear.',
      sip: 'SIP registration (username/password) or IP authentication.',
      prepaid: 'Yes, $10 minimum, top-ups in crypto (BTC, ETH, USDT).',
      reseller: 'Reseller programme.',
      api: 'None found.',
      subaccounts: 'Through the reseller programme (not verified).',
      kyc: 'Account approval before outbound calls.',
      billing: 'Prepaid balance.',
    },
  },
  {
    key: 'custom',
    name: 'Another SIP provider',
    website: null,
    automation: 'manual',
    defaults: { host: '', port: 5060, transport: 'udp' },
    facts: {
      numbers: 'Any provider with numbers that can be forwarded over SIP.',
      outbound: 'Their rates.',
      inbound: 'Their rates.',
      sip: 'Needs a SIP host, and usually a username and password.',
      prepaid: '—',
      reseller: '—',
      api: '—',
      subaccounts: '—',
      kyc: '—',
      billing: '—',
    },
  },
];

export const providerInfo = (key) =>
  SIP_PROVIDERS.find((p) => p.key === key) ?? SIP_PROVIDERS.find((p) => p.key === 'custom');

/** A SIP host the way ElevenLabs wants it: no "sip:" prefix, no user part, no spaces. */
export function cleanSipHost(v) {
  return String(v ?? '')
    .trim()
    .replace(/^sips?:/i, '')
    .replace(/^.*@/, '')
    .replace(/[;/].*$/, '')
    .toLowerCase();
}

export const validSipHost = (h) =>
  /^(?=.{3,190}$)([a-z0-9-]+\.)+[a-z0-9-]+(:\d{2,5})?$/.test(h) ||
  /^\d{1,3}(\.\d{1,3}){3}(:\d{2,5})?$/.test(h);

/** Private and reserved addresses are never a SIP provider (and must not be probed). */
function privateIp(ip) {
  return (
    /^(10\.|127\.|0\.|169\.254\.|192\.168\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ||
    ip === '::1' ||
    /^f[cd]/i.test(ip) ||
    /^fe80/i.test(ip)
  );
}

async function realCheck({ host, port = 5060, transport = 'udp' }) {
  const h = cleanSipHost(host).replace(/:\d+$/, '');
  let addrs;
  try {
    addrs = await dns.lookup(h, { all: true });
  } catch {
    return { ok: false, detail: `We couldn’t find ${h}. Check the SIP host.` };
  }
  if (!addrs.length || addrs.some((a) => privateIp(a.address)))
    return { ok: false, detail: `${h} isn’t a public address.` };
  // UDP can't be probed without speaking SIP: a resolving public host is as far as we can check.
  if (transport === 'udp') return { ok: true, detail: `${h} found (${addrs[0].address}).` };
  return new Promise((resolve) => {
    const s = net.connect({ host: addrs[0].address, port: Number(port) || 5060 });
    const done = (r) => {
      s.destroy();
      resolve(r);
    };
    s.setTimeout(4000, () => done({ ok: false, detail: `${h} didn’t answer on port ${port}.` }));
    s.on('connect', () => done({ ok: true, detail: `${h} answers on port ${port}.` }));
    s.on('error', (e) => done({ ok: false, detail: `${h}: ${e.code ?? e.message}` }));
  });
}

let checker = realCheck;
export function setSipChecker(fn) {
  checker = fn ?? realCheck;
}
export const checkSipHost = (o) => checker(o);
