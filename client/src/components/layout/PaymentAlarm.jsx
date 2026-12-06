import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Banknote, Phone } from 'lucide-react';
import { getSocket } from '@/lib/socket';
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
    s.on('payment.alert', onAlert);
    return () => {
      s.off('payment.alert', onAlert);
    };
  }, [workspace.id, qc, navigate]);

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

  const dismiss = () => {
    stopRef.current?.();
    setQueue((q) => q.slice(1));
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
            Got it
          </Button>
          {current.link && (
            <Button
              onClick={() => {
                dismiss();
                navigate(current.link);
              }}
            >
              Attend to customer
            </Button>
          )}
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
          {queue.length > 1 && (
            <p className="text-xs text-muted-foreground">{queue.length - 1} more after this one</p>
          )}
        </div>
      </div>
    </Dialog>
  );
}
