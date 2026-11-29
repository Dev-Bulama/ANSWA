/**
 * Split a document into ~500–800 token chunks on heading/paragraph boundaries,
 * with a small overlap so facts spanning a boundary stay retrievable.
 */
import { estimateTokens, sentences } from '../../lib/text.js';

export const MAX_CHARS = 2800; // ≈ 700 tokens
export const MIN_CHARS = 600;
export const OVERLAP_CHARS = 300;

function splitLong(block) {
  if (block.length <= MAX_CHARS) return [block];
  const out = [];
  let cur = '';
  for (const s of sentences(block)) {
    if ((cur + ' ' + s).length > MAX_CHARS && cur) {
      out.push(cur.trim());
      cur = '';
    }
    if (s.length > MAX_CHARS) {
      for (let i = 0; i < s.length; i += MAX_CHARS) out.push(s.slice(i, i + MAX_CHARS));
    } else cur += ` ${s}`;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * @param {string} text
 * @returns {Array<{heading: string|null, content: string, tokens: number}>}
 */
export function chunkText(text) {
  const blocks = [];
  let heading = null;
  for (const para of String(text).split(/\n{2,}/)) {
    const p = para.trim();
    if (!p) continue;
    const h = p.match(/^#{1,6}\s+(.+)$/);
    if (h && !p.includes('\n')) {
      heading = h[1].trim();
      continue;
    }
    const lines = p.split('\n');
    let body = p;
    if (/^#{1,6}\s+/.test(lines[0])) {
      heading = lines[0].replace(/^#{1,6}\s+/, '').trim();
      body = lines.slice(1).join('\n').trim();
    }
    for (const piece of splitLong(body)) blocks.push({ heading, text: piece });
  }

  const chunks = [];
  let cur = null;
  const flush = () => {
    if (cur && cur.content.trim())
      chunks.push({
        heading: cur.heading,
        content: cur.content.trim(),
        tokens: estimateTokens(cur.content),
      });
  };
  for (const b of blocks) {
    const sameSection = cur && cur.lastHeading === b.heading;
    if (
      cur &&
      (cur.content.length + b.text.length + 2 > MAX_CHARS ||
        (!sameSection && cur.content.length >= MIN_CHARS))
    ) {
      flush();
      const tail =
        cur.content.length > OVERLAP_CHARS && sameSection
          ? cur.content.slice(-OVERLAP_CHARS).replace(/^\S*\s/, '')
          : '';
      cur = {
        heading: b.heading,
        lastHeading: b.heading,
        content: tail ? `…${tail}\n\n${b.text}` : b.text,
      };
    } else if (cur) {
      cur.content += `\n\n${b.heading !== cur.lastHeading && b.heading ? `${b.heading}\n` : ''}${b.text}`;
      cur.lastHeading = b.heading;
      if (!cur.heading) cur.heading = b.heading;
    } else {
      cur = { heading: b.heading, lastHeading: b.heading, content: b.text };
    }
  }
  flush();
  return chunks;
}
