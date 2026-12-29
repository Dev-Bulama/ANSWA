/**
 * SMS sending agent (D-214): very large sends (up to millions of numbers) spread over time in batches,
 * tracked number by number. Yearly Growth and Pro plans.
 */
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowLeft,
  Bot,
  Download,
  Pause,
  Play,
  Plus,
  Send,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { costlyChars, smsPages } from '@/lib/sms';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Alert, Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { CampaignTabs } from './common';

const n = (v) => Number(v ?? 0).toLocaleString('en');
const CHUNK = 50_000; // lines per upload request

const STATUS = {
  draft: ['secondary', 'Draft'],
  running: ['default', 'Sending'],
  paused: ['warning', 'Paused'],
  waiting_credits: ['warning', 'Waiting for credits'],
  finished: ['success', 'Finished'],
  cancelled: ['secondary', 'Stopped'],
};
function BlastStatus({ value }) {
  const [v, l] = STATUS[value] ?? ['secondary', value];
  return <Badge variant={v}>{l}</Badge>;
}

function Bar({ value }) {
  return (
    <div
      className="h-2 w-full overflow-hidden rounded-full bg-muted"
      role="progressbar"
      aria-valuenow={Math.round(value)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className="h-full rounded-full bg-primary transition-all"
        style={{ width: `${Math.min(100, value)}%` }}
      />
    </div>
  );
}

const when = (d) =>
  d
    ? new Date(d).toLocaleString('en-GB', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '–';

export default function SmsAgent() {
  const { blastId } = useParams();
  return blastId ? <BlastPage blastId={blastId} /> : <BlastList />;
}

// ------------------------------------------------------------------ list

function BlastList() {
  const { workspace } = useWorkspace();
  const navigate = useNavigate();
  const q = useQuery({
    queryKey: ['sms-blasts', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/sms/blasts`),
    refetchInterval: 15_000,
  });
  const create = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/sms/blasts`, { message: '' }),
    onSuccess: (r) => navigate(wsPath(workspace, `campaigns/sms-agent/${r.blast.id}`)),
    onError: (e) => toast.error(e.message),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const d = q.data;
  const a = d?.allowance;
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="SMS agent"
        description="Send one message to thousands or millions of people. The agent spreads it out over time, watches every batch and tells you how it’s going."
        actions={
          a?.included && d.channels.length ? (
            <Button onClick={() => create.mutate()} loading={create.isPending}>
              <Plus className="size-4" /> New send
            </Button>
          ) : null
        }
      />
      <CampaignTabs />
      {!d ? (
        <Skeleton className="h-72 rounded-xl" />
      ) : !a.included ? (
        <Card>
          <CardContent className="py-8">
            <EmptyState
              icon={Bot}
              title="The SMS agent comes with yearly Growth and Pro"
              description="Send to very large lists (millions of numbers a month) in batches the agent paces, tracks and pauses when something goes wrong. Switch to yearly billing on Growth or Pro to use it."
              action={
                <Link to={wsPath(workspace, 'billing/plans')} className={buttonVariants()}>
                  See plans
                </Link>
              }
            />
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <Stat
              label="Numbers this month"
              value={a.limit == null ? `${n(a.used)} used` : `${n(a.used)} of ${n(a.limit)}`}
            />
            <Stat label="Left this month" value={a.left == null ? 'No limit' : n(a.left)} />
            <Stat
              label="Sending hours"
              value={`${d.settings.window?.start ?? '08:00'} – ${d.settings.window?.end ?? '20:00'}`}
            />
          </div>
          {!d.channels.length && (
            <Alert
              variant="warning"
              title="Connect SMS first"
              action={
                <Link to={wsPath(workspace, 'channels')} className={buttonVariants({ size: 'sm' })}>
                  Connect SMS
                </Link>
              }
            >
              The agent sends on your SMS channel.
            </Alert>
          )}
          {d.blasts.length === 0 ? (
            <Card>
              <CardContent className="py-8">
                <EmptyState
                  icon={Send}
                  title="No sends yet"
                  description="Create a send, add your list and message, and the agent takes it from there."
                />
              </CardContent>
            </Card>
          ) : (
            <Card>
              <ul className="divide-y divide-border">
                {d.blasts.map((b) => (
                  <li key={b.id}>
                    <Link
                      to={wsPath(workspace, `campaigns/sms-agent/${b.id}`)}
                      className="flex flex-col gap-2 p-4 hover:bg-muted/50 sm:flex-row sm:items-center"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate font-medium">{b.name}</span>
                          <BlastStatus value={b.status} />
                        </div>
                        <p className="truncate text-sm text-muted-foreground">
                          {b.message || 'No message yet'}
                        </p>
                      </div>
                      <div className="w-full shrink-0 space-y-1 sm:w-56">
                        <Bar value={b.progress} />
                        <p className="text-xs text-muted-foreground">
                          {n(b.stats.done)} of {n(b.stats.total)} done
                          {b.stats.delivered ? ` · ${n(b.stats.delivered)} delivered` : ''}
                        </p>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}

function Stat({ label, value, hint }) {
  return (
    <Card className="min-w-0">
      <CardContent className="p-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="truncate text-lg font-semibold">{value}</p>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------ one send

function BlastPage({ blastId }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const base = `/w/${workspace.id}/sms/blasts/${blastId}`;
  const q = useQuery({
    queryKey: ['sms-blast', blastId],
    queryFn: () => api.get(base),
    refetchInterval: (query) =>
      ['running', 'waiting_credits'].includes(query.state.data?.blast?.status) ? 10_000 : false,
  });
  const meta = useQuery({
    queryKey: ['sms-blasts', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/sms/blasts`),
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['sms-blast', blastId] });
    qc.invalidateQueries({ queryKey: ['sms-blast-check', blastId] });
    qc.invalidateQueries({ queryKey: ['sms-blasts', workspace.id] });
  };
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const b = q.data?.blast;
  const editable = b && (b.status === 'draft' || b.status === 'paused');
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title={b ? b.name : 'SMS send'}
        description={
          b ? (
            <span className="inline-flex items-center gap-2">
              <BlastStatus value={b.status} />
              {b.channel && <span>on {b.channel.name}</span>}
            </span>
          ) : null
        }
        actions={
          <Link
            to={wsPath(workspace, 'campaigns/sms-agent')}
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
          >
            <ArrowLeft className="size-4" /> All sends
          </Link>
        }
      />
      <CampaignTabs />
      {!b ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <div className="space-y-4">
          {b.status !== 'draft' && <Progress b={b} base={base} onChange={refresh} />}
          {editable && (
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
              <div className="min-w-0 space-y-4">
                <MessageCard b={b} base={base} onChange={refresh} />
                {b.status === 'draft' && <NumbersCard b={b} base={base} onChange={refresh} />}
                <PaceCard b={b} base={base} onChange={refresh} />
              </div>
              <CheckCard
                b={b}
                base={base}
                onChange={refresh}
                channels={meta.data?.channels ?? []}
              />
            </div>
          )}
          {b.log?.length > 0 && <LogCard b={b} />}
        </div>
      )}
    </div>
  );
}

function useSave(base, onChange) {
  return useMutation({
    mutationFn: (body) => api.patch(base, body),
    onSuccess: onChange,
    onError: (e) => toast.error(Object.values(e.fields ?? {})[0] ?? e.message),
  });
}

function MessageCard({ b, base, onChange }) {
  const { workspace } = useWorkspace();
  const [name, setName] = useState(b.name);
  const [message, setMessage] = useState(b.message);
  const [goal, setGoal] = useState('');
  const [ideas, setIdeas] = useState(null);
  const save = useSave(base, onChange);
  const improve = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/sms/blasts/improve`, { message, goal: goal || undefined }),
    onSuccess: (r) => {
      setIdeas(r.suggestions);
      if (!r.suggestions.length) toast.info('Your message already reads well.');
    },
    onError: (e) => toast.error(e.message),
  });
  const dirty = name !== b.name || message !== b.message;
  const costly = costlyChars(message);
  const pages = smsPages(`${message}${b.optOutLine ? ' Reply STOP to opt out.' : ''}`);
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>Message</CardTitle>
        <CardDescription>
          Everyone gets the same text. Write {'{name}'} to put in each person’s first name.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Field label="Name of this send">
          {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field
          label="Message"
          hint={`${message.length} characters · ${pages} SMS page${pages === 1 ? '' : 's'} per person${
            b.optOutLine ? ' (with the opt-out line)' : ''
          }`}
        >
          {(p) => (
            <Textarea
              {...p}
              rows={4}
              value={message}
              maxLength={1600}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Hello {name}, our Easter sale starts today: 20% off all cakes till Sunday. Order: https://…"
            />
          )}
        </Field>
        {costly.length > 0 && (
          <Alert variant="warning" title="These characters make every text cost more">
            {costly.join(' ')} turn each page from 160 into 70 characters. Improve with AI swaps
            them for plain ones (₦ becomes N).
          </Alert>
        )}
        <div className="flex items-start gap-3">
          <Switch
            checked={b.optOutLine}
            onChange={(v) => save.mutate({ optOutLine: v })}
            label="Add the opt-out line"
          />
          <p className="text-sm">
            Add “Reply STOP to opt out.”{' '}
            <span className="text-muted-foreground">
              (recommended: networks expect it on promotions)
            </span>
          </p>
        </div>
        <div className="flex flex-col gap-2 rounded-lg border border-border p-3 sm:flex-row sm:items-end">
          <Field label="What should it achieve?" optional className="min-w-0 flex-1">
            {(p) => (
              <Input
                {...p}
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="e.g. more orders this weekend"
              />
            )}
          </Field>
          <Button
            variant="outline"
            onClick={() => improve.mutate()}
            loading={improve.isPending}
            disabled={!message.trim()}
          >
            <Sparkles className="size-4" /> Improve with AI
          </Button>
        </div>
        {ideas?.length > 0 && (
          <ul className="space-y-2">
            {ideas.map((s) => (
              <li
                key={s.text}
                className="flex flex-col gap-2 rounded-lg border border-border p-3 sm:flex-row sm:items-start"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm break-words">{s.text}</p>
                  <p className="text-xs text-muted-foreground">
                    {s.length} characters · {s.pages} page{s.pages === 1 ? '' : 's'}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  className="shrink-0"
                  onClick={() => {
                    setMessage(s.text);
                    setIdeas(null);
                  }}
                >
                  Use this
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-end">
          <Button
            onClick={() => save.mutate({ name, message })}
            disabled={!dirty}
            loading={save.isPending}
          >
            Save message
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function NumbersCard({ b, base, onChange }) {
  const { workspace } = useWorkspace();
  const fileRef = useRef(null);
  const [paste, setPaste] = useState('');
  const [busy, setBusy] = useState(null);
  const [tagId, setTagId] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const tags = useQuery({
    queryKey: ['tags', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/tags`),
  });

  const upload = async (text) => {
    const lines = text.split(/\r?\n/);
    const parts = Math.ceil(lines.length / CHUNK);
    const sum = { added: 0, duplicates: 0, invalid: 0, total: b.stats.total };
    try {
      for (let i = 0; i < parts; i++) {
        setBusy({ done: i, parts });
        const r = await api(`${base}/numbers`, {
          method: 'POST',
          raw: true,
          headers: { 'Content-Type': 'text/plain' },
          body: lines.slice(i * CHUNK, (i + 1) * CHUNK).join('\n'),
        });
        sum.added += r.added;
        sum.duplicates += r.duplicates;
        sum.invalid += r.invalid;
        sum.total = r.total;
      }
      toast.success(
        `Added ${n(sum.added)} numbers${sum.duplicates ? ` · ${n(sum.duplicates)} already in the list` : ''}${
          sum.invalid ? ` · ${n(sum.invalid)} lines weren’t phone numbers` : ''
        }`,
      );
      setPaste('');
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Upload failed');
    } finally {
      setBusy(null);
      onChange();
    }
  };
  const fromContacts = useMutation({
    mutationFn: () => api.post(`${base}/contacts`, { tagId: tagId || null }),
    onSuccess: (r) => {
      toast.success(`Added ${n(r.added)} contacts who agreed to texts`);
      onChange();
    },
    onError: (e) => toast.error(e.message),
  });
  const clear = useMutation({
    mutationFn: () => api.del(`${base}/numbers`),
    onSuccess: () => {
      setConfirmClear(false);
      onChange();
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>Numbers</CardTitle>
        <CardDescription>
          {n(b.stats.total)} numbers in this send. Duplicates are removed by themselves.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="rounded-lg border border-dashed border-border p-4 text-center">
          <Upload className="mx-auto mb-2 size-5 text-muted-foreground" />
          <p className="text-sm">
            A CSV or text file: one number a line, optionally “phone, name”.
          </p>
          <p className="mb-3 text-xs text-muted-foreground">
            Large files (millions of lines) upload in pieces of {n(CHUNK)}.
          </p>
          <input
            ref={fileRef}
            type="file"
            accept=".csv,.txt,text/csv,text/plain"
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) upload(await file.text());
            }}
          />
          <Button variant="outline" onClick={() => fileRef.current?.click()} loading={!!busy}>
            Choose file
          </Button>
          {busy && (
            <div className="mt-3 space-y-1">
              <Bar value={(busy.done / busy.parts) * 100} />
              <p className="text-xs text-muted-foreground">
                Uploading part {busy.done + 1} of {busy.parts}…
              </p>
            </div>
          )}
        </div>
        <Field label="Or paste numbers">
          {(p) => (
            <Textarea
              {...p}
              rows={3}
              value={paste}
              onChange={(e) => setPaste(e.target.value)}
              placeholder={'08031234567, Ada\n08039876543'}
            />
          )}
        </Field>
        <div className="flex justify-end">
          <Button
            variant="outline"
            disabled={!paste.trim() || !!busy}
            onClick={() => upload(paste)}
          >
            Add pasted numbers
          </Button>
        </div>
        <div className="flex flex-col gap-2 rounded-lg border border-border p-3 sm:flex-row sm:items-end">
          <Field
            label="Or add your contacts"
            hint="Only contacts who agreed to marketing texts."
            className="min-w-0 flex-1"
          >
            {(p) => (
              <Select {...p} value={tagId} onChange={(e) => setTagId(e.target.value)}>
                <option value="">Everyone who agreed</option>
                {(tags.data?.tags ?? []).map((t) => (
                  <option key={t.id} value={t.id}>
                    Tag: {t.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Button
            variant="outline"
            onClick={() => fromContacts.mutate()}
            loading={fromContacts.isPending}
          >
            <Users className="size-4" /> Add contacts
          </Button>
        </div>
        {b.stats.total > 0 && (
          <div className="flex justify-end">
            <Button variant="ghost" size="sm" onClick={() => setConfirmClear(true)}>
              <Trash2 className="size-4" /> Empty the list
            </Button>
          </div>
        )}
      </CardContent>
      <ConfirmDialog
        open={confirmClear}
        onClose={() => setConfirmClear(false)}
        onConfirm={() => clear.mutate()}
        loading={clear.isPending}
        destructive
        title="Empty the list?"
        description={`All ${n(b.stats.total)} numbers are removed from this send.`}
        confirmLabel="Empty"
      />
    </Card>
  );
}

function toLocalInput(d) {
  if (!d) return '';
  const x = new Date(d);
  const pad = (v) => String(v).padStart(2, '0');
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}T${pad(x.getHours())}:${pad(x.getMinutes())}`;
}

function PaceCard({ b, base, onChange }) {
  const [mode, setMode] = useState(b.finishBy ? 'finish' : 'pace');
  const [perMinute, setPerMinute] = useState(b.perMinute);
  const [finishBy, setFinishBy] = useState(toLocalInput(b.finishBy));
  const [windowStart, setStart] = useState(b.windowStart);
  const [windowEnd, setEnd] = useState(b.windowEnd);
  const save = useSave(base, onChange);
  const submit = () =>
    save.mutate({
      perMinute: Number(perMinute),
      finishBy: mode === 'finish' && finishBy ? new Date(finishBy).toISOString() : null,
      windowStart,
      windowEnd,
    });
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>Pace</CardTitle>
        <CardDescription>
          The agent sends a batch every minute, only between your sending hours.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="How to pace">
            {(p) => (
              <Select {...p} value={mode} onChange={(e) => setMode(e.target.value)}>
                <option value="pace">A set number a minute</option>
                <option value="finish">Finish by a date and time</option>
              </Select>
            )}
          </Field>
          {mode === 'pace' ? (
            <Field label="Texts a minute" hint="At most 600 a minute (36,000 an hour).">
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={10}
                  max={600}
                  value={perMinute}
                  onChange={(e) => setPerMinute(e.target.value)}
                />
              )}
            </Field>
          ) : (
            <Field label="Finish by" hint="The agent works out the pace (up to 600 a minute).">
              {(p) => (
                <Input
                  {...p}
                  type="datetime-local"
                  value={finishBy}
                  onChange={(e) => setFinishBy(e.target.value)}
                />
              )}
            </Field>
          )}
          <Field label="Start sending at" hint="Your business’s time zone.">
            {(p) => (
              <Input
                {...p}
                type="time"
                value={windowStart}
                onChange={(e) => setStart(e.target.value)}
              />
            )}
          </Field>
          <Field label="Stop sending at">
            {(p) => (
              <Input
                {...p}
                type="time"
                value={windowEnd}
                onChange={(e) => setEnd(e.target.value)}
              />
            )}
          </Field>
        </div>
        <div className="flex justify-end">
          <Button variant="outline" onClick={submit} loading={save.isPending}>
            Save pace
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function CheckCard({ b, base, onChange, channels }) {
  const { workspace } = useWorkspace();
  const [phone, setPhone] = useState('');
  const [consent, setConsent] = useState(false);
  const [confirmStart, setConfirmStart] = useState(false);
  const check = useQuery({
    queryKey: ['sms-blast-check', b.id],
    queryFn: () => api.get(`${base}/check`),
  });
  const save = useSave(base, onChange);
  const test = useMutation({
    mutationFn: () => api.post(`${base}/test`, { phone }),
    onSuccess: (r) => toast.success(`Test sent to ${r.to}`),
    onError: (e) => toast.error(Object.values(e.fields ?? {})[0] ?? e.message),
  });
  const start = useMutation({
    mutationFn: () =>
      b.status === 'paused'
        ? api.post(`${base}/action`, { action: 'resume' })
        : api.post(`${base}/start`, { consent: true }),
    onSuccess: () => {
      setConfirmStart(false);
      toast.success('The agent has started sending');
      onChange();
    },
    onError: (e) => {
      setConfirmStart(false);
      toast.error(e.message);
    },
  });
  useEffect(() => {
    check.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [b.message, b.stats.total, b.optOutLine, b.perMinute, b.finishBy, b.windowStart, b.windowEnd]);
  const c = check.data;
  return (
    <Card className="min-w-0 self-start">
      <CardHeader>
        <CardTitle>Check and start</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {channels.length > 1 && (
          <Field label="Send on">
            {(p) => (
              <Select
                {...p}
                value={b.channel?.id ?? ''}
                onChange={(e) => save.mutate({ channelId: e.target.value })}
              >
                {channels.map((ch) => (
                  <option key={ch.id} value={ch.id}>
                    {ch.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        {!c ? (
          <Skeleton className="h-40" />
        ) : (
          <>
            <div className="rounded-lg bg-muted p-3 text-sm break-words">{c.sample}</div>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
              <dt className="text-muted-foreground">Numbers</dt>
              <dd className="text-right">{n(c.remaining)}</dd>
              {c.optedOut > 0 && (
                <>
                  <dt className="text-muted-foreground">Opted out (skipped)</dt>
                  <dd className="text-right">{n(c.optedOut)}</dd>
                </>
              )}
              <dt className="text-muted-foreground">Pages each</dt>
              <dd className="text-right">{c.pages}</dd>
              <dt className="text-muted-foreground">SMS pages in all</dt>
              <dd className="text-right">{n(c.totalPages)}</dd>
              <dt className="text-muted-foreground">Pace</dt>
              <dd className="text-right">{n(c.pace)}/min</dd>
              <dt className="text-muted-foreground">Expected to finish</dt>
              <dd className="text-right">{when(c.finishEstimate)}</dd>
              {c.credits && (
                <>
                  <dt className="text-muted-foreground">SMS available</dt>
                  <dd className="text-right">
                    {c.credits.have == null ? 'No limit' : n(c.credits.have)}
                  </dd>
                </>
              )}
            </dl>
            {c.warnings.map((w) => (
              <p key={w} className="text-xs text-warning">
                {w}
              </p>
            ))}
            {c.problems.length > 0 && (
              <Alert variant="warning" title="Before you start">
                <ul className="list-disc pl-4">
                  {c.problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </Alert>
            )}
            {c.credits && !c.credits.enough && (
              <Alert variant="info" title="Not enough SMS for the whole list">
                You have {n(c.credits.have)}; this send needs {n(c.credits.need)}. You can start
                now: the agent waits when they run out and carries on by itself once you{' '}
                <Link
                  to={wsPath(workspace, 'campaigns/bulk-sms')}
                  className="text-primary underline"
                >
                  buy more
                </Link>
                .
              </Alert>
            )}
          </>
        )}
        <div className="flex gap-2">
          <Input
            aria-label="Phone for a test"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="Your phone"
            className="min-w-0"
          />
          <Button
            variant="outline"
            className="shrink-0"
            onClick={() => test.mutate()}
            loading={test.isPending}
            disabled={!phone.trim() || !b.message.trim()}
          >
            Test
          </Button>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={consent}
            onChange={(e) => setConsent(e.target.checked)}
          />
          <span>
            Everyone on this list agreed to get texts from us. (Texting people who didn’t is against
            the law in many countries and gets sender names blocked.)
          </span>
        </label>
        <Button
          className="w-full"
          disabled={!consent || !c || c.problems.some((p) => !p.startsWith('Your plan has'))}
          onClick={() => setConfirmStart(true)}
        >
          <Play className="size-4" /> {b.status === 'paused' ? 'Resume sending' : 'Start sending'}
        </Button>
      </CardContent>
      <ConfirmDialog
        open={confirmStart}
        onClose={() => setConfirmStart(false)}
        onConfirm={() => start.mutate()}
        loading={start.isPending}
        title={b.status === 'paused' ? 'Resume this send?' : 'Start this send?'}
        description={
          c
            ? `${n(c.remaining)} numbers at about ${n(c.pace)} a minute between ${b.windowStart} and ${b.windowEnd}, expected to finish ${when(c.finishEstimate)}.`
            : ''
        }
        confirmLabel={b.status === 'paused' ? 'Resume' : 'Start'}
      />
    </Card>
  );
}

function Progress({ b, base, onChange }) {
  const [stop, setStop] = useState(false);
  const act = useMutation({
    mutationFn: (action) => api.post(`${base}/action`, { action }),
    onSuccess: () => {
      setStop(false);
      onChange();
    },
    onError: (e) => toast.error(e.message),
  });
  const s = b.stats;
  const running = b.status === 'running' || b.status === 'waiting_credits';
  return (
    <Card className="min-w-0">
      <CardContent className="space-y-4 p-5">
        {b.pauseReason && b.status !== 'finished' && (
          <Alert
            variant="warning"
            title={b.status === 'waiting_credits' ? 'Waiting for SMS credits' : 'Paused'}
          >
            {b.pauseReason}
          </Alert>
        )}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-2xl font-semibold">{b.progress}%</span>
              <span className="text-sm text-muted-foreground">
                {n(s.done)} of {n(s.total)} done
              </span>
            </div>
            <Bar value={b.progress} />
            <p className="text-xs text-muted-foreground">
              {b.status === 'finished'
                ? `Finished ${formatDate(b.finishedAt)}`
                : running
                  ? b.sendingNow
                    ? `Sending about ${n(b.pace)} a minute · expected to finish ${when(b.finishEstimate)}`
                    : `Outside sending hours · starts again ${when(b.opensAt)}`
                  : ''}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            {running && (
              <Button variant="outline" onClick={() => act.mutate('pause')} loading={act.isPending}>
                <Pause className="size-4" /> Pause
              </Button>
            )}
            {['running', 'paused', 'waiting_credits'].includes(b.status) && (
              <Button variant="outline" onClick={() => setStop(true)}>
                <Square className="size-4" /> Stop
              </Button>
            )}
            {(s.failed > 0 || s.skipped > 0) && (
              <a href={`/api${base}/failed.csv`} className={buttonVariants({ variant: 'outline' })}>
                <Download className="size-4" /> Not sent (CSV)
              </a>
            )}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <Mini label="Sent" value={s.sent + s.delivered} />
          <Mini label="Delivered" value={s.delivered} />
          <Mini label="Failed" value={s.failed} />
          <Mini label="Opted out" value={s.skipped} />
          <Mini label="Still to go" value={s.pending + s.sending} />
        </div>
        {b.errors?.length > 0 && (
          <div className="text-sm">
            <p className="font-medium">Why texts failed</p>
            <ul className="text-muted-foreground">
              {b.errors.map((e) => (
                <li key={e.error} className="break-words">
                  {n(e.count)} × {e.error}
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
      <ConfirmDialog
        open={stop}
        onClose={() => setStop(false)}
        onConfirm={() => act.mutate('cancel')}
        loading={act.isPending}
        destructive
        title="Stop this send for good?"
        description={`${n(s.pending)} people who haven’t had the text yet won’t get it. Pause instead if you may continue later.`}
        confirmLabel="Stop"
      />
    </Card>
  );
}

function Mini({ label, value }) {
  return (
    <div className="rounded-lg border border-border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-lg font-semibold">{n(value)}</p>
    </div>
  );
}

function LogCard({ b }) {
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Bot className="size-4" /> What the agent did
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="space-y-2 text-sm">
          {b.log.map((l) => (
            <li key={`${l.at}${l.text}`} className="flex gap-3">
              <span className="w-28 shrink-0 text-xs text-muted-foreground">{when(l.at)}</span>
              <span
                className={
                  l.kind === 'warn' ? 'text-warning' : l.kind === 'success' ? 'text-success' : ''
                }
              >
                {l.text}
              </span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
