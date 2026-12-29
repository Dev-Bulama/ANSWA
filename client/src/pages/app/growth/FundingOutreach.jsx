/**
 * Funding outreach (D-212): the "Write to funders" switches, and the email controls on each opportunity
 * (start, approve/edit the waiting email, stop, address typed by hand).
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Mail, MailCheck, Send, Square } from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Alert, Badge, Skeleton } from '@/components/ui/misc';

const errorToast = (e) => toast.error(Object.values(e.fields ?? {})[0] ?? e.message);

function Toggle({ id, label, hint, checked, onChange, disabled }) {
  return (
    <div className="flex items-start gap-3">
      <Switch id={id} checked={checked} onChange={onChange} label={label} disabled={disabled} />
      <label htmlFor={id} className="min-w-0 text-sm">
        <span className="font-medium">{label}</span>
        {hint && <span className="block text-muted-foreground">{hint}</span>}
      </label>
    </div>
  );
}

export function OutreachSettings({ base }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const key = ['growth', workspace.id, 'funding', 'outreach'];
  const q = useQuery({ queryKey: key, queryFn: () => api.get(`${base}/funding/outreach`) });
  const [v, setV] = useState(null);
  useEffect(() => {
    if (q.data) setV(q.data.settings);
  }, [q.data]);
  const save = useMutation({
    mutationFn: (patch) => api.put(`${base}/funding/outreach`, patch),
    onSuccess: (r) => {
      qc.setQueryData(key, r);
      qc.invalidateQueries({ queryKey: ['growth', workspace.id, 'funding'] });
      toast.success('Saved');
    },
    onError: (e) => {
      errorToast(e);
      if (q.data) setV(q.data.settings);
    },
  });
  if (!q.data || !v) return <Skeleton className="h-40 rounded-xl" />;
  const set = (patch) => {
    setV((s) => ({ ...s, ...patch }));
    save.mutate(patch);
  };
  const { addresses } = q.data;
  const on = v.enabled;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Mail className="size-5" aria-hidden /> Write to funders
        </CardTitle>
        <CardDescription>
          Warm, personal emails to funders from your Business Email address, with gentle follow-ups.
          They’re written only from what you’ve told us about your work: nothing is made up. Any
          reply stops the follow-ups and lands in your inbox.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!addresses.length ? (
          <Alert variant="info">
            Set up Business Email first, so funders get your emails from your own address.{' '}
            <Link className="underline" to={`/app/w/${workspace.id}/email`}>
              Set up email
            </Link>
          </Alert>
        ) : (
          <Field label="Send from">
            {(a) => (
              <Select
                {...a}
                value={v.addressId ?? ''}
                onChange={(e) => set({ addressId: e.target.value || null })}
                className="w-auto max-w-full"
              >
                <option value="">Choose an address…</option>
                {addresses.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.address}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <Field label="Signed by" hint="Your name and title, e.g. “Amina Bello, Director”.">
          {(a) => (
            <Input
              {...a}
              value={v.senderName ?? ''}
              maxLength={120}
              className="max-w-md"
              onChange={(e) => setV((s) => ({ ...s, senderName: e.target.value }))}
              onBlur={(e) =>
                e.target.value !== (q.data.settings.senderName ?? '') &&
                save.mutate({ senderName: e.target.value })
              }
            />
          )}
        </Field>
        <Toggle
          id="fo-enabled"
          label="Write to funders"
          hint="Off by default. Nothing is sent until you turn this on."
          checked={on}
          disabled={!v.addressId}
          onChange={(x) => set({ enabled: x })}
        />
        {on && (
          <div className="space-y-4 border-l-2 pl-4">
            <Toggle
              id="fo-auto-start"
              label="Approach new funders by themselves"
              hint={`Up to ${v.dailyCap} a day, best matches first. Funders that only give by invitation are never emailed.`}
              checked={v.autoStart}
              onChange={(x) => set({ autoStart: x })}
            />
            <Toggle
              id="fo-autopilot"
              label="Send without asking me"
              hint="Off: every email waits for you to read and send it. Emails with [missing details] always wait."
              checked={v.autopilot}
              onChange={(x) => set({ autopilot: x })}
            />
            <Toggle
              id="fo-follow"
              label="Follow up when there’s no reply"
              hint="Short, kind notes. The last one thanks them and says you won’t write again."
              checked={v.followUps}
              onChange={(x) => set({ followUps: x })}
            />
            {v.followUps && (
              <div className="flex flex-wrap gap-4">
                <Field label="Follow-ups">
                  {(a) => (
                    <Select
                      {...a}
                      value={v.maxFollowUps}
                      onChange={(e) => set({ maxFollowUps: Number(e.target.value) })}
                      className="w-auto"
                    >
                      {[1, 2, 3, 4, 5].map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field label="Days between emails">
                  {(a) => (
                    <Select
                      {...a}
                      value={v.gapDays}
                      onChange={(e) => set({ gapDays: Number(e.target.value) })}
                      className="w-auto"
                    >
                      {[5, 7, 10, 14, 21, 30].map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field label="Most emails a day">
                  {(a) => (
                    <Select
                      {...a}
                      value={v.dailyCap}
                      onChange={(e) => set({ dailyCap: Number(e.target.value) })}
                      className="w-auto"
                    >
                      {[1, 3, 5, 10, 20].map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

const STATE = {
  finding: ['Looking for their email…', 'secondary'],
  no_email: ['No email published', 'warning'],
  queued: ['Email being written', 'secondary'],
  waiting_approval: ['Email ready for you', 'warning'],
  sent: ['Emailed', 'default'],
  replied: ['They replied', 'success'],
  stopped: ['Emails stopped', 'secondary'],
  finished: ['Follow-ups done', 'secondary'],
};

/** Email controls inside an opportunity card. */
export function OutreachRow({ base, o, enabled, onChange }) {
  const { workspace } = useWorkspace();
  const out = o.outreach;
  const [email, setEmail] = useState('');
  const [subject, setSubject] = useState(out.pendingSubject ?? '');
  const [body, setBody] = useState(out.pendingBody ?? '');
  useEffect(() => {
    setSubject(out.pendingSubject ?? '');
    setBody(out.pendingBody ?? '');
  }, [out.pendingSubject, out.pendingBody]);
  const act = useMutation({
    mutationFn: (payload) => api.post(`${base}/funding/${o.id}/outreach`, payload),
    onSuccess: (_, p) => {
      toast.success(
        {
          start: 'We’ll find their email and write to them',
          approve: 'Sent',
          skip: 'Skipped',
          stop: 'Emails stopped',
        }[p.action],
      );
      onChange();
    },
    onError: errorToast,
  });
  const closed = ['submitted', 'won', 'lost', 'dismissed'].includes(o.status);
  if (!enabled && out.state === 'none') return null;
  const [label, variant] = STATE[out.state] ?? [];
  const canStart =
    enabled && !closed && ['none', 'no_email', 'stopped', 'finished'].includes(out.state);
  const running = ['finding', 'queued', 'sent', 'waiting_approval'].includes(out.state);
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Mail className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        {label ? (
          <Badge variant={variant}>{label}</Badge>
        ) : (
          <span className="text-muted-foreground">Not emailed yet</span>
        )}
        {out.email && (
          <span className="min-w-0 break-all text-muted-foreground">
            {out.email}
            {out.emailFrom ? ` (from ${out.emailFrom})` : ''}
          </span>
        )}
        {out.state === 'sent' && out.step > 0 && (
          <span className="text-muted-foreground">
            · {out.step} sent{out.lastAt ? `, last ${timeAgo(out.lastAt)}` : ''}
          </span>
        )}
      </div>
      {out.note && <p className="text-sm text-muted-foreground">{out.note}</p>}
      {out.inviteOnly && out.state === 'none' && (
        <p className="text-sm text-muted-foreground">
          This funder gives by invitation or through partners, so we don’t email it for you. Meet
          them through their partners or events; if someone there gave you an address, you can type
          it below.
        </p>
      )}

      {out.state === 'waiting_approval' && (
        <div className="space-y-2">
          {out.pendingSubject && (
            <Field label="Subject">
              {(a) => (
                <Input
                  {...a}
                  value={subject}
                  maxLength={200}
                  onChange={(e) => setSubject(e.target.value)}
                />
              )}
            </Field>
          )}
          <Field
            label="Email"
            hint="Change anything you like. Replace any [bracketed] part with your real details."
          >
            {(a) => (
              <Textarea {...a} rows={10} value={body} onChange={(e) => setBody(e.target.value)} />
            )}
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              loading={act.isPending}
              onClick={() =>
                act.mutate({ action: 'approve', body, ...(subject ? { subject } : {}) })
              }
            >
              <Send /> Send
            </Button>
            <Button size="sm" variant="ghost" onClick={() => act.mutate({ action: 'skip' })}>
              Don’t send
            </Button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {canStart && (out.inviteOnly || out.state === 'no_email') ? (
          <form
            className="flex min-w-0 flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              act.mutate({ action: 'start', contactEmail: email.trim() });
            }}
          >
            <Input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="An address you were given"
              aria-label={`Email address for ${o.funder || o.title}`}
              className="h-8 w-64 max-w-full text-sm"
            />
            <Button size="sm" variant="outline" type="submit" loading={act.isPending}>
              <Send /> Email them
            </Button>
          </form>
        ) : (
          canStart && (
            <Button
              size="sm"
              variant="outline"
              loading={act.isPending}
              onClick={() => act.mutate({ action: 'start' })}
            >
              <Send /> {out.state === 'none' ? 'Email this funder' : 'Start again'}
            </Button>
          )
        )}
        {running && (
          <Button size="sm" variant="ghost" onClick={() => act.mutate({ action: 'stop' })}>
            <Square /> Stop emails
          </Button>
        )}
        {out.threadId && (
          <Link
            to={`/app/w/${workspace.id}/email/t/${out.threadId}`}
            className="inline-flex items-center gap-1 text-sm underline"
          >
            <MailCheck className="size-4" aria-hidden /> Open conversation
          </Link>
        )}
      </div>
    </div>
  );
}
