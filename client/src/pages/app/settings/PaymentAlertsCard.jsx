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
import { Field, Input, Select, Switch } from '@/components/ui/form';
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
  const callBlocked = d && !d.calls.available;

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
              label="“Payment received” pop-up"
              hint="Every payment opens a pop-up with Dismiss and “I’ll attend to this customer”. Payments that came in while you were away pop up when you next open the dashboard. Off: a small notice instead."
              checked={s.popup !== false}
              disabled={!canManage}
              onChange={(v) => set({ popup: v })}
            />
            <Row
              label="Loud alarm in the dashboard"
              hint="Rings on every open dashboard of your team until someone takes the customer. Attempts and failures get a short chime."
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
                label="Phone calls when a customer pays"
                hint="Rings your team’s phones one after another, logged in or not, until someone presses 1 to take the customer. Nobody confirms? It goes round again, then texts you the details."
                checked={s.call && !callBlocked}
                disabled={!canManage || callBlocked}
                onChange={(v) => set({ call: v })}
              />
              {d && !d.calls.available && (
                <Alert variant="info">Phone calls aren’t available on this platform yet.</Alert>
              )}
              {d.calls.available && s.call && !d.calls.chain.length && (
                <Alert variant="warning" title="No one to call yet">
                  Each person adds and verifies their own number in{' '}
                  <Link
                    className="font-medium underline"
                    to={wsPath(workspace, 'settings/notifications')}
                  >
                    Settings → Notifications
                  </Link>{' '}
                  (“Ring my phone when a customer pays”).
                </Alert>
              )}
              {d.calls.available && d.calls.chain.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-sm font-medium">Who gets called, in order</p>
                  <ol className="space-y-1 text-sm" aria-label="Call order">
                    {d.calls.chain.map((c, i) => (
                      <li key={`${c.name}-${i}`} className="flex min-w-0 items-center gap-2">
                        <span className="grid size-5 shrink-0 place-items-center rounded-full bg-muted text-xs">
                          {i + 1}
                        </span>
                        <span className="truncate">
                          {c.name}
                          {c.me ? ' (you)' : ''}
                        </span>
                        <span className="shrink-0 text-muted-foreground tabular-nums">
                          {c.phone}
                        </span>
                      </li>
                    ))}
                  </ol>
                  <p className="text-xs text-muted-foreground">
                    Teammates join from{' '}
                    <Link className="underline" to={wsPath(workspace, 'settings/notifications')}>
                      Settings → Notifications
                    </Link>
                    .
                  </p>
                </div>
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
                  <Field
                    label="If nobody presses 1"
                    hint={`Pauses ${d.calls.retryMinutes} min between rounds; at most ${d.calls.maxCalls} calls per payment.`}
                  >
                    {(p) => (
                      <Select
                        {...p}
                        disabled={!canManage}
                        value={String(s.callRounds ?? 2)}
                        onChange={(e) => set({ callRounds: Number(e.target.value) })}
                      >
                        <option value="1">Ring everyone once</option>
                        <option value="2">Ring everyone twice</option>
                        <option value="3">Ring everyone three times</option>
                      </Select>
                    )}
                  </Field>
                  <div className="self-center sm:col-span-2">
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
