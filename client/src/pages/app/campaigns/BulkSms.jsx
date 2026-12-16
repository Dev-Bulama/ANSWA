import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Coins, Send, Upload } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate, formatMoney } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, Select, Switch, Textarea, Input } from '@/components/ui/form';
import { Alert, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { CampaignTabs } from './common';

const n = (v) => Number(v ?? 0).toLocaleString('en');
const pagesOf = (t) => Math.max(1, Math.ceil(String(t ?? '').length / 160));

/** Prepaid SMS credits: balance, this month's allowance, packs to buy (D-156). */
function Credits({ data }) {
  const { workspace } = useWorkspace();
  const buy = useMutation({
    mutationFn: (pack) => api.post(`/w/${workspace.id}/sms-credits/buy`, { pack }),
    onSuccess: (r) => {
      if (r.url) window.location.assign(r.url);
      else toast.success('Credits added');
    },
    onError: (e) => toast.error(e.message),
  });
  const u = data.usage;
  const canBuy = ['owner', 'admin'].includes(workspace.role);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Coins className="size-5" /> SMS credits
        </CardTitle>
        <CardDescription>
          Your plan’s SMS are used first each month; credits cover the rest and never expire. 1
          credit = one SMS of up to 160 characters.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-border p-3">
            <p className="text-xs text-muted-foreground">Credits</p>
            <p className="text-2xl font-semibold">{n(u.credits)}</p>
          </div>
          <div className="rounded-lg border border-border p-3">
            <p className="text-xs text-muted-foreground">Plan SMS left this month</p>
            <p className="text-2xl font-semibold">
              {u.limit == null ? 'No limit' : `${n(u.left)} of ${n(u.limit)}`}
            </p>
          </div>
        </div>
        {data.packs.length > 0 && (
          <div className="grid gap-2 sm:grid-cols-3">
            {data.packs.map((p) => (
              <button
                key={p.index}
                type="button"
                disabled={!canBuy || buy.isPending}
                onClick={() => buy.mutate(p.index)}
                className="rounded-lg border border-border p-3 text-left transition hover:border-primary disabled:opacity-60"
              >
                <span className="block text-sm font-medium">{n(p.units)} SMS</span>
                <span className="block text-lg font-semibold">
                  {formatMoney(p.price, p.currency)}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {formatMoney(Math.round(p.price / p.units), p.currency)} per SMS
                </span>
              </button>
            ))}
          </div>
        )}
        {!canBuy && (
          <p className="text-xs text-muted-foreground">Ask the owner or an admin to buy credits.</p>
        )}
        {data.history.entries.length > 0 && (
          <ul className="space-y-1 text-sm" aria-label="Credit history">
            {data.history.entries.slice(0, 5).map((e, i) => (
              <li key={i} className="flex justify-between gap-3">
                <span className="min-w-0 truncate">
                  {e.note ?? (e.reason === 'purchase' ? 'Bought' : 'Added')}
                </span>
                <span className="shrink-0 text-muted-foreground">
                  +{n(e.delta)} · {formatDate(e.at)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export default function BulkSms() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const q = useQuery({
    queryKey: ['sms-credits', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/sms-credits`),
  });
  const tags = useQuery({
    queryKey: ['tags', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/tags`),
  });
  const [f, setF] = useState({
    audience: 'numbers',
    numbers: '',
    tagId: '',
    message: '',
    channelId: '',
    consent: false,
    name: '',
    respectQuietHours: true,
  });
  const [est, setEst] = useState(null);
  const [errors, setErrors] = useState({});
  const set = (k, v) => {
    setF((x) => ({ ...x, [k]: v }));
    setEst(null);
  };
  useEffect(() => {
    if (params.get('payment') === 'paid') toast.success('Payment received: credits added');
  }, [params]);

  const body = () => ({
    ...f,
    tagId: f.tagId || null,
    channelId: f.channelId || null,
    name: f.name || null,
  });
  const check = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/sms/bulk`, { ...body(), dryRun: true }),
    onSuccess: (r) => {
      setErrors({});
      setEst(r);
    },
    onError: (e) => {
      setErrors(e.fields ?? {});
      toast.error(Object.values(e.fields ?? {})[0] ?? e.message);
    },
  });
  const send = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/sms/bulk`, body()),
    onSuccess: (r) => {
      toast.success(`Sending to ${n(r.recipients)} people`);
      qc.invalidateQueries({ queryKey: ['sms-credits', workspace.id] });
      setEst(null);
      setF((x) => ({ ...x, numbers: '', message: '', consent: false, name: '' }));
    },
    onError: (e) => {
      setErrors(e.fields ?? {});
      toast.error(Object.values(e.fields ?? {})[0] ?? e.message);
    },
  });
  const importFile = async (file) => {
    if (!file) return;
    if (file.size > 2_000_000) return toast.error('That file is too big (2 MB at most).');
    set('numbers', (f.numbers ? `${f.numbers}\n` : '') + (await file.text()));
  };

  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const d = q.data;
  const noChannel = d && !d.channels.length;
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Bulk SMS"
        description="Text many customers at once. Replies of STOP are honoured automatically."
      />
      <CampaignTabs />
      {!d ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
          <Card className="min-w-0">
            <CardHeader>
              <CardTitle>New message</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {noChannel && (
                <Alert
                  variant="warning"
                  title="Connect SMS first"
                  action={
                    <Link
                      to={wsPath(workspace, 'channels')}
                      className={buttonVariants({ size: 'sm' })}
                    >
                      Connect SMS
                    </Link>
                  }
                >
                  Bulk SMS goes out on your SMS channel.
                </Alert>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Send to">
                  {(p) => (
                    <Select
                      {...p}
                      value={f.audience}
                      onChange={(e) => set('audience', e.target.value)}
                    >
                      <option value="numbers">Numbers I paste or import</option>
                      <option value="tag">Contacts with a tag</option>
                      <option value="all">All contacts with a phone number</option>
                    </Select>
                  )}
                </Field>
                {d.channels.length > 1 && (
                  <Field label="Send from">
                    {(p) => (
                      <Select
                        {...p}
                        value={f.channelId}
                        onChange={(e) => set('channelId', e.target.value)}
                      >
                        <option value="">{d.channels[0].name}</option>
                        {d.channels.slice(1).map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                )}
              </div>
              {f.audience === 'numbers' && (
                <>
                  <Field
                    label="Phone numbers"
                    error={errors.numbers}
                    hint="One per line, optionally with a name (08031234567, Ada). Or import a CSV from Excel or Google Sheets."
                  >
                    {(p) => (
                      <Textarea
                        {...p}
                        rows={6}
                        value={f.numbers}
                        onChange={(e) => set('numbers', e.target.value)}
                      />
                    )}
                  </Field>
                  <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-primary">
                    <Upload className="size-4" /> Import a file (CSV or TXT)
                    <input
                      type="file"
                      accept=".csv,.txt,.tsv,text/csv,text/plain"
                      className="sr-only"
                      onChange={(e) => importFile(e.target.files?.[0])}
                    />
                  </label>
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
              <Field
                label="Message"
                error={errors.message}
                hint={`${f.message.length} characters · ${pagesOf(f.message)} SMS per person. {{first_name}} adds their first name.`}
              >
                {(p) => (
                  <Textarea
                    {...p}
                    rows={4}
                    maxLength={1600}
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
                    placeholder="December promo"
                  />
                )}
              </Field>
              {f.audience === 'numbers' && (
                <div className="flex items-start justify-between gap-4 rounded-lg border border-border p-3">
                  <span className="min-w-0 text-sm">
                    <span className="block font-medium">
                      These people agreed to get texts from us
                    </span>
                    <span className="block text-muted-foreground">
                      Required. Texting people who didn’t agree breaks the law and gets your sender
                      blocked.
                    </span>
                    {errors.consent && (
                      <span className="block text-destructive">{errors.consent}</span>
                    )}
                  </span>
                  <Switch
                    label="These people agreed to get texts from us"
                    checked={f.consent}
                    onChange={(v) => set('consent', v)}
                  />
                </div>
              )}
              <div className="flex items-center justify-between gap-4 rounded-lg border border-border p-3">
                <span className="min-w-0 text-sm">
                  <span className="block font-medium">Wait for daytime</span>
                  <span className="block text-muted-foreground">
                    Messages that would arrive at night are held until morning.
                  </span>
                </span>
                <Switch
                  label="Wait for daytime"
                  checked={f.respectQuietHours}
                  onChange={(v) => set('respectQuietHours', v)}
                />
              </div>
              {est && (
                <Alert variant={est.enough ? 'info' : 'warning'} title="Before you send">
                  <ul className="space-y-0.5">
                    <li>
                      {n(est.recipients)} people · {n(est.total)} SMS in total
                    </li>
                    {est.invalidCount > 0 && (
                      <li>
                        {n(est.invalidCount)} {est.invalidCount === 1 ? 'line' : 'lines'} skipped
                        (not a phone number)
                      </li>
                    )}
                    {Object.entries(est.excluded ?? {}).map(([why, k]) => (
                      <li key={why}>
                        {n(k)} skipped: {why}
                      </li>
                    ))}
                    {est.channel.platform && est.allowanceLeft != null && (
                      <li>
                        Uses {n(Math.min(est.total, est.allowanceLeft))} plan SMS
                        {est.needed > 0 ? ` and ${n(est.needed)} credits` : ''}
                        {est.enough ? '' : `: you have ${n(est.credits)} credits, buy more first`}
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
                disabled={noChannel || !f.message.trim()}
              >
                Check
              </Button>
              <Button
                onClick={() => send.mutate()}
                loading={send.isPending}
                disabled={
                  !est || !est.enough || !est.recipients || (f.audience === 'numbers' && !f.consent)
                }
              >
                <Send className="size-4" /> Send now
              </Button>
            </CardFooter>
          </Card>
          <div className="min-w-0 space-y-4">
            {d.offered ? (
              <Credits data={d} />
            ) : (
              <Alert variant="info" title="Your own SMS provider">
                Texts go through the SMS provider you connected and are billed by them.
              </Alert>
            )}
            <p className="text-xs text-muted-foreground">
              Every bulk SMS shows up in{' '}
              <Link className="text-primary" to={wsPath(workspace, 'campaigns')}>
                Broadcasts
              </Link>{' '}
              with its delivery and click report.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
