/**
 * Turn web pages and uploaded files into clean text documents.
 * Headings are kept as "## Heading" lines so the chunker can split on them.
 */
import { parse } from 'node-html-parser';
import JSZip from 'jszip';
import Papa from 'papaparse';
import { cleanText } from '../../lib/text.js';
import { AppError } from '../../lib/errors.js';

const DROP =
  'script,style,noscript,svg,iframe,template,nav,footer,header,aside,form,button,select,[aria-hidden="true"],.cookie,.cookies,#cookie-banner';
const BLOCK = new Set([
  'p',
  'div',
  'section',
  'article',
  'main',
  'li',
  'tr',
  'br',
  'dd',
  'dt',
  'blockquote',
  'pre',
  'figcaption',
  'td',
  'th',
  'table',
  'ul',
  'ol',
  'dl',
]);

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function walk(node, out) {
  if (node.nodeType === 3) {
    out.push(decodeEntities(node.rawText));
    return;
  }
  const tag = node.rawTagName?.toLowerCase();
  if (tag && /^h[1-6]$/.test(tag)) {
    const text = decodeEntities(node.text).replace(/\s+/g, ' ').trim();
    if (text) out.push(`\n\n## ${text}\n\n`);
    return;
  }
  if (tag === 'li') out.push('\n- ');
  else if (tag && BLOCK.has(tag)) out.push('\n');
  for (const c of node.childNodes) walk(c, out);
  if (tag === 'td' || tag === 'th') out.push(' | ');
  else if (tag && BLOCK.has(tag)) out.push('\n');
}

/**
 * @returns {{title: string, description: string, text: string, links: string[], lang: string|null, themeColor: string|null}}
 */
export function htmlToDocument(html, baseUrl = 'http://localhost/') {
  const root = parse(String(html), {
    comment: false,
    blockTextElements: { script: false, style: false, pre: true },
  });
  const title =
    root.querySelector('meta[property="og:title"]')?.getAttribute('content') ??
    root.querySelector('title')?.text ??
    root.querySelector('h1')?.text ??
    '';
  const description =
    root.querySelector('meta[name="description"]')?.getAttribute('content') ??
    root.querySelector('meta[property="og:description"]')?.getAttribute('content') ??
    '';
  const links = [];
  for (const a of root.querySelectorAll('a[href]')) {
    try {
      const u = new URL(a.getAttribute('href'), baseUrl);
      u.hash = '';
      if (['http:', 'https:'].includes(u.protocol)) links.push(u.toString());
    } catch {
      /* ignore bad hrefs */
    }
  }
  const lang = root.querySelector('html')?.getAttribute('lang') ?? null;
  const themeColor =
    root.querySelector('meta[name="theme-color"]')?.getAttribute('content') ?? null;
  for (const n of root.querySelectorAll(DROP)) n.remove();
  const main =
    root.querySelector('main') ??
    root.querySelector('article') ??
    root.querySelector('[role="main"]') ??
    root.querySelector('body') ??
    root;
  const out = [];
  walk(main, out);
  const text = cleanText(out.join(''))
    .split('\n')
    .map((l) =>
      l
        .replace(/^- \s*$/, '')
        .replace(/\s*\|\s*$/, '')
        .trim(),
    )
    .join('\n');
  return {
    title: decodeEntities(title).replace(/\s+/g, ' ').trim(),
    description: decodeEntities(description).trim(),
    text: cleanText(text),
    links: [...new Set(links)],
    lang,
    themeColor,
  };
}

// ---- files --------------------------------------------------------------------

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

export const FILE_TYPES = {
  pdf: 'application/pdf',
  docx: DOCX,
  xlsx: XLSX,
  pptx: PPTX,
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
};

/** Detect a supported type from magic bytes (via file-type) or, for text, by extension + UTF-8 check. */
export async function detectFileType(buffer, filename) {
  const { fileTypeFromBuffer } = await import('file-type');
  const ft = await fileTypeFromBuffer(buffer);
  const ext = String(filename).toLowerCase().split('.').pop();
  if (ft?.mime === 'application/pdf') return 'pdf';
  if (ft?.mime === DOCX) return 'docx';
  if (ft?.mime === XLSX) return 'xlsx';
  if (ft?.mime === PPTX) return 'pptx';
  if (ft?.ext === 'zip' && ['docx', 'xlsx', 'pptx'].includes(ext)) return ext;
  if (!ft && ['txt', 'md', 'csv', 'markdown'].includes(ext)) {
    const sample = buffer.subarray(0, 65536);
    if (sample.includes(0)) return null;
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(sample.subarray(0, sample.length - 4));
    } catch {
      return null;
    }
    return ext === 'markdown' ? 'md' : ext;
  }
  return null;
}

function xmlText(xml, tag) {
  const out = [];
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g');
  let m;
  while ((m = re.exec(xml))) out.push(decodeEntities(m[1].replace(/<[^>]+>/g, '')));
  return out;
}

async function pptxToText(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const slides = Object.keys(zip.files)
    .filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))
    .sort((a, b) => Number(a.match(/(\d+)/)[1]) - Number(b.match(/(\d+)/)[1]));
  const parts = [];
  for (const [i, f] of slides.entries()) {
    const xml = await zip.file(f).async('string');
    const paras = xml
      .split(/<\/a:p>/)
      .map((p) => xmlText(p, 'a:t').join(''))
      .filter((t) => t.trim());
    if (!paras.length) continue;
    parts.push(`## Slide ${i + 1}: ${paras[0]}\n${paras.slice(1).join('\n')}`);
  }
  return parts.join('\n\n');
}

function colIndex(ref) {
  const letters = ref.replace(/\d+/g, '');
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** Minimal XLSX reader: shared strings, inline strings and values → rows per sheet. */
export async function xlsxToRows(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const shared = zip.file('xl/sharedStrings.xml')
    ? (await zip.file('xl/sharedStrings.xml').async('string'))
        .split(/<\/si>/)
        .map((si) => xmlText(si, 't').join(''))
    : [];
  const wb = await zip.file('xl/workbook.xml')?.async('string');
  const names = wb
    ? [...wb.matchAll(/<sheet[^>]*name="([^"]+)"/g)].map((m) => decodeEntities(m[1]))
    : [];
  const sheetFiles = Object.keys(zip.files)
    .filter((f) => /^xl\/worksheets\/sheet\d+\.xml$/.test(f))
    .sort((a, b) => Number(a.match(/(\d+)/)[1]) - Number(b.match(/(\d+)/)[1]));
  const sheets = [];
  for (const [i, f] of sheetFiles.entries()) {
    const xml = await zip.file(f).async('string');
    const rows = [];
    for (const rowXml of xml.match(/<row[\s\S]*?<\/row>/g) ?? []) {
      const row = [];
      for (const c of rowXml.match(/<c [^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) ?? []) {
        const ref = c.match(/ r="([A-Z]+\d+)"/)?.[1];
        const type = c.match(/ t="(\w+)"/)?.[1];
        let v = c.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? xmlText(c, 't').join('');
        if (type === 's') v = shared[Number(v)] ?? '';
        row[ref ? colIndex(ref) : row.length] = decodeEntities(String(v ?? ''));
      }
      if (row.some((x) => x && String(x).trim())) rows.push(Array.from(row, (x) => x ?? ''));
    }
    sheets.push({ name: names[i] ?? `Sheet ${i + 1}`, rows });
  }
  return sheets;
}

/** Table rows → readable lines ("Name: Jollof Rice; Price: 3500"). */
export function rowsToText(rows) {
  if (!rows.length) return '';
  const [header, ...body] = rows;
  const hasHeader = header.every((h) => h && isNaN(Number(h)));
  if (!hasHeader) return rows.map((r) => r.filter(Boolean).join(' | ')).join('\n');
  return body
    .map((r) =>
      header
        .map((h, i) =>
          r[i] !== undefined && String(r[i]).trim()
            ? `${String(h).trim()}: ${String(r[i]).trim()}`
            : null,
        )
        .filter(Boolean)
        .join('; '),
    )
    .filter(Boolean)
    .join('\n');
}

export function csvToRows(text) {
  const parsed = Papa.parse(String(text).replace(/^\uFEFF/, ''), { skipEmptyLines: true });
  return parsed.data.map((r) => r.map((c) => String(c ?? '')));
}

/**
 * Extract documents from an uploaded file.
 * @returns {Promise<Array<{title: string, text: string}>>}
 */
export async function extractFile(buffer, type, filename) {
  const base = String(filename).replace(/\.[^.]+$/, '');
  switch (type) {
    case 'pdf': {
      const { extractText, getDocumentProxy } = await import('unpdf');
      const pdf = await getDocumentProxy(new Uint8Array(buffer));
      const { text } = await extractText(pdf, { mergePages: false });
      const pages = (Array.isArray(text) ? text : [text]).map((t) => cleanText(t));
      const joined = pages
        .map((t, i) => (t ? `## Page ${i + 1}\n${t}` : ''))
        .filter(Boolean)
        .join('\n\n');
      if (!joined.trim())
        throw new AppError(
          'EMPTY_DOCUMENT',
          'This PDF has no selectable text (it may be a scanned image).',
          422,
        );
      return [{ title: base, text: joined }];
    }
    case 'docx': {
      const mammoth = (await import('mammoth')).default;
      const { value } = await mammoth.convertToHtml({ buffer });
      return [{ title: base, text: htmlToDocument(`<main>${value}</main>`).text }];
    }
    case 'xlsx': {
      const sheets = await xlsxToRows(buffer);
      return sheets
        .map((s) => ({ title: `${base}: ${s.name}`, text: rowsToText(s.rows) }))
        .filter((d) => d.text);
    }
    case 'pptx':
      return [{ title: base, text: await pptxToText(buffer) }];
    case 'csv':
      return [{ title: base, text: rowsToText(csvToRows(buffer.toString('utf8'))) }];
    case 'txt':
    case 'md':
      return [{ title: base, text: cleanText(buffer.toString('utf8')) }];
    default:
      throw new AppError('FILE_TYPE', 'Unsupported file type', 415);
  }
}

// ---- YouTube -----------------------------------------------------------------------

export function youtubeId(url) {
  try {
    const u = new URL(url);
    if (u.hostname === 'youtu.be') return u.pathname.slice(1, 12) || null;
    if (/(^|\.)youtube\.com$/.test(u.hostname)) {
      if (u.pathname === '/watch') return u.searchParams.get('v');
      const m = u.pathname.match(/^\/(shorts|embed|live)\/([\w-]{11})/);
      return m?.[2] ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

/** Fetch a public video's caption track (prefers English). Returns null if none is available. */
export async function youtubeTranscript(videoId, fetcher) {
  const page = await fetcher(`https://www.youtube.com/watch?v=${videoId}&hl=en`, {
    headers: { 'accept-language': 'en' },
  });
  const html = page.text();
  const title = decodeEntities(html.match(/<title>([^<]*)<\/title>/)?.[1] ?? '').replace(
    / - YouTube$/,
    '',
  );
  const m = html.match(/"captionTracks":(\[.*?\])/);
  if (!m) return null;
  const tracks = JSON.parse(m[1]);
  const track = tracks.find((t) => t.languageCode?.startsWith('en')) ?? tracks[0];
  if (!track?.baseUrl) return null;
  const xml = (await fetcher(track.baseUrl)).text();
  const text = xmlText(xml, 'text').join(' ');
  return { title: title || `YouTube video ${videoId}`, text: cleanText(text.replace(/\s+/g, ' ')) };
}
