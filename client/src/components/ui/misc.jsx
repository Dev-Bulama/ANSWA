import { cva } from 'class-variance-authority';
import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react';
import { cn, initials } from '@/lib/utils';
import { Button } from './button';

export const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap',
  {
    variants: {
      variant: {
        default: 'bg-primary/10 text-primary',
        secondary: 'bg-muted text-muted-foreground',
        success: 'bg-success/12 text-success',
        warning: 'bg-warning/15 text-warning',
        danger: 'bg-danger/12 text-danger',
        outline: 'border border-border text-muted-foreground',
      },
    },
    defaultVariants: { variant: 'default' },
  },
);

export function Badge({ className, variant, ...props }) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export function Skeleton({ className }) {
  return <div className={cn('skeleton rounded-md', className)} aria-hidden />;
}

export function Avatar({ name, src, className }) {
  return src ? (
    <img src={src} alt="" className={cn('h-8 w-8 rounded-full object-cover', className)} />
  ) : (
    <span
      className={cn(
        'grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary/12 text-xs font-semibold text-primary',
        className,
      )}
      aria-hidden
    >
      {initials(name)}
    </span>
  );
}

const ALERT_ICONS = { info: Info, success: CheckCircle2, warning: AlertTriangle, danger: XCircle };
export function Alert({ variant = 'info', title, children, className, action }) {
  const Icon = ALERT_ICONS[variant];
  const tone = {
    info: 'border-primary/25 bg-primary/5 text-foreground [&_svg]:text-primary',
    success: 'border-success/30 bg-success/8 [&_svg]:text-success',
    warning: 'border-warning/30 bg-warning/10 [&_svg]:text-warning',
    danger: 'border-danger/30 bg-danger/8 [&_svg]:text-danger',
  }[variant];
  return (
    <div
      role={variant === 'danger' ? 'alert' : 'status'}
      className={cn('flex flex-wrap gap-3 rounded-lg border p-3.5 text-sm', tone, className)}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      {/* Text keeps a readable width; on narrow screens the button drops below it. */}
      <div className="min-w-0 flex-1 basis-56">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className="text-muted-foreground">{children}</div>}
      </div>
      {action && <div className="ml-7 shrink-0 self-start sm:ml-0">{action}</div>}
    </div>
  );
}

export function EmptyState({ icon: Icon, title, description, action, className }) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center rounded-xl border border-dashed border-border px-6 py-12 text-center',
        className,
      )}
    >
      {Icon && (
        <span className="grid h-12 w-12 place-items-center rounded-full bg-primary/10 text-primary">
          <Icon className="size-6" aria-hidden />
        </span>
      )}
      <h3 className="mt-4 font-semibold">{title}</h3>
      {description && <p className="mt-1 max-w-sm text-sm text-muted-foreground">{description}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry }) {
  return (
    <Alert
      variant="danger"
      title="Couldn’t load this"
      action={
        onRetry && (
          <Button size="sm" variant="outline" onClick={onRetry}>
            Try again
          </Button>
        )
      }
    >
      {error?.message ?? 'Something went wrong.'}
    </Alert>
  );
}

export function PageHeader({ title, description, actions, className }) {
  return (
    <div
      className={cn(
        'mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between',
        className,
      )}
    >
      <div className="min-w-0">
        <h1 data-tour="title" className="text-2xl font-semibold tracking-tight">
          {title}
        </h1>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && (
        <div data-tour="actions" className="flex flex-wrap gap-2">
          {actions}
        </div>
      )}
    </div>
  );
}

export function Stat({ label, value, hint, icon: Icon, className }) {
  return (
    <div className={cn('rounded-xl border border-border bg-card p-4', className)}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{label}</p>
        {Icon && <Icon className="size-4 text-muted-foreground" aria-hidden />}
      </div>
      <p className="mt-2 text-2xl font-semibold tracking-tight">{value}</p>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
