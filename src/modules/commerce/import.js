/**
 * Catalogue import: CSV (with column auto-mapping) and "import from my
 * website": schema.org Product JSON-LD on the page and linked product pages,
 * plus the public product feeds of Shopify (/products.json) and WooCommerce
 * (Store API). All fetching goes through the SSRF-safe crawler fetcher.
 */
import Papa from 'papaparse';
import { parse as parseHtml } from 'node-html-parser';
import { AppError } from '../../lib/errors.js';
import { parseMoney } from '../../lib/money.js';
import { getFetcher } from '../kb/crawler.js';
import { saveProduct } from './catalog.js';

export const MAX_IMPORT = 1000;

const HEADERS = {
  name: ['name', 'title', 'product', 'product name', 'item'],
  price: ['price', 'amount', 'cost', 'unit price', 'selling price'],
  compareAt: ['compare at', 'compare_at', 'old price', 'was', 'regular price'],
  description: ['description', 'details', 'body', 'body (html)', 'about'],
  category: ['category', 'type', 'collection', 'product type'],
  sku: ['sku', 'code', 'item code', 'variant sku'],
  stock: ['stock', 'quantity', 'qty', 'inventory', 'variant inventory qty'],
  image: ['image', 'image url', 'image src', 'photo', 'picture'],
};

export function mapColumns(headers) {
  const lower = headers.map((h) => String(h).trim().toLowerCase());
  const out = {};
  for (const [field, names] of Object.entries(HEADERS)) {
    const i = lower.findIndex((h) => names.includes(h));
    if (i >= 0) out[field] = headers[i];
  }
  return out;
}

const stripHtml = (s) =>
  String(s ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

/** Parse CSV text into product inputs (+ per-row errors). */
export function parseCatalogCsv(text) {
  const res = Papa.parse(String(text).replace(/^\uFEFF/, ''), {
    header: true,
    skipEmptyLines: 'greedy',
  });
  const cols = mapColumns(res.meta.fields ?? []);
  if (!cols.name || !cols.price)
    throw new AppError('CSV_COLUMNS', 'The CSV needs at least a Name and a Price column.', 422, {
      details: { found: res.meta.fields ?? [] },
    });
  if (res.data.length > MAX_IMPORT)
    throw new AppError('CSV_TOO_BIG', `Import up to ${MAX_IMPORT} products at a time.`, 422);
  const items = [];
  const errors = [];
  res.data.forEach((r, i) => {
    const name = String(r[cols.name] ?? '').trim();
    const price = parseMoney(r[cols.price]);
    if (!name) return errors.push({ row: i + 2, error: 'Missing name' });
    if (price == null) return errors.push({ row: i + 2, error: 'Price isn’t a number' });
    const stock = cols.stock && r[cols.stock] !== '' ? Number.parseInt(r[cols.stock], 10) : null;
    items.push({
      name: name.slice(0, 200),
      price,
      compareAt: cols.compareAt ? parseMoney(r[cols.compareAt]) : null,
      description: cols.description ? stripHtml(r[cols.description]).slice(0, 5000) || null : null,
      category: cols.category
        ? String(r[cols.category] ?? '')
            .trim()
            .slice(0, 120) || null
        : null,
      sku: cols.sku
        ? String(r[cols.sku] ?? '')
            .trim()
            .slice(0, 64) || null
        : null,
      trackStock: Number.isFinite(stock),
      stock: Number.isFinite(stock) ? Math.max(0, stock) : null,
      images:
        cols.image && /^https?:\/\//.test(r[cols.image] ?? '')
          ? [{ url: String(r[cols.image]).trim() }]
          : [],
    });
  });
  return { items, errors, columns: cols };
}

// ---------------- website ----------------

function asArray(v) {
  return v == null ? [] : Array.isArray(v) ? v : [v];
}

/** Products described with schema.org JSON-LD in an HTML page. */
export function productsFromJsonLd(html, pageUrl) {
  const root = parseHtml(html);
  const found = [];
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(visit);
    const types = asArray(node['@type']).map(String);
    if (types.includes('Product')) found.push(node);
    if (node['@graph']) visit(node['@graph']);
    if (types.includes('ItemList'))
      asArray(node.itemListElement).forEach((e) => visit(e.item ?? e));
  };
  for (const s of root.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      visit(JSON.parse(s.text));
    } catch {
      // invalid JSON-LD: skip
    }
  }
  return found
    .map((p) => {
      const offers = asArray(p.offers).flatMap((o) =>
        o['@type'] === 'AggregateOffer'
          ? [{ price: o.lowPrice, priceCurrency: o.priceCurrency, availability: o.availability }]
          : [o],
      );
      const offer = offers[0] ?? {};
      const price = parseMoney(offer.price ?? offer.priceSpecification?.price);
      const img = asArray(p.image)
        .map((i) => (typeof i === 'string' ? i : i?.url))
        .find(Boolean);
      return {
        name: String(p.name ?? '')
          .trim()
          .slice(0, 200),
        price,
        currency: offer.priceCurrency ? String(offer.priceCurrency).toUpperCase() : null,
        description: stripHtml(p.description).slice(0, 5000) || null,
        sku: p.sku ? String(p.sku).slice(0, 64) : null,
        images: img ? [{ url: new URL(img, pageUrl).toString() }] : [],
        outOfStock: /OutOfStock|SoldOut/i.test(String(offer.availability ?? '')),
        sourceUrl: p.url ? new URL(p.url, pageUrl).toString() : pageUrl,
      };
    })
    .filter((p) => p.name && p.price != null);
}

/** Same-site links that look like product pages. */
function productLinks(html, pageUrl) {
  const root = parseHtml(html);
  const base = new URL(pageUrl);
  const out = new Set();
  for (const a of root.querySelectorAll('a[href]')) {
    try {
      const u = new URL(a.getAttribute('href'), base);
      if (u.host === base.host && /\/(products?|shop|item|p)\/[^/?#]+/i.test(u.pathname)) {
        u.hash = '';
        out.add(u.toString());
      }
    } catch {
      // bad href
    }
  }
  return [...out].slice(0, 25);
}

async function getJson(url) {
  try {
    const res = await getFetcher()(url, {
      headers: { accept: 'application/json' },
      timeoutMs: 10_000,
    });
    if (res.status !== 200) return null;
    return JSON.parse(res.text());
  } catch {
    return null;
  }
}

/** Find products on a website. Returns product inputs (not saved). */
export async function discoverProducts(url) {
  const origin = new URL(url).origin;
  // Shopify stores expose a public product feed.
  const shopify = await getJson(`${origin}/products.json?limit=250`);
  if (Array.isArray(shopify?.products) && shopify.products.length)
    return {
      source: 'shopify',
      items: shopify.products.slice(0, MAX_IMPORT).map((p) => {
        const variants = (p.variants ?? []).map((v) => ({
          name: v.title,
          price: parseMoney(v.price),
          sku: v.sku || null,
        }));
        const multi = variants.length > 1 && variants.some((v) => v.name !== 'Default Title');
        return {
          name: p.title,
          price:
            Math.min(
              ...variants.map((v) => v.price ?? Infinity).filter(Number.isFinite),
              Infinity,
            ) || 0,
          description: stripHtml(p.body_html).slice(0, 5000) || null,
          category: p.product_type || null,
          images: (p.images ?? []).slice(0, 5).map((i) => ({ url: i.src })),
          variants: multi
            ? variants.map((v) => ({ ...v, name: String(v.name).slice(0, 160) }))
            : [],
          sourceUrl: `${origin}/products/${p.handle}`,
        };
      }),
    };
  // WooCommerce Store API (public, no keys).
  const woo = await getJson(`${origin}/wp-json/wc/store/v1/products?per_page=100`);
  if (Array.isArray(woo) && woo.length)
    return {
      source: 'woocommerce',
      items: woo.map((p) => ({
        name: stripHtml(p.name),
        price:
          Number(p.prices?.price ?? 0) * (100 / 10 ** Number(p.prices?.currency_minor_unit ?? 2)),
        currency: p.prices?.currency_code ?? null,
        description: stripHtml(p.short_description || p.description).slice(0, 5000) || null,
        sku: p.sku || null,
        images: (p.images ?? []).slice(0, 5).map((i) => ({ url: i.src })),
        outOfStock: p.is_in_stock === false,
        sourceUrl: p.permalink,
      })),
    };
  // Generic: JSON-LD on the page and on linked product pages.
  const res = await getFetcher()(url);
  if (res.status >= 400)
    throw new AppError('FETCH_FAILED', `The page returned ${res.status}.`, 422);
  const html = res.text();
  const items = productsFromJsonLd(html, res.url ?? url);
  const seen = new Set(items.map((i) => i.sourceUrl));
  for (const link of productLinks(html, res.url ?? url)) {
    if (seen.has(link) || items.length >= 100) continue;
    try {
      const r = await getFetcher()(link);
      if (r.status < 400)
        for (const p of productsFromJsonLd(r.text(), link))
          if (!seen.has(p.sourceUrl)) {
            seen.add(p.sourceUrl);
            items.push(p);
          }
    } catch {
      // skip unreachable product pages
    }
  }
  return { source: 'jsonld', items };
}

/** Save imported items, skipping names that already exist. */
export async function saveImported(repo, workspace, items) {
  const existing = new Set(
    (await repo.table('products').whereNull('deleted_at').pluck('name')).map((n) =>
      n.toLowerCase(),
    ),
  );
  let created = 0;
  let skipped = 0;
  const errors = [];
  for (const [i, item] of items.entries()) {
    if (existing.has(item.name.toLowerCase())) {
      skipped++;
      continue;
    }
    try {
      const { outOfStock, ...rest } = item;
      await saveProduct(repo, workspace, {
        ...rest,
        currency: rest.currency && /^[A-Z]{3}$/.test(rest.currency) ? rest.currency : undefined,
        trackStock: rest.trackStock ?? Boolean(outOfStock),
        stock: outOfStock ? 0 : rest.stock,
        price: Math.round(rest.price ?? 0),
      });
      existing.add(item.name.toLowerCase());
      created++;
    } catch (err) {
      errors.push({ row: i + 1, name: item.name, error: err.issues?.[0]?.message ?? err.message });
    }
  }
  return { created, skipped, errors };
}
