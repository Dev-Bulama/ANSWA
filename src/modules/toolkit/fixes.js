/**
 * Ready-to-paste SEO fixes (Phase 9): meta descriptions, image alt text, FAQ schema and LocalBusiness
 * schema. The schemas are built from the business's own data (profile, opening hours, trained Q&A),
 * so they never invent facts; the AI only writes prose (descriptions, alt text) and falls back to
 * simple templates in Demo Mode.
 */
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { aiText } from './ai.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));
const clip = (s, n) => {
  const t = String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length <= n) return t;
  const cut = t.slice(0, n - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), n - 20))}…`;
};

const DAY = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};

export function localBusinessSchema(ws, site) {
  const s = json(ws.settings);
  const p = s.profile ?? {};
  const hours = s.bookings?.hours ?? null;
  const out = {
    '@context': 'https://schema.org',
    '@type': 'LocalBusiness',
    name: ws.name,
    url: site.home_url,
  };
  if (p.description) out.description = clip(p.description, 300);
  if (p.phone) out.telephone = p.phone;
  if (p.email) out.email = p.email;
  const street = p.address ?? s.commerce?.pickup?.address ?? null;
  if (street || s.city || ws.country)
    out.address = {
      '@type': 'PostalAddress',
      ...(street ? { streetAddress: street } : {}),
      ...(s.city ? { addressLocality: s.city } : {}),
      ...(ws.country ? { addressCountry: ws.country } : {}),
    };
  if (hours && Object.keys(hours).length)
    out.openingHoursSpecification = Object.entries(hours).flatMap(([d, spans]) =>
      (spans ?? []).map(([opens, closes]) => ({
        '@type': 'OpeningHoursSpecification',
        dayOfWeek: DAY[d],
        opens,
        closes,
      })),
    );
  if (p.logoUrl) out.logo = p.logoUrl;
  return out;
}

export async function faqSchema(ws, page) {
  const qa = await db('kb_qa_pairs')
    .where({ workspace_id: ws.id, status: 'active' })
    .orderBy('priority', 'desc')
    .orderBy('id')
    .limit(8)
    .select('question', 'answer');
  let pairs = qa.map((q) => ({ q: q.question, a: q.answer }));
  let source = 'qa';
  if (!pairs.length) {
    source = 'ai';
    const text = await aiText(ws, {
      system:
        'Write 4 short FAQs a customer might ask about this business, answered ONLY from the page text. If the text does not answer something, skip it. Output JSON: [{"q":"…","a":"…"}].',
      prompt: page?.snippet ?? ws.name,
      maxTokens: 600,
    });
    try {
      pairs = JSON.parse(text?.replace(/^```(json)?|```$/g, '') ?? '[]');
    } catch {
      pairs = [];
    }
    if (!pairs.length)
      throw new AppError(
        'NO_FAQS',
        'Add a few questions and answers to your assistant (Bots & Training → Q&A) and we’ll turn them into FAQ schema.',
        400,
      );
  }
  return {
    source,
    schema: {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: pairs.slice(0, 8).map(({ q, a }) => ({
        '@type': 'Question',
        name: clip(q, 200),
        acceptedAnswer: { '@type': 'Answer', text: clip(a, 600) },
      })),
    },
  };
}

export async function metaDescription(ws, page) {
  const ai = await aiText(ws, {
    system: `Write one meta description (130–155 characters) for a page of ${ws.name}'s website. Use only facts from the page. Plain text, no quotes, include a gentle call to action.`,
    prompt: `Title: ${page.title ?? ''}\n\n${page.snippet ?? ''}`,
    maxTokens: 120,
  });
  if (ai) return clip(ai.replace(/^["']|["']$/g, ''), 158);
  const base = page.snippet || page.title || ws.name;
  return clip(`${page.title ? `${page.title}. ` : ''}${base}`, 155);
}

const humanize = (src) =>
  decodeURIComponent(String(src).split('/').pop()?.split('?')[0] ?? '')
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\b(img|image|dsc|photo|copy|final|scaled|\d+x\d+|\d{3,})\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

export async function altTexts(ws, page) {
  const srcs = (page.imgsMissingAlt ?? []).slice(0, 12);
  if (!srcs.length) return [];
  const ai = await aiText(ws, {
    system: `Suggest short alt text (max 12 words) for images on ${ws.name}'s website, using the file name and the page text. Don't start with "Image of". Output JSON: [{"src":"…","alt":"…"}].`,
    prompt: `Page: ${page.title ?? ''}\n${page.snippet ?? ''}\n\nImages:\n${srcs.join('\n')}`,
    maxTokens: 600,
  });
  let parsed = null;
  try {
    parsed = ai ? JSON.parse(ai.replace(/^```(json)?|```$/g, '')) : null;
  } catch {
    parsed = null;
  }
  return srcs.map((src) => {
    const hit = parsed?.find?.((x) => x.src === src)?.alt;
    const fallback = humanize(src);
    return {
      src,
      alt: clip(
        hit || (fallback ? `${fallback[0].toUpperCase()}${fallback.slice(1)}` : `${ws.name} photo`),
        120,
      ),
    };
  });
}

/** Build one fix. `page` comes from the latest audit summary. */
export async function buildFix(ws, site, audit, { kind, url }) {
  const pages = json(audit?.summary).pages ?? [];
  const page = (url && pages.find((p) => p.url === url)) ||
    pages[0] || { url: site.home_url, title: null, snippet: '' };
  if (kind === 'local_business') {
    const schema = localBusinessSchema(ws, site);
    return {
      kind,
      url: site.home_url,
      code: `<script type="application/ld+json">\n${JSON.stringify(schema, null, 2)}\n</script>`,
      note: 'Paste this into your homepage’s <head>. Fill in your profile (Settings) to add more details.',
    };
  }
  if (kind === 'faq_schema') {
    const { schema, source } = await faqSchema(ws, page);
    return {
      kind,
      url: page.url,
      code: `<script type="application/ld+json">\n${JSON.stringify(schema, null, 2)}\n</script>`,
      note:
        source === 'qa'
          ? 'Built from your assistant’s Q&A. Only add it to a page that shows these questions.'
          : 'Check each answer before you publish it.',
    };
  }
  if (kind === 'meta_description') {
    const text = await metaDescription(ws, page);
    return {
      kind,
      url: page.url,
      text,
      code: `<meta name="description" content="${text.replace(/"/g, '&quot;')}">`,
    };
  }
  if (kind === 'alt_text') {
    const items = await altTexts(ws, page);
    if (!items.length)
      throw new AppError('NOTHING_TO_FIX', 'Every image on that page already has alt text.', 400);
    return { kind, url: page.url, items };
  }
  throw new AppError('BAD_KIND', 'Unknown fix', 400);
}
