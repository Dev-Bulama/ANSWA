import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { BellRing } from 'lucide-react';
import { api } from '@/lib/api';
import { setSoundMuted, soundMuted, unlockAudio } from '@/lib/alarm';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Switch } from '@/components/ui/form';
import { Alert, Badge, Skeleton } from '@/components/ui/misc';

const pad = (h) => `${String(h).padStart(2, '0')}:00`;

function Row({ label, hint, checked, onChange, disabled }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <p className="text-sm font-medium">{label}</p>
        {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
      </div>
      <Switch label={label} checked={checked} onChange={onChange} disabled={disabled} />
    </div>
  );
}

/** Payment alerts (D-087): email, the dashboard alarm and a call to the owner when a customer pays. */
export default function PaymentAlertsCard({ canManage }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const key = ['payment-alerts', workspace.id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/payments/alerts`),
  });
  const [muted, setMuted] = useState(soundMuted());
  const [minAmount, setMinAmount] = useState(null);
  const save = useMutation({
    mutationFn: (patch) => api.put(`/w/${workspace.id}/payments/alerts`, patch),
    onSuccess: (r) => qc.setQueryData(key, r),
    onError: (e) => toast.error(e.message),
  });
  const test = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/payments/alerts/test`),
    onSuccess: (r) => {
      const parts = [
        r.email ? `email sent to ${r.email} ${r.email === 1 ? 'person' : 'people'}` : null,
        r.call?.status ? 'calling your phone' : null,
      ].filter(Boolean);
      toast.success(`Test alert sent${parts.length ? `: ${parts.join(', ')}` : ''}`);
    },
    onError: (e) => toast.error(e.message),
  });

  const d = q.data;
  const s = d?.settings;
  const set = (patch) => save.mutate(patch);
  const major = (minor) => (Number(minor) || 0) / 100;
  const callBlocked = d && (!d.calls.available || !d.calls.ownerPhone);

  return (
    <Card>
      <CardHeader className="flex-row items-start gap-4 space-y-0">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
          <BellRing className="size-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <CardTitle>Payment alerts</CardTitle>
          <CardDescription>
            Know the moment a customer pays, so you can attend to them while they’re still with you.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        {!d ? (
          <Skeleton className="h-48" />
        ) : (
          <>
            <Row
              label="Email me every payment"
              hint="The amount, what it’s for, the customer’s details and the reference."
              checked={s.email}
              disabled={!canManage}
              onChange={(v) => set({ email: v })}
            />
            <Row
              label="Email me payment attempts and failures"
              hint="When a customer opens a payment page, and when a payment is declined."
              checked={s.emailAttempts}
              disabled={!canManage}
              onChange={(v) => set({ emailAttempts: v })}
            />
            <Row
              label="Loud alarm in the dashboard"
              hint="Rings on every open dashboard of your team until someone clicks “Got it”. Attempts and failures get a short chime."
              checked={s.sound}
              disabled={!canManage}
              onChange={(v) => set({ sound: v })}
            />
            {s.sound && (
              <div className="ml-4 border-l border-border pl-4">
                <Row
                  label="Sound on this device"
                  hint="Mute just this browser (for example a shared computer)."
                  checked={!muted}
                  onChange={(v) => {
                    setSoundMuted(!v);
                    setMuted(!v);
                    if (v) unlockAudio();
                  }}
                />
              </div>
            )}
            <div className="space-y-3 rounded-xl border border-border p-4">
              <Row
                label="Call my phone when a customer pays"
                hint={
                  d.calls.ownerPhone
                    ? `Your AI assistant calls ${d.calls.ownerPhone}, tells you who paid, how much and for what, and can text you the customer’s number.`
                    : 'Your AI assistant rings you, tells you who paid, how much and for what, and can text you the customer’s number.'
                }
                checked={s.call && !callBlocked}
                disabled={!canManage || callBlocked}
                onChange={(v) => set({ call: v })}
              />
              {d && !d.calls.available && (
                <Alert variant="info">Phone calls aren’t available on this platform yet.</Alert>
              )}
              {d.calls.available && !d.calls.ownerPhone && (
                <Alert variant="warning" title="Verify your phone number first">
                  Add and verify your mobile number in{' '}
                  <Link
                    className="font-medium underline"
                    to={wsPath(workspace, 'settings/notifications')}
                  >
                    Settings → Notifications
                  </Link>
                  .
                </Alert>
              )}
              {s.call && !callBlocked && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field
                    label="Only for payments of at least"
                    hint={`In ${d.currency}. 0 calls for every payment.`}
                  >
                    {(p) => (
                      <Input
                        {...p}
                        type="number"
                        min={0}
                        inputMode="decimal"
                        disabled={!canManage}
                        value={minAmount ?? major(s.callMinAmount)}
                        onChange={(e) => setMinAmount(e.target.value)}
                        onBlur={() => {
                          if (minAmount === null) return;
                          const minor = Math.max(0, Math.round(Number(minAmount || 0) * 100));
                          setMinAmount(null);
                          if (minor !== Number(s.callMinAmount)) set({ callMinAmount: minor });
                        }}
                      />
                    )}
                  </Field>
                  <div className="self-center">
                    <Row
                      label="Not at night"
                      hint={`No calls between ${pad(d.calls.quietStart)} and ${pad(d.calls.quietEnd)}.`}
                      checked={s.callQuietHours}
                      disabled={!canManage}
                      onChange={(v) => set({ callQuietHours: v })}
                    />
                  </div>
                </div>
              )}
              {d.calls.demo && s.call && !callBlocked && (
                <p className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Badge variant="secondary">Demo</Badge> Calls are simulated until the platform’s
                  phone line is set up.
                </p>
              )}
            </div>
            {canManage && (
              <Button
                variant="outline"
                onClick={() => {
                  unlockAudio();
                  test.mutate();
                }}
                loading={test.isPending}
              >
                Send a test alert
              </Button>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
