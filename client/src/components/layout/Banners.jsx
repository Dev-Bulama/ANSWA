import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Link } from 'react-router-dom';
import { Ban, Clock, Eye, FlaskConical, MailWarning } from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useBootstrap, useMe } from '@/hooks/useSession';
import { Button } from '@/components/ui/button';
import { useWorkspace } from '@/hooks/useWorkspace';

export function ImpersonationBanner() {
  const { data } = useMe();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  if (!data?.impersonator) return null;
  const stop = async () => {
    setBusy(true);
    try {
      const r = await api.post('/auth/stop-impersonating');
      qc.clear();
      window.location.assign(r.returnTo ?? '/app/admin');
    } catch {
      setBusy(false);
    }
  };
  return (
    <div
      className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-amber-500 px-4 py-2 text-sm font-medium text-amber-950"
      role="status"
    >
      <Eye className="size-4" aria-hidden />
      <span>
        You are viewing as <strong>{data.user.name}</strong> ({data.user.email}). Signed in as{' '}
        {data.impersonator.email}.
      </span>
      <Button
        size="sm"
        variant="outline"
        className="h-7 border-amber-900/30 bg-amber-50 text-amber-950 hover:bg-amber-100"
        onClick={stop}
        loading={busy}
      >
        Stop impersonating
      </Button>
    </div>
  );
}

export function VerifyEmailBanner() {
  const { data } = useMe();
  const [sent, setSent] = useState(false);
  if (!data?.user || data.user.emailVerified || data.impersonator) return null;
  const resend = async () => {
    try {
      await api.post('/auth/verify-email/resend');
      setSent(true);
      toast.success(
        `Sent to ${data.user.email}. It can take a few minutes. If it’s not in your inbox, check Spam or Promotions and mark it “Not spam”.`,
        { duration: 10000 },
      );
    } catch (e) {
      toast.error(e.message);
    }
  };
  return (
    <div
      className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-border bg-primary/8 px-4 py-2 text-sm"
      role="status"
    >
      <MailWarning className="size-4 text-primary" aria-hidden />
      <span>
        Please confirm your email address ({data.user.email}) to keep your account secure.
      </span>
      <Button size="sm" variant="link" className="h-auto p-0" onClick={resend} disabled={sent}>
        {sent ? 'Sent. Check your inbox' : 'Resend email'}
      </Button>
    </div>
  );
}

/** Accounts that never set up are deleted after a while (D-224): say when, and link to the setup. */
export function SetupDeadlineBanner() {
  const { data } = useMe();
  const ctx = useWorkspace();
  const d = data?.deletion;
  if (!d) return null;
  const urgent = d.daysLeft <= 7;
  const date = new Date(d.deleteOn).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'long',
  });
  const ws = ctx?.workspace ?? data?.workspaces?.[0];
  const to = ws ? `/app/w/${ws.id}/onboarding` : '/app';
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b px-4 py-2 text-sm',
        urgent ? 'border-danger/30 bg-danger/10' : 'border-border bg-warning/10',
      )}
      role={urgent ? 'alert' : 'status'}
    >
      <Clock
        className={cn('size-4 shrink-0', urgent ? 'text-danger' : 'text-warning')}
        aria-hidden
      />
      <span className="min-w-0">
        {urgent ? (
          <b>
            Your account will be deleted in {d.daysLeft} day{d.daysLeft === 1 ? '' : 's'} ({date}).
          </b>
        ) : (
          <b>Finish setting up your assistant.</b>
        )}{' '}
        Accounts that aren’t set up by {date} are deleted. It takes about 5 minutes.
      </span>
      <Link to={to} className="font-medium text-primary underline">
        Set up now
      </Link>
    </div>
  );
}

/** A suspended business can look but not change anything (D-203). */
export function SuspendedBanner() {
  const ctx = useWorkspace();
  const { data } = useBootstrap();
  const ws = ctx?.workspace;
  if (!ws || ws.status !== 'suspended') return null;
  const email = data?.branding?.supportEmail;
  return (
    <div
      className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-danger/30 bg-danger/10 px-4 py-2 text-sm"
      role="alert"
    >
      <Ban className="size-4 shrink-0 text-danger" aria-hidden />
      <span className="min-w-0">
        <b>This business account is suspended.</b> You can view it, but changes, chats and public
        pages are paused.{ws.suspensionReason ? ` Reason: ${ws.suspensionReason}` : ''}
      </span>
      {email && (
        <a className="font-medium text-danger underline" href={`mailto:${email}`}>
          Contact {email}
        </a>
      )}
    </div>
  );
}

export function DemoBadge({ className }) {
  const { data } = useBootstrap();
  if (!data?.demo?.active) return null;
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-400/50 bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800 dark:bg-amber-500/15 dark:text-amber-300',
        className,
      )}
      title={`Demo Mode: mock providers are answering for ${data.demo.mocks.join(', ') || 'all integrations'}. Add real API keys in Admin → Settings.`}
    >
      <FlaskConical className="size-3" aria-hidden /> Demo Mode
    </span>
  );
}

export function MaintenanceBanner() {
  const { data } = useBootstrap();
  if (!data?.maintenance?.enabled) return null;
  return (
    <div className="bg-danger px-4 py-2 text-center text-sm font-medium text-white" role="status">
      {data.maintenance.message}
    </div>
  );
}
