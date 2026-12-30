import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Keyboard, Mail, Send, Upload, X } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Select, Switch, Textarea, Input } from '@/components/ui/form';
import { Alert, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { CampaignTabs } from './common';

const n = (v) => Number(v ?? 0).toLocaleString('en');

/** Lines → one per email address (lower-cased), keeping the first line seen. */
function mergeLines(...texts) {
  const seen = new Map();
  for (const line of texts.join('\n').split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    const key = (t.match(/[^\s,;<>"']+@[^\s,;<>"']+/)?.[0] ?? t).toLowerCase();
    if (!seen.has(key)) seen.set(key, t);
  }
  return [...seen.values()].join('\n');
}

/** Allowance this month and which address the emails come from (D-215). */
function SenderCard({ info }) {
  const { workspace } = useWorkspace();
  const a = info.allowance;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Mail className="size-5" /> Campaign emails
        </CardTitle>
        <CardDescription>Counted as each email goes out. Resets every month.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="rounded-lg border border-border p-3">
          <p className="text-xs text-muted-foreground">Left this month</p>
          <p className="text-2xl font-semibold">
            {a.limit == null ? 'No limit' : `${n(a.left)} of ${n(a.limit)}`}
          </p>
        </div>
        <div className="text-sm">
          <p className="text-xs text-muted-foreground">Sent from</p>
          <p className="break-all font-medium">
            {info.sender.own ? info.sender.address : `${workspace.name} <${info.sender.address}>`}
          </p>
          {!info.sender.own && (
            <p className="mt-1 text-xs text-muted-foreground">
              Replies go to your business email.{' '}
              {info.sender.hasDomain
                ? 'Your own domain is used once it has finished warming up.'
                : 'Set up your own email domain to send from your address: more people open it.'}{' '}
              <Link className="text-primary" to={wsPath(workspace, 'email')}>
                Business email
              </Link>
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export default function BulkEmail() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const info = useQuery({
    queryKey: ['bulk-email-info', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/email/bulk/info`),
  });
  const tags = useQuery({
    queryKey: ['tags', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/tags`),
  });
  const [f, setF] = useState({
    audience: 'emails',
    emails: '',
    tagId: '',
    subject: '',
    message: '',
    consent: false,
    name: '',
  });
  const [est, setEst] = useState(null);
  const [errors, setErrors] = useState({});
  const emailsRef = useRef(null);
  const set = (k, v) => {
    setF((x) => ({ ...x, [k]: v }));
    setEst(null);
  };
  const body = () => ({ ...f, tagId: f.tagId || null, name: f.name || null });
  const fail = (e) => {
    setErrors(e.fields ?? {});
    toast.error(Object.values(e.fields ?? {})[0] ?? e.message);
  };
  const check = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/email/bulk`, { ...body(), dryRun: true }),
    onSuccess: (r) => {
      setErrors({});
      setEst(r);
    },
    onError: fail,
  });
  const send = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/email/bulk`, body()),
    onSuccess: (r) => {
      toast.success(
        r.preparing
          ? `Saving ${n(r.recipients)} addresses, then sending. See Broadcasts for progress.`
          : `Sending to ${n(r.recipients)} people`,
      );
      qc.invalidateQueries({ queryKey: ['bulk-email-info', workspace.id] });
      setEst(null);
      setF((x) => ({ ...x, emails: '', subject: '', message: '', consent: false, name: '' }));
    },
    onError: fail,
  });
  const importFile = async (file) => {
    if (!file) return;
    if (file.size > 900_000) return toast.error('That file is too big (900 KB at most).');
    set('emails', mergeLines(f.emails, await file.text()));
  };

  if (info.error) return <ErrorState error={info.error} onRetry={info.refetch} />;
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Bulk email"
        description="Email many customers at once. Every email has an unsubscribe link."
      />
      <CampaignTabs />
      {!info.data ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
          <Card className="min-w-0">
            <CardHeader>
              <CardTitle>New email</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <Field label="Send to">
                {(p) => (
                  <Select
                    {...p}
                    value={f.audience}
                    onChange={(e) => set('audience', e.target.value)}
                  >
                    <option value="emails">Email addresses I paste or import</option>
                    <option value="tag">Contacts with a tag</option>
                    <option value="all">All contacts with an email address</option>
                  </Select>
                )}
              </Field>
              {f.audience === 'emails' && (
                <>
                  <Field
                    label="Email addresses"
                    error={errors.emails}
                    hint="One per line, optionally with a name (ada@example.com, Ada). Or import a CSV from Excel or Google Sheets. Up to 20,000."
                  >
                    {(p) => (
                      <Textarea
                        {...p}
                        ref={emailsRef}
                        rows={6}
                        value={f.emails}
                        onChange={(e) => set('emails', e.target.value)}
                      />
                    )}
                  </Field>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                    <button
                      type="button"
                      className="inline-flex items-center gap-2 text-primary"
                      onClick={() => emailsRef.current?.focus()}
                    >
                      <Keyboard className="size-4" /> Type or paste
                    </button>
                    <label className="inline-flex cursor-pointer items-center gap-2 text-primary">
                      <Upload className="size-4" /> Import a file (CSV or TXT)
                      <input
                        type="file"
                        accept=".csv,.txt,.tsv,text/csv,text/plain"
                        className="sr-only"
                        onChange={(e) => {
                          importFile(e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                    </label>
                    {f.emails.trim() && (
                      <button
                        type="button"
                        className="inline-flex items-center gap-2 text-muted-foreground"
                        onClick={() => set('emails', '')}
                      >
                        <X className="size-4" /> Clear
                      </button>
                    )}
                  </div>
                </>
              )}
              {f.audience === 'tag' && (
                <Field label="Tag" error={errors.tagId}>
                  {(p) => (
                    <Select {...p} value={f.tagId} onChange={(e) => set('tagId', e.target.value)}>
                      <option value="">Pick a tag</option>
                      {(tags.data?.tags ?? []).map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              )}
              <Field label="Subject" error={errors.subject}>
                {(p) => (
                  <Input
                    {...p}
                    maxLength={200}
                    value={f.subject}
                    onChange={(e) => set('subject', e.target.value)}
                    placeholder="New arrivals for {{first_name}}"
                  />
                )}
              </Field>
              <Field
                label="Message"
                error={errors.message}
                hint="Leave a blank line between paragraphs. Links are tracked. {{first_name}} adds their first name."
              >
                {(p) => (
                  <Textarea
                    {...p}
                    rows={8}
                    maxLength={20000}
                    value={f.message}
                    onChange={(e) => set('message', e.target.value)}
                  />
                )}
              </Field>
              <Field label="Name (for your reports)" optional>
                {(p) => (
                  <Input
                    {...p}
                    value={f.name}
                    onChange={(e) => set('name', e.target.value)}
                    placeholder="January newsletter"
                  />
                )}
              </Field>
              {f.audience === 'emails' && (
                <div className="flex items-start justify-between gap-4 rounded-lg border border-border p-3">
                  <span className="min-w-0 text-sm">
                    <span className="block font-medium">
                      These people agreed to get emails from us
                    </span>
                    <span className="block text-muted-foreground">
                      Required. Bought or scraped lists bounce and get reported as spam, which
                      pauses the send and hurts every email you send after.
                    </span>
                    {errors.consent && (
                      <span className="block text-destructive">{errors.consent}</span>
                    )}
                  </span>
                  <Switch
                    label="These people agreed to get emails from us"
                    checked={f.consent}
                    onChange={(v) => set('consent', v)}
                  />
                </div>
              )}
              {est && (
                <Alert variant={est.enough ? 'info' : 'warning'} title="Before you send">
                  <ul className="space-y-0.5">
                    <li>{n(est.recipients)} people will get this email</li>
                    {est.invalidCount > 0 && (
                      <li>
                        {n(est.invalidCount)} {est.invalidCount === 1 ? 'line' : 'lines'} skipped
                        (not an email address)
                      </li>
                    )}
                    {Object.entries(est.excluded ?? {}).map(([why, k]) => (
                      <li key={why}>
                        {n(k)} skipped: {why}
                      </li>
                    ))}
                    {est.allowance.left != null && (
                      <li>
                        {est.enough
                          ? `Uses ${n(est.recipients)} of the ${n(est.allowance.left)} campaign emails left this month`
                          : `Only ${n(est.allowance.left)} campaign emails left this month: upgrade or send to fewer people`}
                      </li>
                    )}
                  </ul>
                </Alert>
              )}
            </CardContent>
            <CardFooter className="flex-wrap justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => check.mutate()}
                loading={check.isPending}
                disabled={!f.subject.trim() || !f.message.trim()}
              >
                Check
              </Button>
              <Button
                onClick={() => send.mutate()}
                loading={send.isPending}
                disabled={
                  !est || !est.enough || !est.recipients || (f.audience === 'emails' && !f.consent)
                }
              >
                <Send className="size-4" /> Send now
              </Button>
            </CardFooter>
          </Card>
          <div className="min-w-0 space-y-4">
            <SenderCard info={info.data} />
            <p className="text-xs text-muted-foreground">
              Every bulk email shows up in{' '}
              <Link className="text-primary" to={wsPath(workspace, 'campaigns')}>
                Broadcasts
              </Link>{' '}
              with opens, clicks, bounces and unsubscribes.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
