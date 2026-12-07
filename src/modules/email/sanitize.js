/**
 * Email HTML safety (Phase 9B, D-097). Every HTML body is sanitised on the server before it's stored
 * (allow-list of tags and attributes, no scripts, forms, iframes, event handlers or CSS url()).
 * Remote images are disabled by default: `src` becomes `data-remote-src` and the webmail only restores
 * it when the user clicks "Show images". The dashboard sanitises again with DOMPurify and renders the
 * result in a sandboxed iframe without scripts or same-origin access.
 */
import sanitizeHtml from 'sanitize-html';

const TAGS = [
  'a',
  'abbr',
  'b',
  'blockquote',
  'br',
  'caption',
  'center',
  'code',
  'col',
  'colgroup',
  'dd',
  'del',
  'div',
  'dl',
  'dt',
  'em',
  'font',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'img',
  'ins',
  'li',
  'ol',
  'p',
  'pre',
  's',
  'small',
  'span',
  'strike',
  'strong',
  'sub',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'u',
  'ul',
];

const BAD_STYLE = /url\s*\(|expression\s*\(|@import|behavior\s*:|-moz-binding|javascript:/i;

/**
 * @param {string} html
 * @returns {{ html: string, remoteImages: boolean }}
 */
export function sanitizeEmailHtml(html, { keepImages = false } = {}) {
  let remoteImages = false;
  const clean = sanitizeHtml(String(html ?? ''), {
    allowedTags: TAGS,
    allowedAttributes: {
      '*': [
        'style',
        'align',
        'valign',
        'width',
        'height',
        'bgcolor',
        'color',
        'dir',
        'title',
        'class',
      ],
      a: ['href', 'name', 'target', 'rel'],
      img: ['src', 'alt', 'data-remote-src', 'data-cid', 'border'],
      td: ['colspan', 'rowspan'],
      th: ['colspan', 'rowspan'],
      table: ['border', 'cellpadding', 'cellspacing'],
      font: ['face', 'size'],
    },
    allowedSchemes: ['http', 'https', 'mailto', 'tel', 'cid', 'data'],
    allowedSchemesByTag: {
      img: ['data', 'cid', 'http', 'https'],
      a: ['http', 'https', 'mailto', 'tel'],
    },
    allowProtocolRelative: false,
    disallowedTagsMode: 'discard',
    nonTextTags: ['style', 'script', 'textarea', 'option', 'noscript', 'title', 'head'],
    transformTags: {
      '*': (tagName, attribs) => {
        if (attribs.style && BAD_STYLE.test(attribs.style)) delete attribs.style;
        return { tagName, attribs };
      },
      a: (tagName, attribs) => ({
        tagName,
        attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer nofollow' },
      }),
      img: (tagName, attribs) => {
        const src = String(attribs.src ?? '').trim();
        const out = { ...attribs };
        if (keepImages && /^https:/i.test(src)) return { tagName, attribs: out };
        if (/^https?:/i.test(src)) {
          remoteImages = true;
          out['data-remote-src'] = src;
          delete out.src;
        } else if (/^cid:/i.test(src)) {
          out['data-cid'] = src.slice(4).replace(/^<|>$/g, '');
          delete out.src;
        } else if (!/^data:image\/(png|jpe?g|gif|webp);base64,/i.test(src)) {
          delete out.src;
        }
        return { tagName, attribs: out };
      },
    },
  });
  return { html: clean, remoteImages };
}

const escape = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );

/** Plain text → safe HTML (escaped, links clickable, line breaks kept). */
export function textToHtml(text) {
  return escape(String(text ?? ''))
    .replace(
      /(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g,
      '<a href="$1" target="_blank" rel="noopener noreferrer nofollow">$1</a>',
    )
    .replace(/\r?\n/g, '<br>');
}

/** HTML → readable plain text (for the text/plain part, previews and search). */
export function htmlToText(html) {
  return sanitizeHtml(
    String(html ?? '')
      .replace(/<(br|\/p|\/div|\/tr|\/h\d|\/li)[^>]*>/gi, '\n')
      .replace(/<li[^>]*>/gi, '• '),
    { allowedTags: [], allowedAttributes: {}, nonTextTags: ['style', 'script', 'head', 'title'] },
  )
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** The newest part of a reply: text above the first quoted header ("On … wrote:" / "From:" / ">"). */
export function stripQuoted(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const cut = lines.findIndex(
    (l, i) =>
      /^On .{4,200}wrote:\s*$/i.test(l.trim()) ||
      /^-{2,}\s*Original Message\s*-{2,}/i.test(l.trim()) ||
      (/^From:\s/i.test(l.trim()) && i > 0 && /^\s*$/.test(lines[i - 1] ?? '')) ||
      (/^>/.test(l) && lines.slice(i).every((x) => /^>|^\s*$/.test(x))),
  );
  const out = (cut > 0 ? lines.slice(0, cut) : lines).join('\n').trim();
  return out || String(text ?? '').trim();
}

// ---------------------------------------------------------------- content checks

const SPAM_PHRASES = [
  /\bact now\b/i,
  /\bwinner\b/i,
  /\byou(?:'ve| have) won\b/i,
  /\bclaim (?:your|the) (?:prize|reward)\b/i,
  /\bguaranteed (?:income|profit)\b/i,
  /\bdouble your (?:money|bitcoin|investment)\b/i,
  /\b100% free\b/i,
  /\bclick here\b/i,
  /\blottery\b/i,
  /\bwire transfer\b/i,
  /\binvestment opportunity\b/i,
  /\bviagra\b/i,
  /\bcrypto(?:currency)? (?:giveaway|doubler)\b/i,
  /\bverify your (?:account|password)\b/i,
  /\burgent response\b/i,
];

/** A rough spam score for outgoing (abuse protection) and incoming (spam folder) mail. */
export function contentSpamScore({ subject = '', text = '', html = '' }) {
  const body = `${subject}\n${text}`;
  let score = 0;
  for (const re of SPAM_PHRASES) if (re.test(body)) score += 1.5;
  const letters = subject.replace(/[^a-z]/gi, '');
  if (letters.length >= 8 && letters === letters.toUpperCase()) score += 1.5;
  if ((subject.match(/!/g) ?? []).length >= 3) score += 1;
  const links =
    (String(html).match(/<a\s/gi) ?? []).length + (text.match(/https?:\/\//g) ?? []).length;
  if (links > 15) score += 1.5;
  if (/https?:\/\/(?:\d{1,3}\.){3}\d{1,3}/.test(body)) score += 2;
  if (/\b(?:bit\.ly|tinyurl\.com|t\.co)\//i.test(body)) score += 1;
  return Math.round(score * 10) / 10;
}
