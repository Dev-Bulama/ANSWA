import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Banknote, Phone } from 'lucide-react';
import { api } from '@/lib/api';
import { getSocket } from '@/lib/socket';
import { useMe } from '@/hooks/useSession';
import { cn } from '@/lib/utils';
import { chime, startAlarm, unlockAudio } from '@/lib/alarm';
import { Dialog } from '@/components/ui/dialog';
import { Button, buttonVariants } from '@/components/ui/button';

/**
 * Payment alerts in the dashboard (D-087). Money received: a loud repeating alarm and a dialog that
 * stays until someone acknowledges it. Payment started or failed: a short chime and a toast.
 */
export function PaymentAlarm({ workspace }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [queue, setQueue] = useState([]);
  const [busy, setBusy] = useState(false);
  const { data: me } = useMe();
  const myId = me?.user?.id;
  const stopRef = useRef(null);
  const current = queue[0] ?? null;

  // Browsers only play sound after an interaction: unlock on the first click or key press.
  useEffect(() => {
    const unlock = () => unlockAudio();
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  // Payments that came in while the dashboard was closed pop up when it opens (D-175).
  useEffect(() => {
    let live = true;
    api
      .get(`/w/${workspace.id}/payments/missed`)
      .then((r) => {
        if (!live || !r?.payments?.length) return;
        setQueue((q) => [...q, ...r.payments.filter((p) => !q.some((x) => x.id === p.id))]);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [workspace.id]);

  useEffect(() => {
    const s = getSocket();
    const onAlert = (a) => {
      qc.invalidateQueries({ queryKey: ['orders', workspace.id] });
      if (a.loud) {
        setQueue((q) => (q.some((x) => x.id === a.id) ? q : [...q, a]));
        return;
      }
      if (a.sound) chime();
      toast(a.title, {
        description: a.body,
        action: a.link ? { label: 'View', onClick: () => navigate(a.link) } : undefined,
      });
    };
    // Someone on the team is attending (dashboard or "press 1" on the call): stop ringing here.
    const onAttended = (a) => {
      setQueue((q) => {
        const hit = q.find((x) => x.id === a.id);
        if (hit && a.byId !== myId) toast.success(`${a.by} is attending to ${hit.customer}`);
        return q.filter((x) => x.id !== a.id);
      });
    };
    s.on('payment.alert', onAlert);
    s.on('payment.attended', onAttended);
    return () => {
      s.off('payment.alert', onAlert);
      s.off('payment.attended', onAttended);
    };
  }, [workspace.id, qc, navigate, myId]);

  // Ring while a "money received" alert is open.
  const currentId = current?.id;
  const currentSound = current?.sound;
  const currentTitle = current?.title;
  useEffect(() => {
    if (!currentId) return undefined;
    const stop = currentSound ? startAlarm({ title: currentTitle }) : () => {};
    stopRef.current = stop;
    return () => {
      stop();
    };
  }, [currentId, currentSound, currentTitle]);

  // Hidden for me only; teammates still see it until someone attends.
  const dismiss = () => {
    const a = current;
    stopRef.current?.();
    setQueue((q) => q.slice(1));
    if (a && !a.test) api.post(`/w/${workspace.id}/payments/${a.id}/dismiss`).catch(() => {});
  };
  // Claim the customer: everyone else's alarm stops and no more calls go out.
  const attend = async () => {
    const a = current;
    stopRef.current?.();
    setBusy(true);
    try {
      if (!a.test) {
        const r = await api.post(`/w/${workspace.id}/payments/${a.id}/attend`);
        if (!r.mine) toast.message(`${r.by} is already attending to ${a.customer}`);
      }
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
      setQueue((q) => q.filter((x) => x.id !== a.id));
      if (a.link) navigate(a.link);
    }
  };

  if (!current) return null;
  const tel = current.customerPhone ? `tel:${current.customerPhone.replace(/[^\d+]/g, '')}` : null;
  return (
    <Dialog
      open
      onClose={dismiss}
      size="sm"
      title={current.test ? 'Payment received (test)' : 'Payment received'}
      footer={
        <>
          <Button variant="outline" onClick={dismiss}>
            Dismiss
          </Button>
          <Button onClick={attend} loading={busy}>
            I’ll attend to this customer
          </Button>
        </>
      }
    >
      <div className="flex items-start gap-4" data-testid="payment-alarm">
        <span className="grid size-12 shrink-0 animate-pulse place-items-center rounded-full bg-success/15 text-success">
          <Banknote className="size-6" aria-hidden />
        </span>
        <div className="min-w-0 space-y-1">
          <p className="text-2xl font-semibold tabular-nums">{current.amount}</p>
          <p className="text-sm">
            <span className="font-medium">{current.customer}</span> paid for {current.what}.
          </p>
          {tel && (
            <a href={tel} className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), '-ml-3')}>
              <Phone aria-hidden /> {current.customerPhone}
            </a>
          )}
          <p className="text-xs text-muted-foreground">
            The first person to attend stops the alarm and the phone calls for everyone.
          </p>
          {current.missed && (
            <p className="text-xs text-muted-foreground">
              This came in while you were away and nobody has attended to it yet.
            </p>
          )}
          {queue.length > 1 && (
            <p className="text-xs text-muted-foreground">{queue.length - 1} more after this one</p>
          )}
        </div>
      </div>
    </Dialog>
  );
}
