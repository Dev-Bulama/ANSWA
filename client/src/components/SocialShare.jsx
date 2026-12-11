import { shareTargets } from '@/lib/social';

const circle =
  'grid size-11 place-items-center rounded-full text-white shadow-sm transition-transform group-hover:scale-105';
const tile =
  'group flex w-full flex-col items-center gap-1.5 rounded-lg p-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60';

/**
 * Round, brand-coloured share buttons with each network's mark (WhatsApp, Facebook, X…).
 * With a `url` they are plain links. Without one, `onPick(href builder)` is called so the caller
 * can create the link first (e.g. a share link made on demand).
 * `leading` renders extra tiles first (e.g. the phone's own share sheet).
 */
export function SocialShare({ url, text, imageUrl, onPick, busy = false, leading = null }) {
  const targets = shareTargets(url || 'https://x', text, imageUrl || 'https://x');
  return (
    <ul className="grid grid-cols-4 gap-2 sm:grid-cols-7">
      {leading}
      {targets.map((s) => {
        const mark = (
          <>
            <span
              className={
                s.key === 'x' ? `${circle} bg-black dark:bg-white dark:text-black` : circle
              }
              style={s.key === 'x' ? undefined : { backgroundColor: s.color }}
            >
              <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden="true">
                <path d={s.path} />
              </svg>
            </span>
            <span className="max-w-full truncate">{s.label}</span>
          </>
        );
        return (
          <li key={s.key} className="min-w-0">
            {url ? (
              <a
                href={s.href}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Share on ${s.label}`}
                className={tile}
              >
                {mark}
              </a>
            ) : (
              <button
                type="button"
                disabled={busy}
                aria-label={`Share on ${s.label}`}
                className={tile}
                onClick={() => onPick?.(s.key)}
              >
                {mark}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** A tile in the same shape as the network buttons, for "Status" (phone share sheet) etc. */
export function ShareTile({ label, icon, onClick, busy = false, className = 'bg-primary' }) {
  return (
    <li className="min-w-0">
      <button type="button" disabled={busy} className={tile} onClick={onClick} aria-label={label}>
        <span className={`${circle} ${className}`}>{icon}</span>
        <span className="max-w-full truncate">{label}</span>
      </button>
    </li>
  );
}
