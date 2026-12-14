import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { PhoneCall } from 'lucide-react';
import { api } from '@/lib/api';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Switch } from '@/components/ui/form';
import { Alert, Badge, Skeleton } from '@/components/ui/misc';

const SWITCHES = [
  [
    'whatsapp',
    'WhatsApp messages',
    'Reminders before a trial ends or a plan renews, and payment problems.',
  ],
  ['sms', 'Text messages (SMS)', 'Used when WhatsApp isn’t available.'],
  [
    'calls',
    'AI phone calls for urgent problems',
    'When a payment fails, the day before your plan would move to Free, and on your trial’s last day. At most 2 calls per problem, never at night. Say “stop calling” on a call to turn this off.',
  ],
  // Owner alerts (D-131): each kind of call has its own switch. Texts come first either way.
  [
    'usageCalls',
    'Call me when an allowance runs out',
    'You get a text at 90% and when it’s used up. If it’s still used up 2 hours later, we call once.',
    'calls',
  ],
  [
    'connectionCalls',
    'Call me when a connection breaks',
    'Your own AI key, WhatsApp connection or Voicebip account stops working: a text first, then one call if it’s still broken 2 hours later.',
    'calls',
  ],
  [
    'waitingCalls',
    'Call me when a customer is left waiting',
    'A customer asked for a person and nobody replied within 10 minutes during your opening hours. The call reads you their question.',
    'calls',
  ],
];

/** Billing alerts on the owner's verified phone (D-079). */
export default function BillingAlertsCard({ workspaceId }) {
  const qc = useQueryClient();
  const key = ['billing-alerts', workspaceId];
  const q = useQuery({ queryKey: key, queryFn: () => api.get(`/w/${workspaceId}/billing/alerts`) });
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(null);
  const [errors, setErrors] = useState({});
  const set = (data) => {
    qc.setQueryData(key, data);
    // The same phone number is used for payment calls (D-088).
    qc.invalidateQueries({ queryKey: ['payment-alerts', workspaceId] });
  };

  const send = useMutation({
    mutationFn: () => api.post(`/w/${workspaceId}/billing/alerts/phone`, { phone }),
    onSuccess: (r) => {
      setErrors({});
      setSent(r);
      if (r.demoCode) setCode(r.demoCode);
      toast.success(`Code sent to ${r.phone}`);
    },
    onError: (e) => (e.fields?.phone ? setErrors(e.fields) : toast.error(e.message)),
  });
  const verify = useMutation({
    mutationFn: () => api.post(`/w/${workspaceId}/billing/alerts/phone/verify`, { code }),
    onSuccess: (r) => {
      set(r);
      setSent(null);
      setCode('');
      setPhone('');
      toast.success('Phone number verified');
    },
    onError: (e) => (e.fields?.code ? setErrors(e.fields) : toast.error(e.message)),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/w/${workspaceId}/billing/alerts/phone`),
    onSuccess: set,
  });
  const toggle = useMutation({
    mutationFn: (body) => api.put(`/w/${workspaceId}/billing/alerts`, body),
    onSuccess: set,
    onError: (e) => toast.error(e.message),
  });

  if (q.data && !q.data.isOwner) return null;
  const d = q.data;
  return (
    <Card>
      <CardHeader className="flex-row items-start gap-4">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
          <PhoneCall className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <CardTitle>Billing alerts on your phone</CardTitle>
          <CardDescription>
            So you never lose your plan by accident. We only use this number for your account’s
            billing, never for marketing.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        {!d ? (
          <Skeleton className="h-40" />
        ) : (
          <>
            {d.verified && !sent ? (
              <div className="flex flex-wrap items-center gap-3">
                <span className="font-medium tabular-nums">{d.phone}</span>
                <Badge variant="success">Verified</Badge>
                <span className="ml-auto flex gap-1">
                  <Button variant="ghost" size="sm" onClick={() => setSent({ change: true })}>
                    Change
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => remove.mutate()}
                    loading={remove.isPending}
                  >
                    Remove
                  </Button>
                </span>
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
                  hint="With the country code for numbers outside your business’s country."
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
                  hint={
                    sent.demoCode
                      ? 'Demo Mode: the code is filled in for you.'
                      : 'It expires in 10 minutes.'
                  }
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
                <Button type="button" variant="ghost" onClick={() => setSent(null)}>
                  Use another number
                </Button>
              </form>
            )}

            {!d.available.enabled && (
              <Alert variant="info" title="Phone alerts are paused for everyone right now." />
            )}
            <ul className="divide-y divide-border rounded-lg border">
              {SWITCHES.map(([k, label, hint, need]) => {
                const off = !d.available[need ?? k];
                return (
                  <li key={k} className="flex items-start gap-4 p-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">
                        {label}
                        {off && (
                          <span className="ml-2 text-xs font-normal text-muted-foreground">
                            Not available yet
                          </span>
                        )}
                      </p>
                      <p className="text-xs text-muted-foreground">{hint}</p>
                    </div>
                    <Switch
                      label={label}
                      checked={d.prefs[k] !== false}
                      disabled={toggle.isPending}
                      onChange={(v) => toggle.mutate({ [k]: v })}
                    />
                  </li>
                );
              })}
            </ul>
            {!d.verified && (
              <p className="text-xs text-muted-foreground">
                Until you verify a number, billing alerts come by email and in the app only.
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
