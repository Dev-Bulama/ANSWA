import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';

/** Small accessible dropdown menu: click/Enter to open, Esc/outside click to close, arrow keys to move. */
/** mobileSheet: on phones, pin the panel to the viewport instead of the trigger. */
export function Menu({ trigger, children, align = 'end', className, label, mobileSheet = false }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => !ref.current?.contains(e.target) && setOpen(false);
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const items = [...ref.current.querySelectorAll('[role="menuitem"]')];
        const i = items.indexOf(document.activeElement);
        const next =
          e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
        items[next]?.focus();
        e.preventDefault();
      }
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div className="relative" ref={ref}>
      {trigger({
        open,
        toggle: () => setOpen((o) => !o),
        'aria-haspopup': 'menu',
        'aria-expanded': open,
      })}
      {open && (
        <div
          role="menu"
          aria-label={label}
          className={cn(
            'absolute z-50 mt-2 min-w-56 rounded-xl border border-border bg-card p-1.5 shadow-xl',
            align === 'end' ? 'right-0' : 'left-0',
            mobileSheet && 'max-sm:fixed max-sm:inset-x-3 max-sm:top-16 max-sm:mt-0 max-sm:w-auto',
            className,
          )}
          onClick={(e) => e.target.closest('[role="menuitem"]') && setOpen(false)}
        >
          {children}
        </div>
      )}
    </div>
  );
}

export function MenuItem({ className, as: Tag = 'button', ...props }) {
  return (
    <Tag
      role="menuitem"
      tabIndex={-1}
      className={cn(
        'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-foreground hover:bg-muted focus:bg-muted focus:outline-none [&_svg]:size-4 [&_svg]:text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}

export const MenuSeparator = () => <div className="my-1 h-px bg-border" role="separator" />;
export const MenuLabel = ({ children }) => (
  <div className="px-2.5 py-1.5 text-xs font-medium text-muted-foreground">{children}</div>
);
