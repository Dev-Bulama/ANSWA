/**
 * Read text aloud with the browser's own voice (Web Speech API): free, no provider, works offline.
 * Used by the page tours. Long texts are spoken sentence by sentence because Chrome can cut off
 * a single utterance after ~15 s. Every storage access is guarded (private mode, blocked storage).
 */
const VOICE_KEY = 'tour.voice';

export const speechSupported = () =>
  typeof window !== 'undefined' &&
  'speechSynthesis' in window &&
  typeof window.SpeechSynthesisUtterance !== 'undefined';

/** The person's choice for spoken tours (on unless they turned it off in this browser). */
export function voiceOn() {
  try {
    return localStorage.getItem(VOICE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setVoiceOn(on) {
  try {
    if (on) localStorage.removeItem(VOICE_KEY);
    else localStorage.setItem(VOICE_KEY, 'off');
  } catch {
    /* storage blocked: the choice lasts for this page only */
  }
}

function pickVoice(lang) {
  const voices = window.speechSynthesis.getVoices() || [];
  const base = lang.split('-')[0];
  const exact = voices.filter((v) => v.lang?.replace('_', '-') === lang);
  const list = exact.length ? exact : voices.filter((v) => v.lang?.startsWith(base));
  const nice = list.filter((v) =>
    /natural|neural|google|samantha|daniel|serena|aria|jenny|libby|sonia/i.test(v.name),
  );
  return nice[0] || list[0] || null;
}

/** Strip the light markdown used in tour texts so it isn't read out ("asterisk asterisk"). */
const plain = (s) =>
  String(s ?? '')
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Speak `text`, replacing anything already being said. Calls `onEnd` when it finishes (not when it
 * is interrupted by another `speak()` or `stopSpeaking()`).
 */
export function speak(text, { lang = 'en-US', rate = 1, onStart, onEnd } = {}) {
  if (!speechSupported()) return;
  const synth = window.speechSynthesis;
  synth.cancel();
  if (synth.paused) synth.resume();
  const parts = (plain(text).match(/[^.!?]+[.!?]*/g) || [plain(text)])
    .map((p) => p.trim())
    .filter(Boolean);
  const voice = pickVoice(lang);
  parts.forEach((part, i) => {
    const u = new window.SpeechSynthesisUtterance(part);
    u.lang = lang;
    u.rate = rate;
    if (voice) u.voice = voice;
    if (i === 0 && onStart) u.onstart = onStart;
    if (i === parts.length - 1 && onEnd) u.onend = onEnd;
    synth.speak(u);
  });
}

export function stopSpeaking() {
  if (speechSupported()) window.speechSynthesis.cancel();
}
