import { shareTargets } from '@/lib/social';

/** Round, brand-coloured share buttons with each network's mark (WhatsApp, Facebook, X…). */
export function SocialShare({ url, text, imageUrl }) {
  return (
    <ul className="grid grid-cols-3 gap-3 sm:grid-cols-6">
      {shareTargets(url, text, imageUrl).map((s) => (
        <li key={s.key} className="min-w-0">
          <a
            href={s.href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Share on ${s.label}`}
            className="group flex flex-col items-center gap-1.5 rounded-lg p-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span
              className={
                s.key === 'x'
                  ? 'grid size-11 place-items-center rounded-full bg-black text-white shadow-sm transition-transform group-hover:scale-105 dark:bg-white dark:text-black'
                  : 'grid size-11 place-items-center rounded-full text-white shadow-sm transition-transform group-hover:scale-105'
              }
              style={s.key === 'x' ? undefined : { backgroundColor: s.color }}
            >
              <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden="true">
                <path d={s.path} />
              </svg>
            </span>
            <span className="truncate">{s.label}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}
