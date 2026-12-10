import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Compass, RotateCcw, Volume2, VolumeX, X } from 'lucide-react';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Button } from '@/components/ui/button';
import { TOURS, tourKeyFor } from '@/lib/tours';
import { setVoiceOn, speak, speechSupported, stopSpeaking, voiceOn } from '@/lib/speech';
import { cn } from '@/lib/utils';

/**
 * Page tours: the first time someone opens a dashboard page, a small card walks them through it
 * and reads each step aloud with the browser's own voice (free). They can skip it, go back, replay
 * it from the compass button in the header (window event `tour:start`, optional `detail.key` to
 * tour another page), turn the voice off or on, and stop tours from opening by themselves.
 * Choices live in this browser's storage; every access is guarded.
 */
const SEEN = 'tour.seen.';
const AUTO = 'tour.auto';
const LEGACY_DONE = 'tour.done.v1';

const read = (k) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k, v) => {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* storage blocked: the tour may show again, which is harmless */
  }
};
const seen = (key) => read(SEEN + key) === '1' || (key === '' && read(LEGACY_DONE) === '1');
// Automated browsers (our screenshot and E2E runs) don't get tours popping up by themselves;
// the compass button still starts them.
export const autoToursOn = () =>
  read(AUTO) !== 'off' && !(typeof navigator !== 'undefined' && navigator.webdriver);

/** Find what a step points at; null when it isn't on the page (the step still shows). */
function findTarget(target) {
  if (!target) return null;
  const main = document.getElementById('main') || document.body;
  let el = null;
  if (typeof target === 'object' && target.text) {
    const want = target.text.toLowerCase();
    el =
      [...main.querySelectorAll('button, a, [role="tab"]')].find((n) =>
        n.textContent.trim().toLowerCase().startsWith(want),
      ) || null;
  } else if (target === 'title' || target === 'actions' || target === 'tabs') {
    el = main.querySelector(`[data-tour="${target}"]`);
  } else if (typeof target === 'string' && target.startsWith('nav:')) {
    const path = target.slice(4);
    el = [...document.querySelectorAll('aside nav a')].find((a) =>
      a.getAttribute('href')?.endsWith(`/${path}`),
    );
  } else if (typeof target === 'string') {
    el = document.querySelector(target);
  }
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 ? el : null;
}

function Spotlight({ el }) {
  const [rect, setRect] = useState(null);
  useEffect(() => {
    if (!el) {
      setRect(null);
      return undefined;
    }
    let frame = 0;
    const update = () => {
      const r = el.getBoundingClientRect();
      setRect({ top: r.top, left: r.left, width: r.width, height: r.height });
    };
    const onMove = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
    };
  }, [el]);
  const ref = useRef(null);
  useEffect(() => {
    const d = ref.current;
    if (!d || !rect) return;
    const pad = 6;
    d.style.setProperty('top', `${rect.top - pad}px`);
    d.style.setProperty('left', `${rect.left - pad}px`);
    d.style.setProperty('width', `${rect.width + pad * 2}px`);
    d.style.setProperty('height', `${rect.height + pad * 2}px`);
  }, [rect]);
  if (!rect) return null;
  return (
    <div
      ref={ref}
      aria-hidden
      className="pointer-events-none fixed z-[60] rounded-xl ring-4 ring-primary/70 ring-offset-2 ring-offset-background transition-all duration-300 motion-reduce:transition-none"
    />
  );
}

export default function PageTour() {
  const { workspace } = useWorkspace();
  const location = useLocation();
  const navigate = useNavigate();
  const base = wsPath(workspace);
  const subpath = location.pathname.startsWith(base)
    ? location.pathname.slice(base.length).replace(/^\/+|\/+$/g, '')
    : null;
  const key = subpath === null || subpath.startsWith('onboarding') ? null : tourKeyFor(subpath);
  const tour = key === null ? null : TOURS[key];

  const [step, setStep] = useState(null);
  const [voice, setVoice] = useState(() => voiceOn());
  const [auto, setAuto] = useState(() => autoToursOn());
  const [speaking, setSpeaking] = useState(false);
  const [target, setTarget] = useState(null);
  const pending = useRef(null);
  const open = step !== null && tour;

  const close = useCallback(() => {
    if (key !== null) write(SEEN + key, '1');
    stopSpeaking();
    setSpeaking(false);
    setStep(null);
  }, [key]);

  // A new page: close any open tour, then start this page's tour if it's new to this browser.
  useEffect(() => {
    setStep(null);
    stopSpeaking();
    if (key === null || !tour) return undefined;
    const wanted = pending.current === key;
    if (!wanted && (seen(key) || !autoToursOn() || workspace.onboarded === false)) return undefined;
    pending.current = null;
    const t = setTimeout(() => setStep(0), wanted ? 300 : 900);
    return () => clearTimeout(t);
  }, [key, tour, workspace.onboarded]);

  // Replay from the header button or Help (optionally for another page).
  useEffect(() => {
    const start = (e) => {
      const want = e?.detail?.key;
      if (want !== undefined && want !== key) {
        pending.current = want;
        navigate(wsPath(workspace, want.replace(/[*:].*$/, '')));
        return;
      }
      setStep(0);
    };
    window.addEventListener('tour:start', start);
    return () => window.removeEventListener('tour:start', start);
  }, [key, navigate, workspace]);

  // Point at the step's target and read it aloud.
  useEffect(() => {
    if (!open) {
      setTarget(null);
      return undefined;
    }
    const s = tour.steps[step];
    const t = setTimeout(() => {
      const el = findTarget(s.target);
      setTarget(el);
      if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 150);
    if (voice && speechSupported()) {
      speak(`${s.title}. ${s.text}`, {
        onStart: () => setSpeaking(true),
        onEnd: () => setSpeaking(false),
      });
    } else {
      stopSpeaking();
      setSpeaking(false);
    }
    return () => clearTimeout(t);
  }, [open, step, tour, voice]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);

  useEffect(() => () => stopSpeaking(), []);

  if (!open) return null;
  const s = tour.steps[step];
  const last = step === tour.steps.length - 1;
  const toggleVoice = () => {
    const next = !voice;
    setVoice(next);
    setVoiceOn(next);
    if (!next) {
      stopSpeaking();
      setSpeaking(false);
    }
  };
  const toggleAuto = () => {
    const next = !auto;
    setAuto(next);
    write(AUTO, next ? null : 'off');
  };

  return (
    <>
      <Spotlight el={target} />
      <section
        role="dialog"
        aria-modal="false"
        aria-labelledby="page-tour-title"
        className="fixed inset-x-3 bottom-3 z-[70] rounded-2xl border border-border bg-card p-4 text-card-foreground shadow-2xl sm:inset-x-auto sm:bottom-5 sm:right-5 sm:w-96"
      >
        <div className="flex items-center gap-2">
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary/10 text-primary">
            <Compass className="size-4" aria-hidden />
          </span>
          <p className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">
            {tour.title} tour · {step + 1} of {tour.steps.length}
          </p>
          {speechSupported() && (
            <button
              type="button"
              onClick={toggleVoice}
              aria-pressed={voice}
              title={voice ? 'Turn the voice off' : 'Turn the voice on'}
              className={cn(
                'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs font-medium hover:bg-muted',
                voice ? 'text-primary' : 'text-muted-foreground',
              )}
            >
              {voice ? (
                <Volume2 className={cn('size-4', speaking && 'animate-pulse')} aria-hidden />
              ) : (
                <VolumeX className="size-4" aria-hidden />
              )}
              {voice ? 'Voice on' : 'Voice off'}
            </button>
          )}
          <button
            type="button"
            onClick={close}
            aria-label="Close the tour"
            className="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>
        <h2 id="page-tour-title" className="mt-3 text-base font-semibold">
          {s.title}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground" aria-live="polite">
          {s.text}
        </p>
        <div className="mt-3 flex gap-1" aria-hidden>
          {tour.steps.map((_, i) => (
            <span
              key={i}
              className={cn('h-1.5 w-5 rounded-full', i === step ? 'bg-primary' : 'bg-muted')}
            />
          ))}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="sm" onClick={close} className="mr-auto">
            Skip tour
          </Button>
          {step > 0 ? (
            <Button variant="outline" size="sm" onClick={() => setStep(step - 1)}>
              Back
            </Button>
          ) : (
            voice &&
            speechSupported() && (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  speak(`${s.title}. ${s.text}`, {
                    onStart: () => setSpeaking(true),
                    onEnd: () => setSpeaking(false),
                  })
                }
                title="Read this step again"
              >
                <RotateCcw /> Repeat
              </Button>
            )
          )}
          {last && tour.steps.length > 1 && (
            <Button variant="outline" size="sm" onClick={() => setStep(0)}>
              <RotateCcw /> Replay
            </Button>
          )}
          <Button size="sm" onClick={() => (last ? close() : setStep(step + 1))}>
            {last ? 'Finish' : 'Next'}
          </Button>
        </div>
        <label className="mt-3 flex cursor-pointer items-center gap-2 border-t border-border pt-3 text-xs text-muted-foreground">
          <input type="checkbox" className="size-3.5" checked={auto} onChange={toggleAuto} />
          Show a tour the first time I open each page
        </label>
      </section>
    </>
  );
}

/** Header button: replay this page's tour. */
export function TourButton() {
  return (
    <button
      type="button"
      data-tour="tour-button"
      onClick={() => window.dispatchEvent(new Event('tour:start'))}
      aria-label="Tour this page"
      title="Tour this page (with voice)"
      className="grid size-9 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      <Compass className="size-5" />
    </button>
  );
}
