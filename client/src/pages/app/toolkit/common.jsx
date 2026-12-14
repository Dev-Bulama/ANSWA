import { SectionTabs } from '@/components/SectionTabs';
import { Badge } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

export function ToolkitTabs() {
  return (
    <SectionTabs
      label="Website Toolkit"
      tabs={[
        ['toolkit', 'Websites', true],
        ['toolkit/monitors', 'Monitors'],
        ['toolkit/incidents', 'Incidents'],
        ['toolkit/status-pages', 'Status pages'],
        ['toolkit/visibility', 'AI visibility'],
      ]}
    />
  );
}

export const scoreTone = (s) =>
  s == null
    ? 'text-muted-foreground'
    : s >= 90
      ? 'text-success'
      : s >= 60
        ? 'text-warning'
        : 'text-danger';

/** A round score badge (0–100), with an optional letter grade. */
export function Score({ value, grade, label, size = 'md' }) {
  const r = 26;
  const c = 2 * Math.PI * r;
  const pct = value == null ? 0 : Math.max(0, Math.min(100, value)) / 100;
  const big = size === 'lg';
  return (
    <div className="flex flex-col items-center gap-1">
      <div
        className={cn('relative', big ? 'size-24' : 'size-16')}
        role="img"
        aria-label={`${label ?? 'Score'}: ${value ?? 'not scanned yet'}${grade ? `, grade ${grade}` : ''}`}
      >
        <svg viewBox="0 0 64 64" className="size-full -rotate-90">
          <circle cx="32" cy="32" r={r} fill="none" strokeWidth="6" className="stroke-muted" />
          <circle
            cx="32"
            cy="32"
            r={r}
            fill="none"
            strokeWidth="6"
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={c * (1 - pct)}
            className={cn('transition-all', scoreTone(value).replace('text-', 'stroke-'))}
          />
        </svg>
        <span
          className={cn(
            'absolute inset-0 grid place-items-center font-semibold tabular-nums',
            big ? 'text-2xl' : 'text-base',
            scoreTone(value),
          )}
        >
          {grade ?? value ?? '–'}
        </span>
      </div>
      {label && <span className="text-xs text-muted-foreground">{label}</span>}
    </div>
  );
}

const SEV = {
  critical: ['danger', 'Critical'],
  high: ['danger', 'High'],
  medium: ['warning', 'Medium'],
  low: ['secondary', 'Low'],
  info: ['outline', 'Info'],
  pass: ['success', 'Passed'],
};
export function Severity({ value }) {
  const [variant, text] = SEV[value] ?? ['secondary', value];
  return (
    <Badge variant={variant} className="w-[4.25rem] shrink-0 justify-center">
      {text}
    </Badge>
  );
}

export const STATE = {
  up: ['success', 'Up'],
  down: ['danger', 'Down'],
  pending: ['secondary', 'Checking…'],
  paused: ['outline', 'Paused'],
};
export function MonitorState({ state }) {
  const [variant, text] = STATE[state] ?? ['secondary', state];
  return <Badge variant={variant}>{text}</Badge>;
}

export const TYPE_LABEL = {
  http: 'Website up',
  keyword: 'Word on page',
  ssl: 'SSL certificate',
  domain: 'Domain expiry',
  widget: 'Chat widget',
};

export const pct = (v) => (v == null ? '–' : `${v.toFixed(v >= 99.995 || v === 0 ? 0 : 2)}%`);

export const busy = (x) => x && ['queued', 'running'].includes(x.status);
