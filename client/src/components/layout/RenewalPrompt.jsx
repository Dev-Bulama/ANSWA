// D-209: renewal reminders on sign-in, and the pay/upgrade screen while a renewal is unpaid.
import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlarmClock, CreditCard, Lock, LogOut } from 'lucide-react';
import { api } from '@/lib/api';
import { disconnectSocket } from '@/lib/socket';
import { Dialog } from '@/components/ui/dialog';
import { Button, buttonVariants } from '@/components/ui/button';

const day = (d) =>
  new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
const inDays = (n) => (n <= 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`);
const today = () => new Date().toISOString().slice(0, 10);

export function RenewalPrompt({ workspace }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const key = ['billing-status', workspace.id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/billing/status`),
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: true,
  });
  const [busy, setBusy] = useState(false);
  const status = q.data?.status;
  const canManage = q.data?.canManage;
  const seenKey = status ? `renewal-seen:${workspace.id}:${status.state}:${status.date}` : '';
  const [hidden, setHidden] = useState(false);
  const seenToday = seenKey && localStorage.getItem(seenKey) === today();

  const renew = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/w/${workspace.id}/billing/renew-now`);
      if (r.payUrl) window.location.assign(r.payUrl);
      else {
        toast.success('Renewed');
        qc.invalidateQueries({ queryKey: key });
      }
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  const signOut = async () => {
    await api.post('/auth/logout').catch(() => {});
    disconnectSocket();
    qc.clear();
    navigate('/app/login');
  };
  const later = () => {
    localStorage.setItem(seenKey, today());
    setHidden(true);
  };
  const free = async () => {
    setBusy(true);
    try {
      await api.post(`/w/${workspace.id}/billing/continue-free`);
      toast.success('You’re on the Free plan now.');
      qc.invalidateQueries();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (!status || status.state === 'ok') return null;
  const plans = `/app/w/${workspace.id}/billing/plans`;

  if (status.state === 'expired') {
    // The billing pages stay open so they can pay or pick another plan.
    if (pathname.includes(`/w/${workspace.id}/billing`)) return null;
    return (
      <div
        className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto bg-background/95 p-4 backdrop-blur-sm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="renewal-expired-title"
      >
        <div className="w-full max-w-md space-y-4 rounded-2xl border border-border bg-card p-6 text-center shadow-xl">
          <span className="mx-auto grid size-12 place-items-center rounded-full bg-danger/10 text-danger">
            <Lock className="size-6" />
          </span>
          <h2 id="renewal-expired-title" className="text-lg font-semibold">
            Your {status.plan} plan has expired
          </h2>
          <p className="text-sm text-muted-foreground">
            {status.paused
              ? 'Your paid features are paused until the renewal is paid. Your assistant keeps answering customers with the Free plan’s limits.'
              : 'Your renewal hasn’t been paid yet.'}
            {status.graceUntil &&
              ` If it isn’t paid by ${day(status.graceUntil)}, ${workspace.name} moves to the Free plan.`}
          </p>
          {status.transferClaimed && (
            <p className="rounded-lg bg-muted p-3 text-sm">
              We’ve received your bank transfer details and are checking them. This screen goes away
              once it’s confirmed.
            </p>
          )}
          {canManage ? (
            <div className="grid gap-2">
              {status.payUrl && (
                <a className={buttonVariants({ size: 'lg' })} href={status.payUrl}>
                  <CreditCard /> Pay {status.total} and renew
                </a>
              )}
              <Link className={buttonVariants({ variant: 'outline' })} to={plans}>
                Upgrade or change plan
              </Link>
              {status.freeOption && (
                <Button variant="ghost" onClick={free} loading={busy}>
                  Continue on the Free plan
                </Button>
              )}
            </div>
          ) : (
            <p className="text-sm font-medium">
              Ask the account owner to renew the plan. Everything comes back as soon as it’s paid.
            </p>
          )}
          <div className="flex items-center justify-center gap-4 text-xs text-muted-foreground">
            <button type="button" className="underline" onClick={() => navigate('/app')}>
              Switch business
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1 underline"
              onClick={signOut}
            >
              <LogOut className="size-3" /> Sign out
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (hidden || seenToday || !canManage) return null;
  const trial = status.state === 'trial_ending';
  return (
    <Dialog
      open
      onClose={later}
      title={
        trial
          ? `Your free trial ends ${inDays(status.daysLeft)}`
          : `${status.plan} renews ${inDays(status.daysLeft)}`
      }
      footer={
        <>
          <Button variant="ghost" onClick={later}>
            Remind me later
          </Button>
          {trial ? (
            <Link className={buttonVariants()} to={plans} onClick={later}>
              Choose a plan
            </Link>
          ) : status.card ? (
            <Link
              className={buttonVariants()}
              to={`/app/w/${workspace.id}/billing`}
              onClick={later}
            >
              Manage billing
            </Link>
          ) : (
            <Button onClick={renew} loading={busy}>
              Renew now ({status.total})
            </Button>
          )}
        </>
      }
    >
      <div className="flex items-start gap-3 text-sm">
        <AlarmClock className="mt-0.5 size-5 shrink-0 text-primary" />
        <p>
          {trial
            ? `Your ${status.plan} trial ends on ${day(status.date)}. Choose a plan to keep its features, or you’ll move to the Free plan.`
            : status.card
              ? `${status.plan} renews on ${day(status.date)} for ${status.total}. We’ll charge ${status.card} automatically.`
              : `${status.plan} renews on ${day(status.date)} for ${status.total}. Pay now so nothing pauses. Your new month starts from the renewal date, so you lose no days.`}
        </p>
      </div>
    </Dialog>
  );
}
