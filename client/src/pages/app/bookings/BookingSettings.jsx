import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ExternalLink } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Snippet } from '@/pages/app/channels/common';
import { BookingTabs, HoursEditor } from './common';

export default function BookingSettings() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const q = useQuery({
    queryKey: ['bookings-settings', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/bookings-settings`),
  });
  const [s, setS] = useState(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (q.data) setS(q.data.settings);
  }, [q.data]);
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const save = async () => {
    setSaving(true);
    try {
      const r = await api.put(`/w/${workspace.id}/bookings-settings`, {
        ...s,
        slotStep: Number(s.slotStep),
        minNoticeHours: Number(s.minNoticeHours),
        maxDaysAhead: Number(s.maxDaysAhead),
        cancelUntilHours: Number(s.cancelUntilHours),
      });
      qc.setQueryData(['bookings-settings', workspace.id], { ...q.data, settings: r.settings });
      toast.success('Saved');
    } catch (err) {
      toast.error(Object.values(err.fields ?? {})[0] ?? err.message);
    } finally {
      setSaving(false);
    }
  };
  const pageUrl = `${location.origin}/book/${workspace.slug}`;
  const T = ({ label, k, sub }) => (
    <div className="flex items-center justify-between gap-4">
      <span className="text-sm">{label}</span>
      <Switch
        label={label}
        disabled={!canManage}
        checked={Boolean(sub ? s[sub][k] : s[k])}
        onChange={(v) => setS(sub ? { ...s, [sub]: { ...s[sub], [k]: v } } : { ...s, [k]: v })}
      />
    </div>
  );
  return (
    <div>
      <PageHeader
        title="Bookings"
        description={`Business hours and booking rules. Times are in ${workspace.timezone ?? 'UTC'}.`}
      />
      <BookingTabs />
      {!s ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
          <div className="min-w-0 space-y-4">
            <Card>
              <CardHeader>
                <CardTitle>Business hours</CardTitle>
                <CardDescription>
                  When customers can book (team members can have their own hours).
                </CardDescription>
              </CardHeader>
              <CardContent>
                <HoursEditor
                  value={s.hours}
                  onChange={(h) => setS({ ...s, hours: h })}
                  disabled={!canManage}
                />
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Rules</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-4 sm:grid-cols-2">
                <Field label="Start times every">
                  {(a) => (
                    <Select
                      {...a}
                      disabled={!canManage}
                      value={s.slotStep}
                      onChange={(e) => setS({ ...s, slotStep: Number(e.target.value) })}
                    >
                      {[10, 15, 20, 30, 60].map((n) => (
                        <option key={n} value={n}>
                          {n} minutes
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field label="Minimum notice (hours)">
                  {(a) => (
                    <Input
                      {...a}
                      disabled={!canManage}
                      type="number"
                      min={0}
                      value={s.minNoticeHours}
                      onChange={(e) => setS({ ...s, minNoticeHours: e.target.value })}
                    />
                  )}
                </Field>
                <Field label="Book up to (days ahead)">
                  {(a) => (
                    <Input
                      {...a}
                      disabled={!canManage}
                      type="number"
                      min={1}
                      value={s.maxDaysAhead}
                      onChange={(e) => setS({ ...s, maxDaysAhead: e.target.value })}
                    />
                  )}
                </Field>
                <Field label="Customers can cancel or move until (hours before)">
                  {(a) => (
                    <Input
                      {...a}
                      disabled={!canManage}
                      type="number"
                      min={0}
                      value={s.cancelUntilHours}
                      onChange={(e) => setS({ ...s, cancelUntilHours: e.target.value })}
                    />
                  )}
                </Field>
                <div className="space-y-3 sm:col-span-2">
                  <T label="Customers can reschedule themselves" k="allowReschedule" />
                  <T label="Reminder the day before" k="h24" sub="reminders" />
                  <T label="Reminder 2 hours before" k="h2" sub="reminders" />
                </div>
              </CardContent>
              {canManage && (
                <CardFooter className="justify-end">
                  <Button onClick={save} loading={saving}>
                    Save
                  </Button>
                </CardFooter>
              )}
            </Card>
          </div>
          <Card className="min-w-0 self-start">
            <CardHeader>
              <CardTitle>Booking page</CardTitle>
              <CardDescription>
                Share it on Instagram, Google Business Profile or your website. Your assistant also
                books in chat.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <T label="Booking page is live" k="pageEnabled" />
              <T label="Take bookings in chat" k="enabled" />
              <Snippet code={pageUrl} />
              <a
                href={pageUrl}
                target="_blank"
                rel="noreferrer"
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
              >
                Open booking page <ExternalLink className="size-4" />
              </a>
              <Field label="Intro text" optional>
                {(a) => (
                  <Textarea
                    {...a}
                    disabled={!canManage}
                    rows={3}
                    value={s.intro}
                    onChange={(e) => setS({ ...s, intro: e.target.value })}
                    placeholder="Pick a time that suits you. We’ll confirm by WhatsApp."
                  />
                )}
              </Field>
              {canManage && (
                <Button className="w-full" onClick={save} loading={saving}>
                  Save
                </Button>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
