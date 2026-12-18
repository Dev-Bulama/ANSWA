/**
 * How the phone receptionist reads what a caller said (D-164). The words come from the
 * provider's speech-to-text, which cuts a sentence wherever the caller pauses and has no
 * confidence score, so these helpers work on the text alone:
 *   - looksIncomplete: "I want to book for" → wait for the rest instead of answering half a sentence;
 *   - isFiller: "okay", "yes", "hello", "I dey" → not a new question;
 *   - isGoodbye: only a short closing ("no, that's all, thanks"), never "I'm good, how much is…";
 *   - nameFrom: "my name is Chidi Okafor" but not "I'm calling about…";
 *   - wantsBooking: booking words, not every "is it available?";
 *   - searchTextFor: "how much is it?" searches with the previous question too.
 */

const words = (t) =>
  String(t ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);

// A sentence that ends on one of these was almost certainly cut off by a pause.
const DANGLING = new Set([
  'the',
  'a',
  'an',
  'and',
  'or',
  'but',
  'because',
  'of',
  'with',
  'my',
  'our',
  'your',
  'their',
  'to',
  'for',
  'about',
  'at',
  'from',
  'in',
  'is',
  'are',
  'was',
  'were',
  'am',
  'if',
  'i',
  'um',
  'uh',
  'er',
  'erm',
  'ehm',
  'em',
]);

/** True when the caller most likely paused mid-sentence. */
export function looksIncomplete(text) {
  const raw = String(text ?? '').trim();
  if (!raw || /\?\s*$/.test(raw)) return false;
  if (/(\.\.\.|…)\s*$/.test(raw)) return true;
  const w = words(raw);
  return w.length > 0 && DANGLING.has(w[w.length - 1]);
}

const FILLER = new Set(
  "ok okay okey alright alrighty right yes yeah yep yup ya sure fine hello hi hey hmm mm mhm uh um er still here i im i'm am go ahead please thanks thank you dey sir ma madam no wahala".split(
    ' ',
  ),
);

/** "okay", "yes please", "hello?", "I'm still here", "I dey": not a new question. */
export function isFiller(text) {
  const w = words(text).map((x) => x.replace(/^h?m+h?m*$/, 'hmm'));
  return w.length > 0 && w.length <= 4 && w.every((x) => FILLER.has(x) || x === 'hmm');
}

const BYE =
  /\b(bye|goodbye|that'?s (all|it)|no,? thanks?|nothing else|i'?m (good|fine|okay)|have a (good|nice|great)|thank you so much|that will be all)\b/i;
const ASKING =
  /\?|\b(how|what|when|where|which|who|why|can|could|do you|does|is there|price|cost|much|book|want|need|wan|abeg)\b/i;

/** A short closing only: "I'm good, how much is delivery?" keeps the call going. */
export function isGoodbye(text) {
  const t = String(text ?? '').replace(/[‘’]/g, "'");
  return (
    BYE.test(t) &&
    words(t).length <= 7 &&
    !ASKING.test(t.replace(new RegExp(BYE.source, 'gi'), ' '))
  );
}

const NAME_RE =
  /\b(?:my name is|my name's|this is|i am|i'm|na me be)\s+([\p{L}'-]+(?:\s+[\p{L}'-]+)?)/iu;
const NOT_NAMES = new Set(
  'calling looking interested trying here just not the a very good fine ok okay sorry still also from with in on at going coming asking wondering hoping fine happy glad sure available ready done new back there inquiring enquiring'.split(
    ' ',
  ),
);

/** The caller's name when they say it ("my name is Chidi Okafor"), else null. */
export function nameFrom(text) {
  const m = NAME_RE.exec(String(text ?? '').replace(/[‘’]/g, "'"));
  if (!m) return null;
  const parts = m[1].split(/\s+/);
  if (NOT_NAMES.has(parts[0].toLowerCase()) || /ing$/i.test(parts[0])) return null;
  const keep = parts.filter((p, i) => i === 0 || !NOT_NAMES.has(p.toLowerCase()));
  // "My name is chidi" from speech-to-text: capitalise it for the record.
  return keep.map((p) => p[0].toUpperCase() + p.slice(1)).join(' ');
}

const BOOK_WORDS =
  /\b(book|booking|appointment|schedule|reserve|reservation|come out|send someone|slot)\b/i;
const WHEN_WORDS =
  /\b(today|tomorrow|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|morning|afternoon|evening|next week|this week|time|date)\b/i;

/** Booking intent: booking words, or "available/free" with a time ("are you free tomorrow?"). */
export function wantsBooking(text) {
  const t = String(text ?? '');
  return (
    BOOK_WORDS.test(t) ||
    (/\b(available|availability|free|open)\b/i.test(t) &&
      WHEN_WORDS.test(t) &&
      /\b(you|i|we|come|see)\b/i.test(t))
  );
}

/**
 * What to search the business's information with. A short follow-up ("how much is it?",
 * "what about Saturday?") means little alone, so it's searched together with the previous question.
 */
export function searchTextFor(text, transcript = []) {
  if (words(text).length >= 8) return text;
  const before = [...transcript]
    .reverse()
    .filter((x) => x.role === 'caller' && x.text && x.text !== text)
    .slice(0, 1)
    .map((x) => x.text);
  return before.length ? `${before[0]} ${text}` : text;
}

/** What to say when the words made no sense, varied so the caller isn't asked the same way twice. */
export const REASK = [
  'Sorry, I didn’t quite catch that. Could you say it another way?',
  'Sorry, the line isn’t very clear. Could you tell me again what you need, in a few more words?',
];
