/**
 * Ready-made utility products from the connected VTU provider (D-111).
 *
 * After the business connects VTpass (or in Demo Mode), `suggestUtilityProducts` proposes one product
 * per biller: every electricity disco, airtime and data per network, TV packages. Data bundles and TV
 * packages come with the provider's live plan list (names, prices, plan codes) as variants. The owner
 * reviews the list, edits names, charges and prices, ticks what to sell, and `importUtilityProducts`
 * creates them through the normal catalogue save. Products that already sell a service ID are marked
 * so nothing is added twice.
 */
import { AppError } from '../../lib/errors.js';
import { utilityDriver } from '../../adapters/utilities/index.js';
import { saveProduct } from './catalog.js';
import { deliveringAccountFor } from './utility-fulfil.js';
import { SERVICES } from './utility.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

/** Which billers are ticked by default (the rest are listed, unticked). */
const POPULAR = new Set([
  'ikeja-electric',
  'eko-electric',
  'abuja-electric',
  'ibadan-electric',
  'portharcourt-electric',
  'kano-electric',
  'enugu-electric',
  'mtn',
  'airtel',
  'glo',
  'etisalat',
  'mtn-data',
  'airtel-data',
  'glo-data',
  'etisalat-data',
  'dstv',
  'gotv',
  'startimes',
]);

const MAX_PLANS = 60;

/** Customer-facing copy per service. */
function draft(service, serviceId, providerName) {
  const short = providerName.replace(/\s*\(.*\)$/, '');
  switch (service) {
    case 'electricity':
      return {
        name: `${providerName} token`,
        description: `Buy ${short} electricity tokens (prepaid or postpaid) any time. Send your meter number and amount, pay online, and your token arrives in the same chat in seconds.`,
        utility: {
          service,
          serviceId,
          meterType: 'ask',
          amountMode: 'custom',
          min: 100000,
          max: 10000000,
          fee: 10000,
          delivery: 'auto',
          instructions: 'Type the 20-digit token on your meter keypad and press Enter.',
        },
      };
    case 'airtime':
      return {
        name: providerName,
        description: `Instant ${short.replace(/ airtime$/i, '')} airtime for any number, any amount. Pay online and it lands in seconds.`,
        utility: {
          service,
          serviceId,
          amountMode: 'custom',
          min: 10000,
          max: 5000000,
          fee: 0,
          delivery: 'auto',
        },
      };
    case 'data':
      return {
        name: `${providerName} bundle`,
        description: `${short} data plans delivered to any number in seconds. Pick a plan, pay online, done.`,
        utility: { service, serviceId, amountMode: 'fixed', fee: 0, delivery: 'auto' },
      };
    case 'cable':
      return {
        name: `${providerName} subscription`,
        description: `Renew ${short} without leaving the chat. Send your smartcard/IUC number, choose a package and pay; it is active in minutes.`,
        utility: {
          service,
          serviceId,
          amountMode: 'fixed',
          fee: 10000,
          delivery: 'auto',
          instructions:
            'If your screen still shows an error after 5 minutes, turn your decoder off and on.',
        },
      };
    default:
      return null;
  }
}

/** serviceId → product public id, for utility products already in the catalogue. */
async function existingByService(repo) {
  const rows = await repo
    .table('products')
    .where({ kind: 'utility' })
    .whereNot({ status: 'archived' })
    .select('public_id', 'name', 'utility');
  const map = {};
  for (const r of rows) {
    const id = json(r.utility)?.serviceId;
    if (id && !map[id]) map[id] = { id: r.public_id, name: r.name };
  }
  return map;
}

/**
 * The proposal list, grouped by service. Plans are fetched in parallel; a biller whose plans fail to
 * load is still listed (unticked) with the error, so the owner can try again or add it by hand.
 */
export async function suggestUtilityProducts(repo, ws) {
  const account = await deliveringAccountFor(ws.id);
  if (!account)
    throw new AppError(
      'NO_PROVIDER',
      'Connect your VTpass account first, then we can fill in your products.',
      409,
    );
  const driver = await utilityDriver(account);
  const existing = await existingByService(repo);
  const groups = [];
  for (const service of ['electricity', 'airtime', 'data', 'cable']) {
    const svc = SERVICES[service];
    const items = await Promise.all(
      svc.providers.map(async ([serviceId, providerName]) => {
        const d = draft(service, serviceId, providerName);
        const item = {
          key: serviceId,
          service,
          serviceId,
          providerName,
          ...d,
          variants: [],
          existing: existing[serviceId] ?? null,
          error: null,
          morePlans: 0,
        };
        if (d.utility.amountMode === 'fixed') {
          try {
            const plans = (await driver.plans(serviceId)) ?? [];
            const usable = plans.filter((p) => p?.code && p?.name && Number(p.amount) > 0);
            item.morePlans = Math.max(0, usable.length - MAX_PLANS);
            item.variants = usable.slice(0, MAX_PLANS).map((p) => ({
              name: String(p.name).slice(0, 160),
              price: Number(p.amount),
              sku: String(p.code).slice(0, 64),
            }));
            if (!item.variants.length)
              item.error = 'The provider returned no plans for this service.';
          } catch (err) {
            item.error = `Couldn’t load plans: ${err.message}`;
          }
        }
        item.selected = !item.existing && !item.error && POPULAR.has(serviceId);
        return item;
      }),
    );
    groups.push({ service, label: svc.label, items });
  }
  return {
    provider: account.provider === 'demo' ? 'demo' : 'vtpass',
    currency: ws.currency ?? 'NGN',
    groups,
  };
}

/**
 * Create the products the owner ticked (with their edits). Each is saved on its own so one bad row
 * doesn't block the rest; returns what was created and what failed.
 */
export async function importUtilityProducts(repo, ws, items) {
  const created = [];
  const failed = [];
  const existing = await existingByService(repo);
  for (const it of items) {
    if (it.utility?.serviceId && existing[it.utility.serviceId] && !it.allowDuplicate) {
      failed.push({ key: it.key, name: it.name, message: 'Already in your products' });
      continue;
    }
    const variants = (it.variants ?? []).filter((v) => v && v.name);
    const optionName = it.utility?.service === 'cable' ? 'Package' : 'Plan';
    const fixed = it.utility?.amountMode === 'fixed';
    const input = {
      name: it.name,
      description: it.description ?? null,
      kind: 'utility',
      utility: it.utility,
      price:
        fixed && variants.length
          ? Math.min(...variants.map((v) => v.price))
          : (it.utility?.min ?? 0),
      status: it.status ?? 'active',
      options:
        fixed && variants.length
          ? [{ name: optionName, values: [...new Set(variants.map((v) => v.name))] }]
          : [],
      variants: fixed
        ? variants.map((v) => ({
            name: v.name,
            values: { [optionName]: v.name },
            price: v.price,
            sku: v.sku ?? null,
          }))
        : [],
    };
    try {
      const p = await saveProduct(repo, ws, input);
      created.push({ key: it.key, id: p.id, name: p.name });
      if (it.utility?.serviceId) existing[it.utility.serviceId] = { id: p.id, name: p.name };
    } catch (err) {
      const fields = err.details?.fields;
      failed.push({
        key: it.key,
        name: it.name,
        message: fields ? Object.values(fields)[0] : err.message,
      });
    }
  }
  return { created, failed };
}
