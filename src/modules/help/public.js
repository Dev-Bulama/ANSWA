/**
 * Public help pages (Phase 11): /guide (setup guides for non-technical owners), /guide/:slug and
 * /developers (API reference rendered from the OpenAPI spec). No inline scripts or styles.
 */
import { getSetting } from '../platform/settings.service.js';
import { env } from '../../config/env.js';
import { ARTICLES, CATEGORIES, brandArticle, inlineHtml, searchArticles } from './articles.js';
import { openApiSpec } from '../developer/openapi.js';
import { SCOPES } from '../developer/keys.js';

/** YouTube/Vimeo watch links → embeddable URL; anything else (MP4) is used as is. */
export function embedUrl(url) {
  if (!url) return null;
  const yt = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([\w-]{6,})/);
  if (yt) return { kind: 'iframe', src: `https://www.youtube-nocookie.com/embed/${yt[1]}` };
  const vm = url.match(/vimeo\.com\/(?:video\/)?(\d+)/);
  if (vm) return { kind: 'iframe', src: `https://player.vimeo.com/video/${vm[1]}` };
  return { kind: 'video', src: url };
}

export function registerHelpPages(router, base) {
  router.get('/guide', async (req, res) => {
    const b = await base(req, {
      title: 'Setup guide',
      description:
        'Step-by-step guides to set up your AI front desk, written for busy business owners.',
    });
    const all = ARTICLES.map((a) => brandArticle(a, b.brand));
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : '';
    res.render('pages/guide', {
      ...b,
      q,
      categories: CATEGORIES,
      articles: q ? searchArticles(all, q) : all,
      searching: Boolean(q),
    });
  });

  router.get('/guide/:slug', async (req, res, next) => {
    const raw = ARTICLES.find((a) => a.slug === req.params.slug);
    if (!raw) return next();
    const b = await base(req, {
      title: raw.title.replaceAll('{brand}', ''),
      description: raw.summary,
    });
    const article = brandArticle(raw, b.brand);
    const help = await getSetting('help');
    const idx = ARTICLES.indexOf(raw);
    res.render('pages/guide-article', {
      ...b,
      title: `${article.title} · ${b.brand}`,
      description: article.summary,
      article,
      inlineHtml,
      category: CATEGORIES.find(([k]) => k === raw.category)?.[1],
      video: embedUrl(raw.video ? help?.videos?.[raw.video] : null),
      prev: idx > 0 ? brandArticle(ARTICLES[idx - 1], b.brand) : null,
      next: idx < ARTICLES.length - 1 ? brandArticle(ARTICLES[idx + 1], b.brand) : null,
    });
  });

  router.get('/developers', async (req, res) => {
    const b = await base(req, {
      title: 'Developer API',
      description: 'REST API and signed webhooks to connect your AI front desk to any system.',
    });
    const spec = openApiSpec({ baseUrl: env.APP_URL, brand: b.brand });
    const endpoints = [];
    for (const [path, ops] of Object.entries(spec.paths))
      for (const [method, op] of Object.entries(ops))
        endpoints.push({
          method: method.toUpperCase(),
          path,
          summary: op.summary,
          scope: op['x-scope'],
          params: op.parameters ?? [],
          body: op.requestBody?.content?.['application/json']?.schema?.properties ?? null,
        });
    res.render('pages/developers', {
      ...b,
      spec,
      endpoints,
      scopes: Object.entries(SCOPES),
      apiBase: `${env.APP_URL}/api/v1`,
    });
  });
}
