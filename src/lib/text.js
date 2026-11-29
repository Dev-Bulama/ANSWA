/**
 * Small text utilities shared by chunking, keyword scoring and the mock AI.
 */
export const STOPWORDS = new Set(
  `a about above after again against all am an and any are as at be because been before being below between both but by can could did do does doing down during each few for from further had has have having he her here hers herself him himself his how i if in into is it its itself just me more most my myself no nor not now of off on once only or other our ours ourselves out over own same she should so some such than that the their theirs them themselves then there these they this those through to too under until up very was we were what when where which while who whom why will with you your yours yourself yourselves please hi hello hey thanks thank yes ok okay abeg una dey wetin na`.split(
    /\s+/,
  ),
);

/** Lowercase word tokens (letters/digits, unicode-aware). */
export function words(text) {
  return (
    String(text ?? '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

/** Very light stemmer: enough to match "deliveries"/"delivery", "opening"/"open". */
export function stem(w) {
  if (w.length <= 3) return w;
  return w
    .replace(/(ies)$/, 'y')
    .replace(/(sses)$/, 'ss')
    .replace(/(ing|edly|ed|ly)$/, '')
    .replace(/([^s])s$/, '$1');
}

/** Content terms (stopwords removed, stemmed). */
export function terms(text) {
  return words(text)
    .filter((w) => !STOPWORDS.has(w) && w.length > 1)
    .map(stem);
}

/** Rough token estimate (~4 chars per token for English). */
export const estimateTokens = (text) => Math.ceil(String(text ?? '').length / 4);

/** Split into sentences (keeps abbreviations mostly intact). */
export function sentences(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+(?=[A-Z0-9₦$“"(])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Collapse whitespace and drop control chars. */
export function cleanText(text) {
  return (
    String(text ?? '')
      .replace(/\r\n?/g, '\n')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .replace(/[ \t\u00A0]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}

/** Mask emails, phone numbers and card-like numbers (PII redaction for logs). */
export function redactPII(text) {
  return String(text ?? '')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/\b(?:\d{4}[ -]?){3}\d{1,4}\b/g, '[card]')
    .replace(/(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?)\d{3,4}[\s.-]?\d{3,4}\b/g, '[phone]');
}
