/**
 * Message personalisation and link tracking for campaigns, drips and review
 * requests: {{first_name}}, {{name}}, {{business}}, {{city}}, {{field.key}},
 * with fallbacks: {{first_name|there}}.
 */
export const VARIABLES = [
  ['first_name', 'First name'],
  ['name', 'Full name'],
  ['business', 'Your business name'],
  ['city', 'City'],
  ['phone', 'Phone'],
  ['email', 'Email'],
];

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? {}));

export function personalize(text, contact = {}, ws = {}) {
  const fields = json(contact.custom_fields);
  const first =
    String(contact.name ?? '')
      .trim()
      .split(/\s+/)[0] || '';
  const values = {
    first_name: first,
    name: contact.name ?? '',
    business: ws.name ?? '',
    city: contact.city ?? '',
    phone: contact.phone_e164 ?? '',
    email: contact.email ?? '',
  };
  return String(text ?? '').replace(
    /\{\{\s*([\w.]+)\s*(?:\|\s*([^}]*))?\}\}/g,
    (all, key, fallback = '') => {
      // Unknown placeholders ({{link}}, …) are left for the caller to fill.
      if (!key.startsWith('field.') && !(key in values)) return all;
      const v = key.startsWith('field.') ? fields[key.slice(6)] : values[key];
      return v != null && String(v).trim() !== '' ? String(v) : fallback.trim();
    },
  );
}

const URL_RE = /https?:\/\/[^\s<>"')\]]+/g;

/** The distinct links in a set of texts, in order. */
export function extractLinks(...texts) {
  const out = [];
  for (const t of texts)
    for (const m of String(t ?? '').matchAll(URL_RE)) if (!out.includes(m[0])) out.push(m[0]);
  return out.slice(0, 20);
}

/** Replace each known link with its tracked redirect for one recipient. */
export function trackLinks(text, links, makeUrl) {
  return String(text ?? '').replace(URL_RE, (u) => {
    const i = links.indexOf(u);
    return i >= 0 ? makeUrl(i) : u;
  });
}

/** SMS segments: 160 GSM-7 characters (153 when split), 70 Unicode (67 when split). */
export function smsSegments(text) {
  const s = String(text ?? '');
  const gsm =
    /^[\n\r @£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ!"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà^{}\\[~\]|€]*$/.test(
      s,
    );
  const [single, multi] = gsm ? [160, 153] : [70, 67];
  return s.length <= single ? 1 : Math.ceil(s.length / multi);
}

const PREFIX = [
  ['+234', 'NG'],
  ['+233', 'GH'],
  ['+254', 'KE'],
  ['+27', 'ZA'],
  ['+44', 'GB'],
  ['+1', 'US'],
];
export const countryOfPhone = (e164) =>
  PREFIX.find(([p]) => String(e164 ?? '').startsWith(p))?.[1] ?? null;
