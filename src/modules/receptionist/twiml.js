/** Tiny TwiML builder (escaped). */
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c],
  );
const attrs = (a = {}) =>
  Object.entries(a)
    .filter(([, v]) => v !== undefined && v !== null && v !== false)
    .map(([k, v]) => ` ${k}="${esc(v)}"`)
    .join('');

export const say = (text, { voice, language } = {}) =>
  `<Say${attrs({ voice, language })}>${esc(text)}</Say>`;
export const response = (...parts) =>
  `<?xml version="1.0" encoding="UTF-8"?><Response>${parts.filter(Boolean).join('')}</Response>`;
export const gather = (inner, a) =>
  `<Gather${attrs({ input: 'speech', method: 'POST', speechTimeout: 'auto', ...a })}>${inner}</Gather>`;
export const redirect = (url) => `<Redirect method="POST">${esc(url)}</Redirect>`;
export const dial = (number, a) => `<Dial${attrs({ method: 'POST', ...a })}>${esc(number)}</Dial>`;
export const record = (a) => `<Record${attrs({ method: 'POST', playBeep: 'true', ...a })}/>`;
export const hangup = () => '<Hangup/>';
export const pause = (s = 1) => `<Pause length="${Number(s)}"/>`;
export const stream = (url, params = {}) =>
  `<Connect><Stream url="${esc(url)}">${Object.entries(params)
    .map(([k, v]) => `<Parameter name="${esc(k)}" value="${esc(v)}"/>`)
    .join('')}</Stream></Connect>`;

/** Clean an AI answer for speech: no citations, markdown, links or emoji clutter. */
export function speakable(text, max = 600) {
  return String(text ?? '')
    .replace(/\s?(?:\[\d{1,2}\])+/g, '')
    .replace(/\*\*?([^*]+)\*\*?/g, '$1')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'our website')
    .replace(/[•#>_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}
