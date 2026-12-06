/**
 * Payment alarm sounds (D-087), made with the Web Audio API so there is no audio file to load.
 * Browsers only allow sound after the person has interacted with the page, so `unlockAudio()`
 * resumes the shared AudioContext on the first click or key press.
 */
const MUTE_KEY = 'payment-sound-muted';
let ctx = null;

function context() {
  const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
  if (!AC) return null;
  if (!ctx) ctx = new AC();
  return ctx;
}

/** True when this browser will play sound right now (it has been unlocked by a click). */
export function audioReady() {
  return Boolean(ctx && ctx.state === 'running');
}

export function unlockAudio() {
  const c = context();
  if (c && c.state !== 'running') c.resume().catch(() => {});
}

export function soundMuted() {
  try {
    return localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setSoundMuted(muted) {
  try {
    if (muted) localStorage.setItem(MUTE_KEY, '1');
    else localStorage.removeItem(MUTE_KEY);
  } catch {
    /* private mode: sound stays on */
  }
}

/** One bright bell strike: a few harmonics with a fast attack and a ringing decay. */
function bell(c, at, freq, gain) {
  const master = c.createGain();
  master.gain.setValueAtTime(0.0001, at);
  master.gain.exponentialRampToValueAtTime(gain, at + 0.01);
  master.gain.exponentialRampToValueAtTime(0.0001, at + 0.9);
  master.connect(c.destination);
  for (const [mult, level] of [
    [1, 1],
    [2, 0.5],
    [3, 0.25],
    [4.2, 0.12],
  ]) {
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = mult === 1 ? 'square' : 'sine';
    o.frequency.setValueAtTime(freq * mult, at);
    g.gain.value = level;
    o.connect(g).connect(master);
    o.start(at);
    o.stop(at + 0.95);
  }
}

/** A short two-note chime (payment started or failed). */
export function chime() {
  const c = context();
  if (!c || soundMuted()) return;
  const t = c.currentTime + 0.02;
  bell(c, t, 880, 0.25);
  bell(c, t + 0.18, 660, 0.25);
}

/**
 * The loud "money received" alarm: a cash-register style triple ring, repeated every 1.6 s until
 * stopped (at most `maxMs`). Also vibrates phones and flashes the tab title. Returns stop().
 */
export function startAlarm({ title = 'Payment received', maxMs = 90_000 } = {}) {
  const c = context();
  const muted = soundMuted();
  const original = document.title;
  let flip = false;
  const ring = () => {
    if (c && !muted && c.state === 'running') {
      const t = c.currentTime + 0.02;
      bell(c, t, 1318.5, 0.9);
      bell(c, t + 0.14, 1568, 0.9);
      bell(c, t + 0.28, 2093, 0.9);
    }
    try {
      navigator.vibrate?.([300, 120, 300]);
    } catch {
      /* not supported */
    }
    flip = !flip;
    document.title = flip ? `(!) ${title}` : original;
  };
  unlockAudio();
  ring();
  const timer = setInterval(ring, 1600);
  const limit = setTimeout(() => stop(), maxMs);
  function stop() {
    clearInterval(timer);
    clearTimeout(limit);
    document.title = original;
  }
  return stop;
}
