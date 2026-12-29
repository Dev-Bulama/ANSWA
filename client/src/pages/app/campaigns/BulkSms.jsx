import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Coins, Keyboard, Rocket, Send, Upload, X } from 'lucide-react';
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
import { smsPages } from '@/lib/sms';
import { CampaignTabs } from './common';

const n = (v) => Number(v ?? 0).toLocaleString('en');
// Pages as networks bill them: ₦ or an emoji makes a page 70 characters, not 160 (D-214 audit).
const pagesOf = (t) => smsPages(t);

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

/** Lines → one per phone (digits as the key), keeping the first name seen. */
function mergeLines(...texts) {
  const seen = new Map();
  for (const line of texts.join('\n').split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    const key = (t.split(/[,;\t]/)[0].match(/\d/g) ?? []).join('').slice(-10) || t;
    if (!seen.has(key)) seen.set(key, t);
  }
  return [...seen.values()].join('\n');
}

/** Pull the phone numbers the Growth Agent found into the numbers box (D-157). */
function GrowthNumbers({ onAdd, onClose }) {
  const { workspace } = useWorkspace();
  const [which, setWhich] = useState('interested');
  const [category, setCategory] = useState('');
  const q = useQuery({
    queryKey: ['growth-numbers', workspace.id, which, category],
    queryFn: () =>
      api.get(
        `/w/${workspace.id}/sms/bulk/growth-numbers?which=${which}${category ? `&category=${encodeURIComponent(category)}` : ''}`,
      ),
  });
  const d = q.data;
  return (
    <div className="space-y-3 rounded-lg border border-border bg-muted/40 p-3">
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 text-sm font-medium">Numbers from the Growth Agent</p>
        <button
          type="button"
          aria-label="Close"
          className="shrink-0 text-muted-foreground hover:text-foreground"
          onClick={onClose}
        >
          <X className="size-4" />
        </button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Which businesses">
          {(p) => (
            <Select {...p} value={which} onChange={(e) => setWhich(e.target.value)}>
              <option value="interested">
                Interested: replied, clicked or bought{d ? ` (${n(d.totals.interested)})` : ''}
              </option>
              <option value="all">Everyone with a phone{d ? ` (${n(d.totals.all)})` : ''}</option>
            </Select>
          )}
        </Field>
        {d?.categories?.length > 0 && (
          <Field label="Kind of business">
            {(p) => (
              <Select {...p} value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="">All kinds</option>
                {d.categories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
      </div>
      {which === 'all' && (
        <Alert variant="warning" title="Only text people who agreed">
          Businesses that never replied haven’t agreed to texts. Cold SMS is against the NDPR and
          networks block senders that get reported. Prefer “Interested”.
        </Alert>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {q.isLoading
            ? 'Loading…'
            : d?.count
              ? `${n(d.count)} numbers ready (unsubscribed, bounced and do-not-contact numbers left out)`
              : 'No phone numbers here yet.'}
        </span>
        <Button size="sm" disabled={!d?.count} onClick={() => onAdd(d.text, d.count)}>
          Add {d?.count ? n(d.count) : ''} numbers
        </Button>
      </div>
    </div>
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
  const numbersRef = useRef(null);
  const [fromGrowth, setFromGrowth] = useState(params.get('from') === 'growth');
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
      toast.success(
        r.preparing
          ? `Saving ${n(r.recipients)} numbers, then sending. See Broadcasts for progress.`
          : `Sending to ${n(r.recipients)} people`,
      );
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
    set('numbers', mergeLines(f.numbers, await file.text()));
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
                        ref={numbersRef}
                        rows={6}
                        value={f.numbers}
                        onChange={(e) => set('numbers', e.target.value)}
                      />
                    )}
                  </Field>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                    <button
                      type="button"
                      className="inline-flex items-center gap-2 text-primary"
                      onClick={() => numbersRef.current?.focus()}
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
                    <button
                      type="button"
                      className="inline-flex items-center gap-2 text-primary"
                      onClick={() => setFromGrowth(true)}
                    >
                      <Rocket className="size-4" /> From the Growth Agent
                    </button>
                    {f.numbers.trim() && (
                      <button
                        type="button"
                        className="inline-flex items-center gap-2 text-muted-foreground"
                        onClick={() => set('numbers', '')}
                      >
                        <X className="size-4" /> Clear
                      </button>
                    )}
                  </div>
                  {fromGrowth && (
                    <GrowthNumbers
                      onClose={() => setFromGrowth(false)}
                      onAdd={(text, count) => {
                        set('numbers', mergeLines(f.numbers, text));
                        setFromGrowth(false);
                        toast.success(
                          `${n(count)} numbers added. Check them, then write your message.`,
                        );
                      }}
                    />
                  )}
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
