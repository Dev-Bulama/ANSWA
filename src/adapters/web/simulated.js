/**
 * A simulated small-business website for demo data (Website Toolkit, D-091). Sites flagged
 * `simulated` in `toolkit_sites` are audited, scanned and monitored against this fixture instead
 * of the real internet, so seeded demo domains are never contacted. `withSiteDriver(site, fn)`
 * runs `fn` with the right driver; everything else keeps using `webDriver()`.
 */
const DAY = 86400_000;

export function simulatedDriver(domain) {
  const DOMAIN = domain;
  const HOME = `https://${DOMAIN}/`;
  const page = (title, body, head = '') =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>${head}</head><body>${body}</body></html>`;
  const viewport = '<meta name="viewport" content="width=device-width, initial-scale=1">';
  const words = (s, n) => `${s} `.repeat(n);

  /** A small simulated copy of the shop's website (path → response). */
  const SITE = {
    '/': {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'x-content-type-options': 'nosniff',
        'strict-transport-security': 'max-age=31536000',
        server: 'LiteSpeed',
        'set-cookie': 'woocommerce_session=abc; path=/',
      },
      body: page(
        'GreenBasket Supermarket | Fresh groceries delivered in Abuja',
        `<h1>Fresh groceries, delivered today</h1>
         <p>${words('Fruit, vegetables, rice, drinks and household essentials delivered across Abuja in under two hours.', 25)}</p>
         <img src="/img/hero-fresh-vegetables.jpg"><img src="/img/logo.png" alt="GreenBasket logo">
         <img src="/img/weekend-deals-banner.webp">
         <a href="/shop">Shop</a> <a href="/deals">Deals</a> <a href="/about-us">About us</a>
         <a href="/delivery">Delivery</a> <a href="/contact">Contact</a> <a href="/old-promo">Old promo</a>
         <a href="https://instagram.example.net/greenbasket">Instagram</a>`,
        `${viewport}<meta name="description" content="Order fresh groceries online from GreenBasket Supermarket and get them delivered across Abuja in under two hours. Pay on delivery or by card.">
         <meta property="og:title" content="GreenBasket Supermarket"><meta property="og:image" content="${HOME}img/og.jpg">
         <script type="application/ld+json">{"@context":"https://schema.org","@type":"GroceryStore","name":"GreenBasket Supermarket","telephone":"+2348035550188"}</script>
         <meta name="generator" content="WordPress 6.4.3"><link rel="stylesheet" href="/wp-content/plugins/woocommerce/style.css">`,
      ),
    },
    '/shop': {
      headers: { 'content-type': 'text/html' },
      body: page(
        'Shop all groceries | GreenBasket Supermarket',
        `<h1>Shop</h1><p>${words('Browse rice, beans, yam, fresh fruit, drinks and cleaning supplies.', 30)}</p>
         <button>Add to cart</button><img src="/img/products/basmati-rice-5kg.jpg"><img src="/img/products/ofada-rice.jpg">
         <a href="/deals">Deals</a> <a href="/delivery">Delivery</a>`,
        `${viewport}<meta name="description" content="Shop over 2,000 groceries online: fresh produce, pantry staples, drinks and household items, delivered across Abuja.">`,
      ),
    },
    '/deals': {
      headers: { 'content-type': 'text/html' },
      body: page(
        'Deals',
        `<h1>This week’s deals</h1><h1>Weekend specials</h1><p>${words('Save on tomatoes, peppers and plantain.', 12)}</p>
         <img src="/img/deals/tomatoes.jpg">`,
        viewport,
      ),
    },
    '/about-us': {
      headers: { 'content-type': 'text/html' },
      body: page(
        'About us | GreenBasket Supermarket',
        `<h1>About GreenBasket</h1><p>${words('A family-run supermarket in Wuse 2 since 2014.', 8)}</p>`,
        viewport,
      ),
    },
    '/delivery': {
      headers: { 'content-type': 'text/html' },
      body: page(
        'Delivery areas and fees | GreenBasket Supermarket',
        `<h1>Delivery</h1><p>${words('We deliver to Wuse, Maitama, Garki, Gwarinpa, Jabi and Lugbe from 8am to 8pm.', 20)}</p>`,
        `${viewport}<meta name="description" content="Same-day grocery delivery across Abuja from 8am to 8pm. See delivery areas, fees and free-delivery thresholds.">`,
      ),
    },
    '/contact': {
      headers: { 'content-type': 'text/html' },
      body: page(
        'Deals',
        `<h1>Contact us</h1><p>${words('Call or WhatsApp us, or visit the store on Aminu Kano Crescent.', 10)}</p>`,
        viewport,
      ),
    },
    '/robots.txt': {
      headers: { 'content-type': 'text/plain' },
      body: `User-agent: *\nDisallow: /wp-admin/\nSitemap: ${HOME}sitemap.xml`,
    },
    '/sitemap.xml': {
      headers: { 'content-type': 'application/xml' },
      body: `<urlset>${['', 'shop', 'deals', 'delivery', 'about-us', 'contact'].map((p) => `<url><loc>${HOME}${p}</loc></url>`).join('')}</urlset>`,
    },
    '/readme.html': {
      headers: { 'content-type': 'text/html', 'content-length': '7400' },
      body: '',
    },
  };

  function fakeFetch(url, opts = {}) {
    const u = new URL(url);
    const res = (status, headers = {}, body = '', extra = {}) => ({
      status,
      headers,
      url,
      redirects: [],
      body: Buffer.from(body),
      truncated: false,
      text: () => body,
      timingMs: Math.round(180 + Math.random() * 260),
      ...extra,
    });
    if (u.hostname === 'api.wordpress.org')
      return res(200, {}, JSON.stringify({ offers: [{ current: '6.8.1' }] }));
    if (u.hostname !== DOMAIN) return res(200, { 'content-type': 'text/html' }, '<html></html>');
    if (u.protocol === 'http:')
      return res(200, { 'content-type': 'text/html' }, '', { redirects: [HOME] });
    const hit = SITE[u.pathname];
    if (!hit) return res(404, { 'content-type': 'text/html' }, 'Not found');
    return res(hit.status ?? 200, hit.headers, opts.method === 'HEAD' ? '' : hit.body);
  }

  const TXT = {
    [DOMAIN]: ['v=spf1 include:_spf.mail.example.net ~all'],
    [`_dmarc.${DOMAIN}`]: [`v=DMARC1; p=none; rua=mailto:dmarc@${DOMAIN}`],
  };

  return {
    fetch: async (url, opts) => fakeFetch(url, opts),
    resolveTxt: async (name) => TXT[name] ?? [],
    tls: async () => ({
      authorized: true,
      protocol: 'TLSv1.3',
      issuer: "Let's Encrypt R11",
      validTo: new Date(Date.now() + 61 * DAY),
      chain: ['R11', 'ISRG Root X1'],
    }),
    rdap: async () => ({ found: true, expiresAt: new Date(Date.now() + 47 * DAY) }),
    safeBrowsing: async () => [],
  };
}
