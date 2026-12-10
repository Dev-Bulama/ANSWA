// Spoken homepage introduction (D-113). Free: uses the browser's own text-to-speech voice.
// Browsers only allow sound after the visitor interacts with the page, so with autoplay on we try
// straight away and otherwise start on the first tap, click or key press. Visitors can turn it off
// ("Voice off"), which is remembered in this browser; the admin controls the default.
(function () {
  var root = document.getElementById('voice-intro');
  if (!root || !('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined')
    return;
  var synth = window.speechSynthesis;
  var label = root.querySelector('[data-voice="label"]');
  var muteBtn = root.querySelector('[data-voice="mute"]');
  var text = root.getAttribute('data-text') || '';
  var lang = root.getAttribute('data-lang') || 'en-US';
  var rate = parseFloat(root.getAttribute('data-rate')) || 1;
  var autoplay = root.getAttribute('data-autoplay') === '1';
  var speaking = false;
  var started = false;

  function store(kind, key, value) {
    try {
      var s = kind === 'local' ? window.localStorage : window.sessionStorage;
      if (value === undefined) return s.getItem(key);
      if (value === null) s.removeItem(key);
      else s.setItem(key, value);
    } catch (e) {
      /* private mode or blocked storage */
    }
    return null;
  }
  var muted = store('local', 'voice-intro') === 'off';

  function pickVoice() {
    var voices = synth.getVoices() || [];
    var base = lang.split('-')[0];
    var exact = voices.filter(function (v) {
      return v.lang && v.lang.replace('_', '-') === lang;
    });
    var family = voices.filter(function (v) {
      return v.lang && v.lang.indexOf(base) === 0;
    });
    var list = exact.length ? exact : family;
    var nice = list.filter(function (v) {
      return /natural|neural|google|samantha|daniel|serena|aria|jenny|libby|sonia/i.test(v.name);
    });
    return nice[0] || list[0] || null;
  }

  function render() {
    root.classList.toggle('is-speaking', speaking);
    root.classList.toggle('is-off', muted);
    label.textContent = speaking
      ? 'Stop the intro'
      : started
        ? 'Play the intro again'
        : 'Listen to a 1-minute intro';
    muteBtn.textContent = muted ? 'Voice on' : 'Voice off';
    muteBtn.setAttribute(
      'title',
      muted ? 'Allow this site to read its intro aloud' : 'Don’t read pages aloud to me',
    );
  }

  // Long texts can stop after ~15 s in Chrome: speak sentence by sentence.
  function chunks(s) {
    return (s.match(/[^.!?]+[.!?]*/g) || [s])
      .map(function (c) {
        return c.trim();
      })
      .filter(Boolean);
  }

  function speak() {
    synth.cancel();
    var parts = chunks(text);
    var voice = pickVoice();
    speaking = true;
    started = true;
    store('session', 'voice-intro.played', '1');
    render();
    parts.forEach(function (part, i) {
      var u = new SpeechSynthesisUtterance(part);
      u.lang = lang;
      u.rate = rate;
      if (voice) u.voice = voice;
      if (i === parts.length - 1) {
        u.onend = function () {
          speaking = false;
          render();
        };
      }
      u.onerror = function (e) {
        // "not-allowed": the browser wants a user gesture first. Wait for one.
        if (e && e.error === 'not-allowed') started = false;
        speaking = false;
        render();
      };
      synth.speak(u);
    });
  }

  function stop() {
    synth.cancel();
    speaking = false;
    render();
  }

  root.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('[data-voice]');
    if (!btn) return;
    e.stopPropagation();
    if (btn.getAttribute('data-voice') === 'mute') {
      muted = !muted;
      store('local', 'voice-intro', muted ? 'off' : null);
      if (muted) stop();
      render();
      return;
    }
    if (speaking) stop();
    else speak();
  });

  // Autoplay once per visit, unless the visitor switched the voice off.
  function firstGesture(e) {
    if (e && e.target && root.contains(e.target)) return; // the pill's own buttons handle themselves
    ['pointerdown', 'keydown', 'touchstart'].forEach(function (t) {
      document.removeEventListener(t, firstGesture, true);
    });
    if (!started && !muted) speak();
  }
  root.classList.remove('hidden');
  root.classList.add('flex');
  render();
  if (autoplay && !muted && !store('session', 'voice-intro.played')) {
    var attempt = function () {
      speak();
      // If the browser blocked it, nothing is speaking a moment later: start on the first gesture.
      setTimeout(function () {
        if (!synth.speaking) {
          started = false;
          speaking = false;
          render();
          ['pointerdown', 'keydown', 'touchstart'].forEach(function (t) {
            document.addEventListener(t, firstGesture, true);
          });
        }
      }, 700);
    };
    if (synth.getVoices().length) attempt();
    else {
      var once = false;
      synth.onvoiceschanged = function () {
        if (once) return;
        once = true;
        attempt();
      };
      setTimeout(function () {
        if (!once) {
          once = true;
          attempt();
        }
      }, 1200);
    }
  }
  window.addEventListener('pagehide', function () {
    synth.cancel();
  });
})();
