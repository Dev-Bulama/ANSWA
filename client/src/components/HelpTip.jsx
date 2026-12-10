import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { HelpCircle } from 'lucide-react';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';

/**
 * Contextual help (Phase 11): a small "?" that opens a short explanation on click or focus, with an
 * optional link to the matching guide in Help. Keyboard and screen-reader friendly.
 */
export default function HelpTip({ text, guide, label = 'What is this?' }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const ref = useRef(null);
  const ctx = useWorkspace();
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => {
      if (e.type === 'keydown' ? e.key === 'Escape' : !ref.current?.contains(e.target))
        setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  return (
    <span ref={ref} className="relative inline-flex align-middle">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className="inline-grid size-5 place-items-center rounded-full text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
      >
        <HelpCircle className="size-3.5" aria-hidden />
      </button>
      {open && (
        <span
          id={id}
          role="tooltip"
          className="absolute left-1/2 top-6 z-30 w-64 -translate-x-1/2 rounded-lg border border-border bg-card p-3 text-left text-xs font-normal normal-case leading-relaxed text-card-foreground shadow-lg"
        >
          {text}
          {guide && ctx?.workspace && (
            <Link
              className="mt-2 block font-medium text-primary underline"
              to={wsPath(ctx.workspace, `help?guide=${guide}`)}
              onClick={() => setOpen(false)}
            >
              Read the step-by-step guide
            </Link>
          )}
        </span>
      )}
    </span>
  );
}
