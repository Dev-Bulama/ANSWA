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

/**
 * Provider-aware markup (D-067). TwiML (Twilio), TeXML (Telnyx) and OneML
 * (Signals) share the verbs; they differ in speech attributes, voices and the
 * stream's bidirectional settings.
 * @param {'twiml'|'texml'|'oneml'} dialect
 */
export function markup(dialect = 'twiml', ivr = {}, language = 'en-US') {
  const voices = ivr.voices ?? {};
  const v =
    dialect === 'oneml'
      ? // Signals: Google voices; the built-in aliases speak en / en-US only.
        { voice: ivr.signalsVoice ?? 'woman', language: /^en/i.test(language) ? 'en-US' : language }
      : { voice: voices[language] ?? voices[language.split('-')[0]] ?? voices.en, language };
  const speech = (action) =>
    dialect === 'texml'
      ? { input: 'speech', action, language, timeout: 6 }
      : dialect === 'oneml'
        ? { input: 'speech', action, method: 'POST', language: v.language, speechTimeout: 'auto' }
        : {
            input: 'speech',
            action,
            method: 'POST',
            language,
            speechTimeout: 'auto',
            speechModel: ivr.speechModel ?? 'phone_call',
            enhanced: 'true',
          };
  return {
    say: (text) => say(text, v),
    /** `keys`: also accept one keypad digit (TwiML and TeXML; OneML stays speech-only). */
    gather: (prompt, action, { keys = false } = {}) =>
      `<Gather${attrs({
        ...speech(action),
        ...(keys && dialect !== 'oneml' ? { input: 'dtmf speech', numDigits: 1 } : {}),
      })}>${say(prompt, v)}</Gather>`,
    record: (a) =>
      `<Record${attrs({ method: 'POST', playBeep: 'true', ...a, ...(dialect === 'oneml' ? { trim: undefined } : {}) })}/>`,
    dial,
    redirect,
    hangup,
    /** Two-way media to the voice gateway; call id + token ride on the URL (all providers) and as parameters. */
    stream(url, params = {}) {
      const u = `${url}${url.includes('?') ? '&' : '?'}${new URLSearchParams(params)}`;
      const extra =
        dialect === 'texml' ? { bidirectionalMode: 'rtp', bidirectionalCodec: 'PCMU' } : {};
      return `<Connect><Stream${attrs({ url: u, ...extra })}>${Object.entries(params)
        .map(([k, val]) => `<Parameter name="${esc(k)}" value="${esc(val)}"/>`)
        .join('')}</Stream></Connect>`;
    },
  };
}

/** Clean an AI answer for speech: no citations, markdown, links or emoji clutter. */
const EMOJI = /\p{Extended_Pictographic}|\u{FE0F}|\u{200D}|\u{20E3}/gu;

/**
 * Text a speech engine reads in one steady voice (D-161): no emoji or symbols it might hand to another
 * voice or language model; naira amounts read naturally; straight quotes; cut at a sentence end.
 */
export function forSpeech(text, max = 600) {
  let s = speakable(text, 2000)
    .replace(EMOJI, '')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, ', ')
    .replace(/…/g, '...')
    .replace(
      /(?:₦|NGN\s?)\s?(\d[\d,]*(?:\.\d+)?)(k\b)?/gi,
      (_, n, k) => `${n}${k ? ' thousand' : ''} naira`,
    )
    .replace(/\s*&\s*/g, ' and ')
    .replace(/[|~^{}<>=*\\[\]]/g, ' ')
    .replace(/\s+([,.!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length > max) {
    const cut = s.slice(0, max);
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
    s = end > max / 2 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, '');
  }
  return s;
}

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
