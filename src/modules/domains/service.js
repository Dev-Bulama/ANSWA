/**
 * Domains & Hosting (D-116). The platform resells domains and Linux hosting from its ResellerClub
 * account. The flow is "money first":
 *   search → checkout (a platform invoice, kind 'domain', paid by card or bank transfer)
 *   → invoice paid → job `domains.provision` buys it with the platform's reseller balance
 *   → active (expiry from the registrar, DNS turned on, hosting details stored).
 * When the reseller balance is too low the order waits (`waiting_funds`), staff are alerted, and the
 * scheduler retries every 15 minutes until the admin tops up. Renewal invoices are raised
 * `renewDaysBefore` days ahead (saved card charged when there is one) and renewed once paid.
 */
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import { formatMoney } from '../../lib/money.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { domainDriver } from '../../adapters/domains/index.js';
import { getSecret, getSetting } from '../platform/settings.service.js';
import {
  billingCurrency,
  chargeSaved,
  createInvoice,
  defaultMethod,
  registerInvoiceEffect,
  serializeInvoice,
  startCheckout,
} from '../billing/service.js';

const DAY = 86_400_000;
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
const RETRY_MINUTES = 15;
const MAX_ATTEMPTS = 3;

// ---------------------------------------------------------------- settings and driver

export async function domainsConfig() {
  return getSetting('domains');
}

/** The registrar the platform sells with (demo in Demo Mode / until ResellerClub is set up). */
export async function registrar(cfg = null) {
  const c = cfg ?? (await domainsConfig());
  const provider = c.provider === 'resellerclub' ? 'resellerclub' : 'demo';
  return domainDriver({
    provider,
    config: c.resellerclub ?? {},
    secrets:
      provider === 'resellerclub' ? { apiKey: await getSecret('domains.resellerclub.apiKey') } : {},
  });
}

const providerName = (cfg) => (cfg.provider === 'resellerclub' ? 'resellerclub' : 'demo');

/** Nameservers new domains get: the admin's ResellerClub DNS, or demo ones. */
function nameserversFor(cfg) {
  const ns = (cfg.resellerclub?.nameservers ?? []).filter(Boolean);
  if (providerName(cfg) === 'resellerclub') return ns;
  return ns.length ? ns : ['ns1.demo-dns.test', 'ns2.demo-dns.test'];
}

/** What's missing before businesses can buy (shown on the admin page). */
export async function setupStatus() {
  const cfg = await domainsConfig();
  const rc = cfg.resellerclub ?? {};
  const live = cfg.provider === 'resellerclub';
  const hasKey = Boolean(await getSecret('domains.resellerclub.apiKey'));
  const steps = {
    account: live && Boolean(rc.resellerId) && hasKey,
    nameservers: live && (rc.nameservers ?? []).filter(Boolean).length >= 2,
    prices: (cfg.tlds ?? []).length > 0,
    hostingPlans:
      !cfg.hosting?.enabled || (cfg.hosting?.plans ?? []).every((p) => !live || p.planId),
    selling: Boolean(cfg.selling),
  };
  return { provider: providerName(cfg), sandbox: Boolean(rc.sandbox), steps };
}

// ---------------------------------------------------------------- the offer and search

const priceFor = (prices, currency) => Number(prices?.[currency] ?? 0);

export async function offer(ws) {
  const cfg = await domainsConfig();
  const currency = billingCurrency(ws);
  const settings = json(ws.settings) ?? {};
  return {
    selling: Boolean(cfg.selling),
    demo: providerName(cfg) === 'demo',
    currency,
    privacy: cfg.privacy !== false,
    tlds: (cfg.tlds ?? []).map((t) => ({
      tld: t.tld,
      register: priceFor(t.register, currency),
      renew: priceFor(t.renew, currency),
    })),
    hosting: cfg.hosting?.enabled
      ? (cfg.hosting.plans ?? []).map((p) => ({
          key: p.key,
          name: p.name,
          features: p.features,
          monthly: priceFor(p.monthly, currency),
        }))
      : [],
    contact: settings.domains?.contact ?? null,
    launchMessage: cfg.launchMessage ?? '',
    transfer: await transferOk(currency),
  };
}

/** The platform takes bank transfers in this currency (D-114). */
async function transferOk(currency) {
  const bt = (await getSetting('billing')).bankTransfer ?? {};
  return Boolean(
    bt.enabled && (bt.accounts ?? []).some((a) => !a.currency || a.currency === currency),
  );
}

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** "My Shop!" → "myshop"; "https://www.shop.com.ng/x" → { label: 'shop', tld: 'com.ng' }. */
export function parseQuery(q, tlds) {
  let s = String(q ?? '')
    .toLowerCase()
    .trim()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/^www\./, '')
    .replace(/[/?#].*$/, '');
  let tld = null;
  const known = [...tlds].sort((a, b) => b.length - a.length);
  for (const t of known) {
    if (s.endsWith(`.${t}`)) {
      tld = t;
      s = s.slice(0, -(t.length + 1));
      break;
    }
  }
  if (!tld && s.includes('.')) {
    tld = s.slice(s.indexOf('.') + 1);
    s = s.slice(0, s.indexOf('.'));
  }
  const label = s.replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '');
  return { label, tld };
}

export async function search(ws, q) {
  const o = await offer(ws);
  if (!o.tlds.length) throw new AppError('NOT_SELLING', 'Domains aren’t on sale yet.', 409);
  const { label, tld } = parseQuery(
    q,
    o.tlds.map((t) => t.tld),
  );
  if (!LABEL_RE.test(label))
    throw new AppError(
      'BAD_NAME',
      'Use letters, numbers and dashes only (for example myshop or my-shop).',
      422,
    );
  const sold = new Map(o.tlds.map((t) => [t.tld, t]));
  const order =
    tld && sold.has(tld) ? [tld, ...[...sold.keys()].filter((t) => t !== tld)] : [...sold.keys()];
  const names = order.map((t) => `${label}.${t}`);
  const driver = await registrar();
  let results;
  try {
    results = await driver.check(names);
  } catch (err) {
    logger.warn({ err: err.message }, 'domains: availability check failed');
    throw new AppError(
      'REGISTRAR_FAILED',
      'We couldn’t check that name right now. Please try again.',
      502,
    );
  }
  const taken = new Set(
    await db('domain_services')
      .whereIn('domain', names)
      .whereNotIn('status', ['failed', 'cancelled', 'expired'])
      .where({ kind: 'domain' })
      .pluck('domain'),
  );
  return {
    query: label,
    unsupported: tld && !sold.has(tld) ? tld : null,
    currency: o.currency,
    results: results.map((r) => {
      const t = sold.get(r.domain.slice(label.length + 1));
      return {
        domain: r.domain,
        tld: t.tld,
        available: r.available && !taken.has(r.domain),
        price: t.register,
        renewPrice: t.renew,
      };
    }),
  };
}

// ---------------------------------------------------------------- contact (domain owner details)

export const contactSchema = z.object({
  name: z.string().trim().min(2).max(80),
  company: z.string().trim().max(80).optional().default(''),
  email: z.email().max(120),
  phoneCc: z
    .string()
    .trim()
    .regex(/^\+?\d{1,4}$/, 'Country code like 234'),
  phone: z
    .string()
    .trim()
    .regex(/^\d{5,15}$/, 'Digits only, without the country code'),
  address: z.string().trim().min(3).max(120),
  city: z.string().trim().min(2).max(60),
  state: z.string().trim().min(2).max(60),
  country: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, 'Two letters, like NG'),
  zipcode: z.string().trim().max(12).optional().default(''),
});

async function saveDomainSettings(ws, patch) {
  const fresh = await db('workspaces').where({ id: ws.id }).first('settings');
  const all = json(fresh.settings) ?? {};
  all.domains = { ...(all.domains ?? {}), ...patch };
  await db('workspaces')
    .where({ id: ws.id })
    .update({ settings: JSON.stringify(all) });
  return all.domains;
}

export async function saveContact(ws, contact) {
  const c = contactSchema.parse(contact);
  c.phoneCc = c.phoneCc.replace('+', '');
  const prev = (json(ws.settings) ?? {}).domains?.contact;
  // A changed owner gets a new registrar contact on the next purchase.
  const changed = JSON.stringify(prev) !== JSON.stringify(c);
  await saveDomainSettings(ws, { contact: c, ...(changed ? { contactIds: {} } : {}) });
  return c;
}

// ---------------------------------------------------------------- checkout

export const checkoutSchema = z.object({
  domain: z.string().trim().toLowerCase().max(253).optional(),
  years: z.number().int().min(1).max(5).default(1),
  hosting: z
    .object({
      plan: z.string().trim().max(30),
      months: z.union([z.literal(1), z.literal(3), z.literal(6), z.literal(12), z.literal(24)]),
      domain: z.string().trim().toLowerCase().max(253).optional(),
    })
    .optional(),
  contact: contactSchema.optional(),
  payWith: z.enum(['card', 'transfer']).default('card'),
});

const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9-]+)+$/;

/** Create the services + invoice, then start the payment. Returns { invoice, url }. */
export async function checkout(ws, input) {
  const cfg = await domainsConfig();
  if (!cfg.selling)
    throw new AppError(
      'NOT_SELLING',
      'Domains & Hosting isn’t open yet. Join the waiting list.',
      409,
    );
  const o = await offer(ws);
  const currency = o.currency;
  const lines = [];
  const rows = [];
  const provider = providerName(cfg);

  if (input.contact) await saveContact(ws, input.contact);
  const contact =
    (json((await db('workspaces').where({ id: ws.id }).first('settings')).settings) ?? {}).domains
      ?.contact ?? null;

  if (input.domain) {
    if (!DOMAIN_RE.test(input.domain))
      throw new AppError('BAD_NAME', 'That isn’t a valid domain.', 422);
    if (!contact)
      throw new AppError('CONTACT_NEEDED', 'Add the domain owner’s details first.', 422);
    const { label, tld } = parseQuery(
      input.domain,
      o.tlds.map((t) => t.tld),
    );
    const t = o.tlds.find((x) => x.tld === tld);
    if (!t || !t.register)
      throw new AppError('TLD_NOT_SOLD', `We don’t sell .${tld} domains yet.`, 422);
    const name = `${label}.${tld}`;
    const [check] = await (await registrar(cfg)).check([name]).catch(() => [null]);
    if (!check?.available) throw new AppError('TAKEN', `${name} isn’t available any more.`, 409);
    const dup = await db('domain_services')
      .where({ domain: name, kind: 'domain' })
      .whereNotIn('status', ['failed', 'cancelled', 'expired'])
      .first('workspace_id', 'status');
    if (dup)
      throw new AppError(
        'TAKEN',
        dup.workspace_id === ws.id
          ? `You already have an order for ${name}. Pay or cancel it under My domains.`
          : `${name} isn’t available any more.`,
        409,
      );
    const amount = t.register * input.years;
    lines.push({
      kind: 'domain',
      description: `Domain ${name} (${input.years} year${input.years > 1 ? 's' : ''})`,
      quantity: input.years,
      unitAmount: t.register,
      amount,
    });
    rows.push({
      kind: 'domain',
      domain: name,
      tld,
      term: input.years,
      price: amount,
      renew_price: t.renew,
    });
  }

  if (input.hosting) {
    const p = o.hosting.find((x) => x.key === input.hosting.plan);
    if (!p || !p.monthly) throw new AppError('NO_PLAN', 'Pick a hosting plan.', 422);
    const site = input.hosting.domain ?? input.domain;
    if (!site || !DOMAIN_RE.test(site))
      throw new AppError('DOMAIN_NEEDED', 'Choose the domain your website will use.', 422);
    if (!contact)
      throw new AppError('CONTACT_NEEDED', 'Add the account owner’s details first.', 422);
    const amount = p.monthly * input.hosting.months;
    lines.push({
      kind: 'domain',
      description: `${p.name} hosting for ${site} (${input.hosting.months} month${input.hosting.months > 1 ? 's' : ''})`,
      quantity: input.hosting.months,
      unitAmount: p.monthly,
      amount,
    });
    rows.push({
      kind: 'hosting',
      domain: site,
      plan: p.key,
      term: input.hosting.months,
      price: amount,
      renew_price: p.monthly * input.hosting.months,
    });
  }
  if (!rows.length) throw new AppError('NOTHING', 'Choose a domain or a hosting plan.', 422);

  const ids = rows.map(() => newPublicId());
  const invoice = await createInvoice(ws, {
    kind: 'domain',
    currency,
    lines,
    meta: { action: 'domain', services: ids },
  });
  await db('domain_services').insert(
    rows.map((r, i) => ({
      ...r,
      public_id: ids[i],
      workspace_id: ws.id,
      status: 'pending_payment',
      provider,
      invoice_id: invoice.id,
      currency,
    })),
  );
  return { invoice, ...(await pay(ws, invoice, input.payWith)) };
}

/** Start paying an open domain invoice: card checkout, or the bank transfer page. */
export async function pay(ws, invoice, payWith = 'card') {
  if (payWith === 'transfer') {
    const { startInvoiceTransfer, transferUrl } = await import('../payments/transfer.js');
    const t = await startInvoiceTransfer(ws, invoice, { returnPath: 'domains' });
    return { url: transferUrl(t) };
  }
  return startCheckout(ws, invoice, { returnPath: 'domains' });
}

/** Cancel an unpaid order (voids its invoice). */
export async function cancelOrder(ws, service) {
  if (service.status !== 'pending_payment')
    throw new AppError('NOT_CANCELLABLE', 'Only unpaid orders can be cancelled.', 409);
  const siblings = await db('domain_services').where({ invoice_id: service.invoice_id });
  await db('domain_services')
    .whereIn(
      'id',
      siblings.map((s) => s.id),
    )
    .update({ status: 'cancelled' });
  if (service.invoice_id)
    await db('invoices')
      .where({ id: service.invoice_id, status: 'open' })
      .update({ status: 'void' });
}

// ---------------------------------------------------------------- after payment: buy it

registerInvoiceEffect('domain', async (ws, invoice, meta) => {
  const ids = meta.services ?? [];
  if (!ids.length) return;
  await db('domain_services')
    .whereIn('public_id', ids)
    .where({ status: 'pending_payment' })
    .update({ status: 'paid', next_attempt_at: new Date(), attempts: 0 });
  // Domains first, so hosting can point the new domain at its server.
  const rows = await db('domain_services').whereIn('public_id', ids).orderBy('kind');
  for (const r of rows) await enqueue('domains.provision', { serviceId: r.id });
});

registerInvoiceEffect('domain_renew', async (ws, invoice, meta) => {
  const s = await db('domain_services').where({ public_id: meta.service }).first();
  if (!s) return;
  const details = json(s.details) ?? {};
  details.pendingRenewal = { term: meta.term, invoiceId: invoice.id };
  await db('domain_services')
    .where({ id: s.id })
    .update({ details: JSON.stringify(details), next_attempt_at: new Date(), attempts: 0 });
  await enqueue('domains.renew', { serviceId: s.id });
});

async function staffAlert(title, body) {
  const { notify } = await import('../notifications/service.js');
  const staff = await db('users').whereNotNull('platform_role').whereNull('deleted_at').pluck('id');
  for (const userId of staff)
    await notify({
      userId,
      type: 'billing',
      title,
      body,
      link: '/app/admin/domains',
      urgent: true,
    });
}

async function ownerAlert(wsId, title, body) {
  const ws = await db('workspaces').where({ id: wsId }).first('public_id');
  const { notifyWorkspace } = await import('../notifications/service.js');
  await notifyWorkspace(wsId, ['owner', 'admin'], {
    type: 'billing',
    title,
    body,
    link: `/app/w/${ws.public_id}/domains`,
  });
}

/** Registrar customer + contact for a workspace, created once per provider and cached. */
async function registrarIds(ws, driver, cfg) {
  const settings = json(ws.settings) ?? {};
  const d = settings.domains ?? {};
  const contact = d.contact;
  if (!contact)
    throw new AppError('CONTACT_NEEDED', 'The domain owner’s details are missing.', 422);
  const key = `${providerName(cfg)}${cfg.resellerclub?.sandbox ? ':test' : ''}`;
  let customerId = d.customerIds?.[key];
  let contactId = d.contactIds?.[key];
  if (!customerId) customerId = await driver.ensureCustomer(contact);
  if (!contactId) contactId = await driver.addContact(customerId, contact);
  await saveDomainSettings(ws, {
    customerIds: { ...(d.customerIds ?? {}), [key]: customerId },
    contactIds: { ...(d.contactIds ?? {}), [key]: contactId },
  });
  return { customerId, contactId };
}

async function failed(s, err, { label }) {
  if (err.insufficientFunds) {
    // Alert once per wait, not on every 15-minute retry.
    const first = s.status === 'active' ? !s.last_error : s.status !== 'waiting_funds';
    await db('domain_services')
      .where({ id: s.id })
      .update({
        status: s.status === 'active' ? 'active' : 'waiting_funds',
        last_error: String(err.message).slice(0, 500),
        next_attempt_at: new Date(Date.now() + RETRY_MINUTES * 60_000),
      });
    if (first) {
      await staffAlert(
        `Top up your registrar balance: ${label} is waiting`,
        `${s.domain} was paid for but the ResellerClub balance is too low. It will go through automatically once you top up.`,
      );
      if (s.status !== 'active')
        await ownerAlert(
          s.workspace_id,
          `${s.domain} is being set up`,
          'Your payment went through. We’re finishing the setup and will let you know when it’s ready.',
        );
    }
    return;
  }
  const attempts = s.attempts + 1;
  const giveUp = attempts >= MAX_ATTEMPTS || err.permanent;
  await db('domain_services')
    .where({ id: s.id })
    .update({
      status: s.status === 'active' ? 'active' : giveUp ? 'failed' : 'paid',
      attempts,
      last_error: String(err.message).slice(0, 500),
      next_attempt_at: giveUp ? null : new Date(Date.now() + 10 * 60_000),
    });
  logger.warn({ err: err.message, service: s.public_id }, 'domains: registrar call failed');
  if (giveUp)
    await staffAlert(
      `${label} needs your attention`,
      `${s.domain}: ${String(err.message).slice(0, 200)}. Fix it in ResellerClub or retry from Admin → Domains.`,
    );
}

async function pointToHosting(driver, s, ip) {
  if (!ip) return;
  const mine = await db('domain_services')
    .where({ workspace_id: s.workspace_id, kind: 'domain', domain: s.domain, status: 'active' })
    .first();
  if (!mine) return;
  for (const host of ['@', 'www'])
    await driver.addDnsRecord(s.domain, { type: 'A', host, value: ip }).catch(() => null);
}

export async function provision(serviceId) {
  const s = await db('domain_services').where({ id: serviceId }).first();
  if (!s || !['paid', 'waiting_funds'].includes(s.status)) return null;
  const cfg = await domainsConfig();
  const ws = await db('workspaces').where({ id: s.workspace_id }).first();
  const driver = await registrar(cfg);
  await db('domain_services').where({ id: s.id }).update({ status: 'provisioning' });
  try {
    const { customerId, contactId } = await registrarIds(ws, driver, cfg);
    if (s.kind === 'domain') {
      const nameservers = nameserversFor(cfg);
      if (!nameservers.length)
        throw Object.assign(new Error('Add your ResellerClub nameservers in Admin → Domains'), {
          permanent: true,
        });
      const { orderId } = await driver.register({
        domain: s.domain,
        years: s.term,
        nameservers,
        customerId,
        contactId,
        privacy: cfg.privacy !== false,
      });
      await driver.activateDns(orderId).catch(() => null);
      const d = await driver.details(orderId).catch(() => ({}));
      await db('domain_services')
        .where({ id: s.id })
        .update({
          status: 'active',
          provider_order_id: orderId,
          provider_customer_id: customerId,
          nameservers: JSON.stringify(d.nameservers?.length ? d.nameservers : nameservers),
          activated_at: new Date(),
          expires_at: d.expiresAt ?? new Date(Date.now() + s.term * 365 * DAY),
          last_error: null,
          next_attempt_at: null,
        });
      await ownerAlert(
        s.workspace_id,
        `${s.domain} is yours`,
        'Your domain is registered. Connect it to your business email or website from Domains & Hosting.',
      );
    } else {
      const plan = (cfg.hosting?.plans ?? []).find((p) => p.key === s.plan);
      if (providerName(cfg) === 'resellerclub' && !plan?.planId)
        throw Object.assign(new Error(`Hosting plan “${s.plan}” has no ResellerClub plan ID`), {
          permanent: true,
        });
      const { orderId } = await driver.addHosting({
        domain: s.domain,
        customerId,
        months: s.term,
        planId: plan?.planId ?? '0',
      });
      const h = await driver.hostingDetails(orderId).catch(() => ({}));
      await db('domain_services')
        .where({ id: s.id })
        .update({
          status: 'active',
          provider_order_id: orderId,
          provider_customer_id: customerId,
          details: JSON.stringify({
            ip: h.ip ?? null,
            panelUrl: h.panelUrl ?? null,
            username: h.username ?? null,
          }),
          activated_at: new Date(),
          expires_at: h.expiresAt ?? new Date(Date.now() + s.term * 30 * DAY),
          last_error: null,
          next_attempt_at: null,
        });
      await pointToHosting(driver, s, h.ip);
      await ownerAlert(
        s.workspace_id,
        `Hosting for ${s.domain} is ready`,
        'Your hosting account is set up. The login details were emailed to you, and the control panel link is under Domains & Hosting.',
      );
    }
  } catch (err) {
    const fresh = await db('domain_services').where({ id: s.id }).first();
    await failed({ ...fresh, status: s.status }, err, {
      label: s.kind === 'domain' ? 'A domain order' : 'A hosting order',
    });
  }
  return db('domain_services').where({ id: s.id }).first();
}

export async function renew(serviceId) {
  const s = await db('domain_services').where({ id: serviceId }).first();
  const details = json(s?.details) ?? {};
  const pending = details.pendingRenewal;
  if (!s || !pending || !s.provider_order_id) return null;
  const driver = await registrar();
  try {
    if (s.kind === 'domain')
      await driver.renew({
        orderId: s.provider_order_id,
        years: pending.term,
        expiresAt: s.expires_at,
      });
    else await driver.renewHosting({ orderId: s.provider_order_id, months: pending.term });
    const fresh =
      s.kind === 'domain' ? await driver.details(s.provider_order_id).catch(() => ({})) : {};
    const base = Math.max(new Date(s.expires_at ?? Date.now()).getTime(), Date.now());
    const next =
      fresh.expiresAt ??
      new Date(base + (s.kind === 'domain' ? pending.term * 365 : pending.term * 30) * DAY);
    delete details.pendingRenewal;
    await db('domain_services')
      .where({ id: s.id })
      .update({
        status: 'active',
        expires_at: next,
        details: JSON.stringify(details),
        renewal_invoiced_at: null,
        last_error: null,
        next_attempt_at: null,
        attempts: 0,
      });
    await ownerAlert(
      s.workspace_id,
      `${s.domain} renewed`,
      `Renewed until ${next.toISOString().slice(0, 10)}.`,
    );
  } catch (err) {
    await failed(s, err, { label: 'A renewal' });
  }
  return db('domain_services').where({ id: s.id }).first();
}

registerJob('domains.provision', async ({ serviceId }) => {
  await provision(serviceId);
});
registerJob('domains.renew', async ({ serviceId }) => {
  await renew(serviceId);
});

/** Scheduler tick: retry waiting orders, raise renewal invoices, expire lapsed services. */
export async function tick(now = new Date()) {
  const due = await db('domain_services')
    .whereIn('status', ['paid', 'waiting_funds', 'active'])
    .whereNotNull('next_attempt_at')
    .where('next_attempt_at', '<=', now)
    .limit(50);
  for (const s of due) {
    if (s.status === 'active') {
      if (json(s.details)?.pendingRenewal) await renew(s.id);
    } else await provision(s.id);
  }
  await raiseRenewals(now);
  await db('domain_services')
    .where({ status: 'active' })
    .where('expires_at', '<', new Date(now.getTime() - DAY))
    .update({ status: 'expired' });
}

registerJob('domains.tick', async () => {
  await tick();
});

export async function renewalInvoiceFor(s) {
  const ws = await db('workspaces').where({ id: s.workspace_id }).first();
  const label =
    s.kind === 'domain'
      ? `Renew domain ${s.domain} (${s.term > 1 ? `${s.term} years` : '1 year'})`
      : `Renew hosting for ${s.domain} (${s.term} month${s.term > 1 ? 's' : ''})`;
  const amount = Number(s.renew_price) * (s.kind === 'domain' ? s.term : 1);
  const invoice = await createInvoice(ws, {
    kind: 'domain',
    currency: s.currency,
    lines: [{ kind: 'domain', description: label, quantity: 1, unitAmount: amount, amount }],
    meta: { action: 'domain_renew', service: s.public_id, term: s.term },
    dueAt: s.expires_at,
  });
  await db('domain_services')
    .where({ id: s.id })
    .update({ renewal_invoiced_at: new Date(), invoice_id: invoice.id });
  return { ws, invoice };
}

async function raiseRenewals(now) {
  const cfg = await domainsConfig();
  const days = cfg.renewDaysBefore ?? 30;
  const soon = await db('domain_services')
    .where({ status: 'active', auto_renew: true })
    .whereNull('renewal_invoiced_at')
    .whereNotNull('expires_at')
    .where('expires_at', '<=', new Date(now.getTime() + days * DAY))
    .limit(50);
  for (const s of soon) {
    const { ws, invoice } = await renewalInvoiceFor(s);
    const method = await defaultMethod(ws);
    if (method) {
      const r = await chargeSaved(ws, invoice, method).catch(() => ({ status: 'failed' }));
      if (r.status === 'succeeded') continue;
    }
    await ownerAlert(
      s.workspace_id,
      `${s.domain} expires on ${new Date(s.expires_at).toISOString().slice(0, 10)}`,
      `Pay the renewal (${formatMoney(invoice.total, invoice.currency)}) under Domains & Hosting to keep it.`,
    );
  }
}

// ---------------------------------------------------------------- after purchase: DNS and email

/** Domains whose DNS we run (they use the registrar's nameservers). */
export async function dnsManaged(s) {
  if (s.kind !== 'domain' || s.status !== 'active') return false;
  const cfg = await domainsConfig();
  const ours = nameserversFor(cfg).map((n) => n.toLowerCase());
  const current = (json(s.nameservers) ?? []).map((n) => String(n).toLowerCase());
  return ours.length > 0 && current.length > 0 && current.every((n) => ours.includes(n));
}

export const recordSchema = z.object({
  type: z.enum(['A', 'CNAME', 'MX', 'TXT']),
  host: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^(@|[a-z0-9_*]([a-z0-9_.-]{0,60}[a-z0-9])?)$/, 'Use @ or a name like www'),
  value: z.string().trim().min(1).max(500),
  priority: z.number().int().min(0).max(65535).optional(),
});

export async function addRecord(s, rec) {
  if (!(await dnsManaged(s)))
    throw new AppError(
      'DNS_ELSEWHERE',
      'This domain uses other nameservers, so add records where those are managed.',
      409,
    );
  const r = recordSchema.parse(rec);
  if (r.type === 'A' && !/^\d{1,3}(\.\d{1,3}){3}$/.test(r.value))
    throw new AppError('BAD_VALUE', 'An A record needs an IPv4 address like 203.0.113.10.', 422);
  try {
    await (await registrar()).addDnsRecord(s.domain, r);
  } catch (err) {
    throw new AppError('REGISTRAR_FAILED', `The registrar said: ${err.message}`, 502);
  }
  const details = json(s.details) ?? {};
  details.records = [...(details.records ?? []), { ...r, addedAt: new Date().toISOString() }].slice(
    -50,
  );
  await db('domain_services')
    .where({ id: s.id })
    .update({ details: JSON.stringify(details) });
  return details.records;
}

export async function setNameservers(s, nameservers) {
  if (s.kind !== 'domain' || s.status !== 'active' || !s.provider_order_id)
    throw new AppError('NOT_ACTIVE', 'The domain isn’t active yet.', 409);
  try {
    await (await registrar()).setNameservers(s.provider_order_id, nameservers);
  } catch (err) {
    throw new AppError('REGISTRAR_FAILED', `The registrar said: ${err.message}`, 502);
  }
  await db('domain_services')
    .where({ id: s.id })
    .update({ nameservers: JSON.stringify(nameservers) });
}

/** Add the business email DNS records for this domain automatically (D-116). */
export async function connectEmail(ws, s) {
  if (!(await dnsManaged(s)))
    throw new AppError(
      'DNS_ELSEWHERE',
      'This domain uses other nameservers. Use the Business Email setup guide instead.',
      409,
    );
  const ed = await db('email_domains').where({ workspace_id: ws.id, domain: s.domain }).first();
  if (!ed)
    throw new AppError(
      'EMAIL_SETUP_NEEDED',
      'Start the Business Email setup for this domain first, then come back to add the records in one click.',
      409,
      { cta: ['email'] },
    );
  const recs = await db('email_dns_records').where({ domain_id: ed.id }).orderBy('sort');
  const driver = await registrar();
  const added = [];
  for (const r of recs) {
    if (r.status === 'ok' || !['TXT', 'MX', 'CNAME'].includes(r.type)) continue;
    try {
      await driver.addDnsRecord(s.domain, {
        type: r.type,
        host: r.host,
        value: r.value,
        priority: r.priority ?? undefined,
      });
      await db('email_dns_records').where({ id: r.id }).update({ auto_added: true });
      added.push({ type: r.type, host: r.host });
    } catch (err) {
      logger.warn({ err: err.message, host: r.host }, 'domains: email record not added');
    }
  }
  await db('email_domains').where({ id: ed.id }).update({ next_check_at: new Date() });
  return { added, emailDomainId: ed.public_id };
}

// ---------------------------------------------------------------- views

const STATUS_LABEL = {
  pending_payment: 'Waiting for payment',
  paid: 'Setting up',
  provisioning: 'Setting up',
  waiting_funds: 'Setting up',
  active: 'Active',
  failed: 'Needs attention',
  expired: 'Expired',
  cancelled: 'Cancelled',
};

export async function serializeService(s, { admin = false } = {}) {
  const d = json(s.details) ?? {};
  const inv = s.invoice_id ? await db('invoices').where({ id: s.invoice_id }).first() : null;
  return {
    id: s.public_id,
    kind: s.kind,
    domain: s.domain,
    plan: s.plan,
    term: s.term,
    status: s.status,
    statusLabel: STATUS_LABEL[s.status] ?? s.status,
    price: Number(s.price),
    renewPrice: Number(s.renew_price),
    currency: s.currency,
    priceLabel: formatMoney(s.price, s.currency),
    autoRenew: Boolean(s.auto_renew),
    expiresAt: s.expires_at,
    activatedAt: s.activated_at,
    createdAt: s.created_at,
    nameservers: json(s.nameservers) ?? [],
    hosting:
      s.kind === 'hosting'
        ? { ip: d.ip ?? null, panelUrl: d.panelUrl ?? null, username: d.username ?? null }
        : null,
    records: d.records ?? [],
    renewalPending: Boolean(d.pendingRenewal),
    dnsManaged: await dnsManaged(s),
    invoice: inv
      ? { id: inv.public_id, number: inv.number, status: inv.status, total: Number(inv.total) }
      : null,
    ...(admin
      ? {
          provider: s.provider,
          providerOrderId: s.provider_order_id,
          lastError: s.last_error,
          attempts: s.attempts,
          nextAttemptAt: s.next_attempt_at,
        }
      : {}),
  };
}

export async function listServices(ws) {
  const rows = await db('domain_services')
    .where({ workspace_id: ws.id })
    .whereNot({ status: 'cancelled' })
    .orderBy('created_at', 'desc');
  return Promise.all(rows.map((r) => serializeService(r)));
}

export async function serviceFor(ws, publicId) {
  const s = await db('domain_services').where({ workspace_id: ws.id, public_id: publicId }).first();
  if (!s) throw notFound('Domain');
  return s;
}

export async function setAutoRenew(s, on) {
  await db('domain_services').where({ id: s.id }).update({ auto_renew: on });
}

/** "Renew now": raise (or reuse) the renewal invoice and start paying it. */
export async function renewNow(ws, s, payWith) {
  if (s.status !== 'active' && s.status !== 'expired')
    throw new AppError('NOT_ACTIVE', 'Only active services can be renewed.', 409);
  let invoice = s.invoice_id ? await db('invoices').where({ id: s.invoice_id }).first() : null;
  if (!invoice || invoice.status !== 'open' || json(invoice.meta)?.action !== 'domain_renew')
    invoice = (await renewalInvoiceFor(s)).invoice;
  return { invoice: serializeInvoice(invoice), ...(await pay(ws, invoice, payWith)) };
}

// ---------------------------------------------------------------- admin

export async function adminList({ status = null } = {}) {
  const q = db('domain_services').orderBy('created_at', 'desc').limit(200);
  if (status === 'attention') q.whereIn('status', ['waiting_funds', 'failed']);
  else if (status) q.where({ status });
  const rows = await q;
  const names = new Map(
    (
      await db('workspaces')
        .whereIn('id', [...new Set(rows.map((r) => r.workspace_id))])
        .select('id', 'name')
    ).map((w) => [w.id, w.name]),
  );
  const counts = Object.fromEntries(
    (await db('domain_services').select('status').count({ n: '*' }).groupBy('status')).map((r) => [
      r.status,
      Number(r.n),
    ]),
  );
  return {
    counts,
    services: await Promise.all(
      rows.map(async (r) => ({
        ...(await serializeService(r, { admin: true })),
        workspace: names.get(r.workspace_id),
      })),
    ),
  };
}

export async function adminRetry(publicId) {
  const s = await db('domain_services').where({ public_id: publicId }).first();
  if (!s) throw notFound('Order');
  if (s.status === 'active' && json(s.details)?.pendingRenewal) {
    await db('domain_services')
      .where({ id: s.id })
      .update({ attempts: 0, next_attempt_at: new Date() });
    return serializeService(await renew(s.id), { admin: true });
  }
  if (!['failed', 'waiting_funds', 'paid'].includes(s.status))
    throw new AppError('NOT_RETRYABLE', 'Only paid orders that didn’t finish can be retried.', 409);
  await db('domain_services').where({ id: s.id }).update({ status: 'paid', attempts: 0 });
  return serializeService(await provision(s.id), { admin: true });
}

/** Retry everything waiting for funds right away (after a top-up). */
export async function retryWaiting() {
  const rows = await db('domain_services')
    .where({ status: 'waiting_funds' })
    .orWhere((q) => q.where({ status: 'active' }).whereNotNull('next_attempt_at'));
  let done = 0;
  for (const s of rows) {
    const r = s.status === 'waiting_funds' ? await provision(s.id) : await renew(s.id);
    if (r?.status === 'active' && !json(r.details)?.pendingRenewal) done += 1;
  }
  return { tried: rows.length, done };
}
