import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { PhoneIncoming } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Switch } from '@/components/ui/form';
import { Alert, Badge, Skeleton } from '@/components/ui/misc';

/**
 * Each team member: "ring my phone when a customer pays" (D-088). Calls go round the people who
 * turned this on, owner first, until someone presses 1.
 */
export default function MyPaymentCallsCard() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const key = ['payment-alerts', workspace.id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/payments/alerts`),
  });
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(null);
  const [errors, setErrors] = useState({});
  const refresh = () => {
    qc.invalidateQueries({ queryKey: key });
    qc.invalidateQueries({ queryKey: ['billing-alerts', workspace.id] });
  };

  const send = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/billing/alerts/phone`, { phone }),
    onSuccess: (r) => {
      setErrors({});
      setSent(r);
      if (r.demoCode) setCode(r.demoCode);
      toast.success(`Code sent to ${r.phone}`);
    },
    onError: (e) => (e.fields?.phone ? setErrors(e.fields) : toast.error(e.message)),
  });
  const verify = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/billing/alerts/phone/verify`, { code }),
    onSuccess: () => {
      setSent(null);
      setCode('');
      setPhone('');
      refresh();
      toast.success('Phone number verified');
    },
    onError: (e) => (e.fields?.code ? setErrors(e.fields) : toast.error(e.message)),
  });
  const toggle = useMutation({
    mutationFn: (calls) => api.put(`/w/${workspace.id}/payments/alerts/me`, { calls }),
    onSuccess: (r) => qc.setQueryData(key, r),
    onError: (e) => toast.error(e.message),
  });

  const d = q.data;
  if (d && !d.me?.canBeCalled) return null;
  const off = d && (!d.calls.available || !d.settings.call);
  return (
    <Card>
      <CardHeader className="flex-row items-start gap-4 space-y-0">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
          <PhoneIncoming className="size-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <CardTitle>Ring my phone when a customer pays</CardTitle>
          <CardDescription>
            Even when you’re logged out or busy with something else. The assistant tells you who
            paid and for what; press 1 to take the customer, or it rings the next person on your
            team.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {!d ? (
          <Skeleton className="h-24" />
        ) : (
          <>
            {off && (
              <Alert variant="info">
                {d.calls.available
                  ? 'Payment calls are off for this business. The owner can turn them on in Settings → Payments.'
                  : 'Phone calls aren’t available on this platform yet.'}
              </Alert>
            )}
            {d.me.isOwner ? (
              <p className="text-sm text-muted-foreground">
                {d.me.verified
                  ? `Uses your number ${d.me.phone} (from “Billing alerts on your phone” below).`
                  : 'First add and verify your number in “Billing alerts on your phone” below.'}
              </p>
            ) : d.me.verified && !sent ? (
              <div className="flex flex-wrap items-center gap-3">
                <span className="font-medium tabular-nums">{d.me.phone}</span>
                <Badge variant="success">Verified</Badge>
                <Button variant="ghost" size="sm" onClick={() => setSent({ change: true })}>
                  Change
                </Button>
              </div>
            ) : !sent?.phone ? (
              <form
                className="flex flex-wrap items-end gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  send.mutate();
                }}
              >
                <Field
                  label="Your mobile number"
                  error={errors.phone}
                  className="min-w-0 flex-1 basis-56"
                >
                  {(p) => (
                    <Input
                      {...p}
                      type="tel"
                      autoComplete="tel"
                      placeholder="+234 803 555 0100"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                    />
                  )}
                </Field>
                <Button type="submit" loading={send.isPending} disabled={phone.trim().length < 6}>
                  Send code
                </Button>
              </form>
            ) : (
              <form
                className="flex flex-wrap items-end gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  verify.mutate();
                }}
              >
                <Field
                  label={`Code sent to ${sent.phone}`}
                  error={errors.code}
                  className="min-w-0 flex-1 basis-40"
                >
                  {(p) => (
                    <Input
                      {...p}
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={code}
                      onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                    />
                  )}
                </Field>
                <Button type="submit" loading={verify.isPending} disabled={code.length !== 6}>
                  Verify
                </Button>
              </form>
            )}
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-medium">Call me about payments</p>
                <p className="text-sm text-muted-foreground">
                  {d.calls.chain.length
                    ? `Order of calls now: ${d.calls.chain.map((c) => (c.me ? 'you' : c.name)).join(' → ')}.`
                    : 'No one on your team gets payment calls yet.'}
                </p>
              </div>
              <Switch
                label="Call me about payments"
                checked={Boolean(d.me.calls && d.me.verified)}
                disabled={!d.me.verified || toggle.isPending}
                onChange={(v) => toggle.mutate(v)}
              />
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
