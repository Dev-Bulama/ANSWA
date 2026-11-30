import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Alert, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { preview } from '@/pages/app/campaigns/common';
import { ReviewTabs } from './common';

function Row({ label, hint, checked, onChange }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="text-sm font-medium">{label}</p>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      <Switch label={label} checked={checked} onChange={onChange} />
    </div>
  );
}

export default function ReviewSettings() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['review-settings', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/review-settings`),
  });
  const [s, setS] = useState(null);
  const [errors, setErrors] = useState({});
  useEffect(() => {
    if (q.data) setS(q.data.settings);
  }, [q.data]);
  const save = useMutation({
    mutationFn: () => api.put(`/w/${workspace.id}/review-settings`, s),
    onSuccess: (r) => {
      setErrors({});
      qc.setQueryData(['review-settings', workspace.id], r);
      toast.success('Review settings saved');
    },
    onError: (e) => {
      setErrors(e.fields ?? {});
      toast.error(Object.values(e.fields ?? {})[0] ?? e.message);
    },
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const set = (p) => setS({ ...s, ...p });
  const link = (k, v) => setS({ ...s, links: { ...s.links, [k]: v } });
  return (
    <div>
      <PageHeader title="Reviews" description="Who gets asked, when, and where reviews go." />
      <ReviewTabs />
      {!s ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <Card className="min-w-0">
            <CardHeader>
              <CardTitle>Automatic requests</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <Row
                label="Ask for reviews automatically"
                checked={s.enabled}
                onChange={(v) => set({ enabled: v })}
              />
              <Row
                label="After an order is delivered"
                checked={s.afterOrder}
                onChange={(v) => set({ afterOrder: v })}
              />
              <Row
                label="After an appointment is completed"
                checked={s.afterBooking}
                onChange={(v) => set({ afterBooking: v })}
              />
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Wait (hours)" hint="Give them time to enjoy it first.">
                  {(p) => (
                    <Input
                      {...p}
                      type="number"
                      min={0}
                      max={720}
                      value={s.delayHours}
                      onChange={(e) => set({ delayHours: Number(e.target.value) || 0 })}
                    />
                  )}
                </Field>
                <Field label="Send by">
                  {(p) => (
                    <Select
                      {...p}
                      value={s.channel}
                      onChange={(e) => set({ channel: e.target.value })}
                    >
                      <option value="auto">The channel they used</option>
                      <option value="sms">SMS</option>
                      <option value="whatsapp">WhatsApp</option>
                      <option value="email">Email</option>
                    </Select>
                  )}
                </Field>
              </div>
              <Field
                label="Message"
                error={errors.message}
                hint="{{link}} becomes the link to your review page."
              >
                {(p) => (
                  <Textarea
                    {...p}
                    rows={3}
                    value={s.message}
                    onChange={(e) => set({ message: e.target.value })}
                  />
                )}
              </Field>
              <p className="rounded-lg bg-muted/60 p-3 text-sm">
                {preview(s.message, undefined, workspace.name).replace(
                  '{{link}}',
                  `${location.origin}/review/…`,
                )}
              </p>
              <p className="text-xs text-muted-foreground">
                Each customer is asked at most once every 30 days. Opt-outs and quiet hours are
                respected.
              </p>
            </CardContent>
          </Card>
          <Card className="min-w-0">
            <CardHeader>
              <CardTitle>Where reviews go</CardTitle>
              <CardDescription>Paste the “write a review” links for your profiles.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {errors.links && <Alert variant="danger" title={errors.links} />}
              <Field
                label="Google review link"
                error={errors['links.google']}
                hint="Google Business Profile → Ask for reviews → copy link."
              >
                {(p) => (
                  <Input
                    {...p}
                    type="url"
                    placeholder="https://g.page/r/…/review"
                    value={s.links.google}
                    onChange={(e) => link('google', e.target.value)}
                  />
                )}
              </Field>
              <Field label="Facebook reviews link" optional error={errors['links.facebook']}>
                {(p) => (
                  <Input
                    {...p}
                    type="url"
                    placeholder="https://facebook.com/yourpage/reviews"
                    value={s.links.facebook}
                    onChange={(e) => link('facebook', e.target.value)}
                  />
                )}
              </Field>
              <Field label="Trustpilot link" optional error={errors['links.trustpilot']}>
                {(p) => (
                  <Input
                    {...p}
                    type="url"
                    placeholder="https://www.trustpilot.com/evaluate/…"
                    value={s.links.trustpilot}
                    onChange={(e) => link('trustpilot', e.target.value)}
                  />
                )}
              </Field>
              <Row
                label="Also offer a private feedback form"
                hint="Customers can tell you privately what went wrong. It appears alongside your public links, never instead of them."
                checked={s.privateFeedback}
                onChange={(v) => set({ privateFeedback: v })}
              />
              <Alert variant="info" title="Everyone sees the same review links">
                We don’t filter unhappy customers away from public review sites (“review gating”).
                Google, Facebook and Trustpilot don’t allow it, and consumer-protection rules in
                many countries forbid it.
              </Alert>
            </CardContent>
          </Card>
          <div className="lg:col-span-2">
            <Button onClick={() => save.mutate()} loading={save.isPending}>
              Save settings
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
