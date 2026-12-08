import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Pause, Play, Search, Send, Sparkles, UserPlus } from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import {
  Alert,
  Badge,
  EmptyState,
  ErrorState,
  PageHeader,
  Skeleton,
  Stat,
} from '@/components/ui/misc';
import { Pagination, Table, TableSkeleton, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Tabs } from '@/components/ui/tabs';

const STATUS = {
  found: ['Checking', 'secondary'],
  qualified: ['Ready', 'default'],
  contacting: ['Contacting', 'default'],
  replied: ['Replied', 'success'],
  clicked: ['Clicked', 'success'],
  converted: ['Won', 'success'],
  unsubscribed: ['Unsubscribed', 'outline'],
  bounced: ['Bounced', 'danger'],
  finished: ['No response', 'secondary'],
  skipped: ['Skipped', 'outline'],
};

const AGENT = {
  setup: ['Not started', 'secondary'],
  running: ['Running', 'success'],
  paused: ['Paused', 'warning'],
};

const errorToast = (e) => toast.error(Object.values(e.fields ?? {})[0] ?? e.message);

export default function Growth() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const base = `/w/${workspace.id}/growth`;
  const [tab, setTab] = useState(null);
  const q = useQuery({ queryKey: ['growth', workspace.id], queryFn: () => api.get(base) });
  const toggle = useMutation({
    mutationFn: (action) => api.post(`${base}/${action}`),
    onSuccess: (r, action) => {
      qc.setQueryData(['growth', workspace.id], r);
      toast.success(action === 'resume' ? 'Growth Agent is running' : 'Growth Agent paused');
    },
    onError: errorToast,
  });
  const find = useMutation({
    mutationFn: () => api.post(`${base}/discover`),
    onSuccess: () => {
      toast.success('Looking for businesses now. New prospects appear in a few minutes.');
      qc.invalidateQueries({ queryKey: ['growth'] });
    },
    onError: errorToast,
  });

  const sendNow = useMutation({
    mutationFn: () => api.post(`${base}/send-now`),
    onSuccess: (r) => {
      qc.setQueryData(['growth', workspace.id], r);
      qc.invalidateQueries({ queryKey: ['growth', workspace.id] });
      const { sent = 0, pending = 0 } = r.result ?? {};
      if (r.error) toast.error(r.error);
      else if (sent) toast.success(`Sending ${sent} email${sent === 1 ? '' : 's'} now.`);
      else if (pending)
        toast.success(
          `${pending} email${pending === 1 ? ' is' : 's are'} waiting for your approval.`,
        );
      else if (r.result?.capped)
        toast.error('Today’s sending limit is reached. More go out tomorrow.');
      else toast('Nobody is due an email right now.');
      if (pending) setTab('approvals');
    },
    onError: errorToast,
  });

  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />;
  const { agent, stats, sending } = q.data;
  const current =
    tab ?? (agent.status === 'setup' ? 'setup' : stats.pendingApproval ? 'approvals' : 'prospects');
  const [label, variant] = AGENT[agent.status];

  return (
    <div>
      <PageHeader
        title="Growth Agent"
        description="Finds businesses that need what you sell, writes to them personally, follows up, and hands you the ones who respond."
        actions={
          <>
            <Badge variant={variant} className="self-center">
              {label}
            </Badge>
            {agent.status === 'running' ? (
              <>
                <Button variant="outline" onClick={() => find.mutate()} loading={find.isPending}>
                  <Search className="size-4" /> Find businesses now
                </Button>
                <Button
                  variant="outline"
                  onClick={() => toggle.mutate('pause')}
                  loading={toggle.isPending}
                >
                  <Pause className="size-4" /> Pause
                </Button>
              </>
            ) : (
              <Button
                onClick={() => toggle.mutate('resume')}
                loading={toggle.isPending}
                disabled={agent.adminPaused || agent.missing.length > 0}
              >
                <Play className="size-4" /> {agent.status === 'setup' ? 'Start' : 'Resume'}
              </Button>
            )}
          </>
        }
      />

      <div className="mb-4 space-y-3">
        {agent.platformPaused && (
          <Alert variant="warning" title="Paused for everyone">
            The platform team has paused all Growth Agents for now. Yours picks up again
            automatically.
          </Alert>
        )}
        {agent.adminPaused && (
          <Alert variant="danger" title="Paused by the platform team">
            Contact support to turn your Growth Agent back on.
          </Alert>
        )}
        {agent.status !== 'running' && agent.missing.length > 0 && (
          <Alert title="Before you start">
            <ul className="list-disc pl-5">
              {agent.missing.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </Alert>
        )}
        {agent.status === 'paused' && agent.pauseReason && !agent.adminPaused && (
          <Alert variant="warning" title="Paused">
            {agent.pauseReason}
          </Alert>
        )}
        {agent.lastError && (
          <Alert variant="warning" title="Something needs attention">
            {agent.lastError}
          </Alert>
        )}
        {agent.status === 'running' && sending && !sending.open && (
          <Alert
            title="Emails go out during business hours"
            action={
              <Button
                size="sm"
                variant="outline"
                onClick={() => sendNow.mutate()}
                loading={sendNow.isPending}
              >
                <Send className="size-4" /> Send now
              </Button>
            }
          >
            The agent writes on weekdays between 08:00 and 18:00 ({sending.timezone}), when people
            read their email.
            {sending.nextAt &&
              ` Next: ${new Date(sending.nextAt).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}.`}{' '}
            Press Send now to write to everyone who is due right away.
          </Alert>
        )}
      </div>

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Businesses found" value={stats.found} />
        <Stat label="Contacted" value={stats.contacted} />
        <Stat
          label="Responded"
          value={stats.responded}
          hint={`${stats.responseRate}% response rate`}
        />
        <Stat
          label="Emails this week"
          value={stats.emailsThisWeek}
          hint={`${stats.emailsSent} in total`}
        />
        <Stat label="Waiting for approval" value={stats.pendingApproval} />
      </div>

      <Tabs
        className="mb-4"
        value={current}
        onChange={setTab}
        tabs={[
          { value: 'approvals', label: 'To approve', count: stats.pendingApproval },
          { value: 'prospects', label: 'Prospects', count: stats.found },
          { value: 'setup', label: 'Setup' },
        ]}
      />
      {current === 'approvals' && <Approvals base={base} />}
      {current === 'prospects' && <Prospects base={base} />}
      {current === 'setup' && <Setup base={base} data={q.data} />}
    </div>
  );
}

function Approvals({ base }) {
  const { workspace } = useWorkspace();
  const q = useQuery({
    queryKey: ['growth', workspace.id, 'messages'],
    queryFn: () => api.get(`${base}/messages`),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data) return <Skeleton className="h-64 rounded-xl" />;
  if (!q.data.messages.length)
    return (
      <EmptyState
        icon={Send}
        title="Nothing to approve"
        description="New emails appear here for you to check before they go out. Turn off approval in Setup to let the agent send on its own."
      />
    );
  return (
    <div className="space-y-4">
      {q.data.messages.map((m) => (
        <Draft key={m.id} base={base} m={m} />
      ))}
    </div>
  );
}

function Draft({ base, m }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [subject, setSubject] = useState(m.subject);
  const [body, setBody] = useState(m.body);
  const [showPreview, setShowPreview] = useState(false);
  const done = (msg) => {
    toast.success(msg);
    qc.invalidateQueries({ queryKey: ['growth', workspace.id] });
  };
  const send = useMutation({
    mutationFn: () => api.post(`${base}/messages/${m.id}/approve`, { subject, body }),
    onSuccess: () => done(`Sent to ${m.prospect.name}`),
    onError: errorToast,
  });
  const discard = useMutation({
    mutationFn: () => api.post(`${base}/messages/${m.id}/discard`),
    onSuccess: () => done(`We won’t write to ${m.prospect.name}`),
    onError: errorToast,
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 truncate">{m.prospect.name}</span>
          <Badge variant="secondary">Email {m.step}</Badge>
          {m.aiWritten && <Badge variant="outline">AI written</Badge>}
        </CardTitle>
        <CardDescription className="break-all">
          {m.prospect.email}
          {m.prospect.website && (
            <>
              {' · '}
              <a href={m.prospect.website} target="_blank" rel="noreferrer" className="underline">
                {m.prospect.website.replace(/^https?:\/\//, '')}
              </a>
            </>
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Field label="Subject">
          {(p) => <Input {...p} value={subject} onChange={(e) => setSubject(e.target.value)} />}
        </Field>
        <Field
          label="Message"
          hint="{{link}} becomes your tracked link. Your signature and an unsubscribe link are added below."
        >
          {(p) => (
            <Textarea {...p} rows={8} value={body} onChange={(e) => setBody(e.target.value)} />
          )}
        </Field>
        {showPreview && (
          <pre className="whitespace-pre-wrap rounded-lg bg-muted p-3 font-sans text-sm">
            {m.preview}
          </pre>
        )}
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => send.mutate()} loading={send.isPending}>
            <Send className="size-4" /> Send
          </Button>
          <Button variant="outline" onClick={() => setShowPreview(!showPreview)}>
            {showPreview ? 'Hide preview' : 'Preview as sent'}
          </Button>
          <Button variant="ghost" onClick={() => discard.mutate()} loading={discard.isPending}>
            Don’t contact
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

/** Paste the user's own contacts: the agent writes to them too (no fit check, same safety rules). */
function AddContacts({ base, onClose }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const add = useMutation({
    mutationFn: () => api.post(`${base}/prospects`, { text }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['growth', workspace.id] });
      const extra = [
        r.duplicates ? `${r.duplicates} already on your list` : '',
        r.invalid.length ? `${r.invalid.length} without an email address` : '',
        r.overLimit ? `${r.overLimit} over this month’s limit` : '',
      ].filter(Boolean);
      toast.success(
        `Added ${r.added} contact${r.added === 1 ? '' : 's'}${extra.length ? ` (${extra.join(', ')})` : ''}. The agent writes to them next.`,
      );
      onClose();
    },
  });
  const n = text.split(/\n/).filter((l) => l.includes('@')).length;
  return (
    <Dialog
      open
      onClose={onClose}
      title="Add your own contacts"
      description="People or businesses you know or have met. The agent writes to them personally, follows up, and stops when they reply or unsubscribe."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => add.mutate()} loading={add.isPending} disabled={!n}>
            Add {n || ''} contact{n === 1 ? '' : 's'}
          </Button>
        </>
      }
    >
      <Field
        label="Email addresses"
        error={
          add.error?.fields?.text ??
          (add.error && !add.error.fields?.text ? add.error.message : null)
        }
        hint="One per line. Add a name or website after a comma if you like, e.g. “ada@shop.com, Ada, shop.com”. Only add people who’d expect to hear from you."
      >
        {(p) => (
          <Textarea
            {...p}
            rows={8}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={'ada@lekkibakes.com, Ada\nhello@primehomes.ng\nTunde <tunde@example.com>'}
          />
        )}
      </Field>
    </Dialog>
  );
}

function Prospects({ base }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const params = new URLSearchParams({ page: String(page) });
  if (status) params.set('status', status);
  if (search.trim()) params.set('q', search.trim());
  const q = useQuery({
    queryKey: ['growth', workspace.id, 'prospects', status, search, page],
    queryFn: () => api.get(`${base}/prospects?${params}`),
    placeholderData: (prev) => prev,
  });
  const act = useMutation({
    mutationFn: ({ id, action }) => api.patch(`${base}/prospects/${id}`, { action }),
    onSuccess: (_, { action }) => {
      toast.success(action === 'exclude' ? 'Removed from the list' : 'Marked as won');
      qc.invalidateQueries({ queryKey: ['growth', workspace.id] });
    },
    onError: errorToast,
  });
  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            aria-label="Search prospects"
            placeholder="Search by name or email"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
          <Select
            aria-label="Status"
            className="sm:w-56"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All</option>
            <option value="responded">Responded</option>
            {Object.entries(STATUS).map(([k, [l]]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </Select>
          <Button variant="outline" className="shrink-0" onClick={() => setAdding(true)}>
            <UserPlus className="size-4" /> Add contacts
          </Button>
        </div>
        {adding && <AddContacts base={base} onClose={() => setAdding(false)} />}
        {q.error ? (
          <ErrorState error={q.error} onRetry={q.refetch} />
        ) : !q.data ? (
          <TableSkeleton cols={5} />
        ) : !q.data.prospects.length ? (
          <EmptyState
            icon={Search}
            title="No prospects yet"
            description="Once the agent is running, businesses it finds show up here. You can also add people you know with “Add contacts”."
            action={
              <Button variant="outline" onClick={() => setAdding(true)}>
                <UserPlus className="size-4" /> Add contacts
              </Button>
            }
          />
        ) : (
          <>
            <Table>
              <THead>
                <TR>
                  <TH>Business</TH>
                  <TH>Fit</TH>
                  <TH>Status</TH>
                  <TH>Emails</TH>
                  <TH className="text-right">Actions</TH>
                </TR>
              </THead>
              <TBody>
                {q.data.prospects.map((p) => {
                  const [l, v] = STATUS[p.status];
                  return (
                    <TR key={p.id}>
                      <TD className="min-w-0 max-w-xs">
                        <p className="truncate font-medium">{p.name}</p>
                        <p className="truncate text-xs text-muted-foreground">
                          {[p.categoryLabel, p.city, p.email].filter(Boolean).join(' · ')}
                        </p>
                        <Badge variant={v} className="mt-1 sm:hidden">
                          {l}
                        </Badge>
                      </TD>
                      <TD title={p.fitReason ?? ''}>{p.fitScore ?? '—'}</TD>
                      <TD>
                        <Badge variant={v} title={p.skipReason ?? undefined}>
                          {l}
                        </Badge>
                        {p.skipReason && (
                          <p className="mt-1 text-xs text-muted-foreground">{p.skipReason}</p>
                        )}
                      </TD>
                      <TD>{p.step}</TD>
                      <TD className="text-right">
                        <div className="flex justify-end gap-1">
                          {p.threadId && (
                            <Link
                              className={buttonVariants({ size: 'sm', variant: 'ghost' })}
                              to={`/app/w/${workspace.id}/email/t/${p.threadId}`}
                            >
                              Thread
                            </Link>
                          )}
                          {['qualified', 'contacting', 'found'].includes(p.status) && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => act.mutate({ id: p.id, action: 'exclude' })}
                            >
                              Exclude
                            </Button>
                          )}
                          {['replied', 'clicked'].includes(p.status) && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => act.mutate({ id: p.id, action: 'converted' })}
                            >
                              Mark won
                            </Button>
                          )}
                        </div>
                      </TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
            <Pagination page={page} per={50} total={q.data.total} onPage={setPage} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

function Setup({ base, data }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const cats = useQuery({
    queryKey: ['growth-categories'],
    queryFn: () => api.get(`${base}/categories`),
    staleTime: Infinity,
  });
  const [s, setS] = useState(null);
  const [places, setPlaces] = useState('');
  const [errors, setErrors] = useState({});
  useEffect(() => {
    setS(data.agent.settings);
    setPlaces(data.agent.settings.places.join('\n'));
  }, [data.agent.settings]);
  const save = useMutation({
    mutationFn: () =>
      api.put(base, {
        offer: s.offer,
        link: s.link,
        idealCustomer: s.idealCustomer,
        categories: s.categories,
        places: places
          .split(/\n|;/)
          .map((x) => x.trim())
          .filter(Boolean),
        senderName: s.senderName,
        signature: s.signature,
        reason: s.reason,
        approval: s.approval,
        dailyCap: s.dailyCap,
        steps: s.steps,
        addressId: s.addressId,
      }),
    onSuccess: (r) => {
      setErrors({});
      qc.setQueryData(['growth', workspace.id], r);
      toast.success('Growth Agent settings saved');
    },
    onError: (e) => {
      setErrors(e.fields ?? {});
      errorToast(e);
    },
  });
  const suggest = useMutation({
    mutationFn: () =>
      api.post(`${base}/suggest`, { offer: s.offer, idealCustomer: s.idealCustomer }),
    onSuccess: ({ suggestion: x }) => {
      setS((cur) => ({
        ...cur,
        offer: x.offer,
        idealCustomer: x.idealCustomer || cur.idealCustomer,
        // Keep the owner's own picks; only fill categories when none are chosen yet.
        categories: cur.categories.length ? cur.categories : x.categories,
      }));
      toast.success(
        x.aiWritten
          ? 'Suggestion added. Edit it as you like, then Save.'
          : 'A starting point is filled in. Edit it to match your business, then Save.',
      );
    },
    onError: errorToast,
  });
  if (!s) return null;
  const set = (p) => setS({ ...s, ...p });
  const toggleCat = (k) =>
    set({
      categories: s.categories.includes(k)
        ? s.categories.filter((c) => c !== k)
        : [...s.categories, k],
    });
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <Card className="min-w-0">
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3 sm:flex-nowrap">
            <div className="min-w-0 flex-1">
              <CardTitle>What you sell, and to whom</CardTitle>
              <CardDescription>
                The agent uses this to pick businesses and write about their needs.
              </CardDescription>
            </div>
            <Button
              variant="outline"
              size="sm"
              className="shrink-0"
              onClick={() => suggest.mutate()}
              loading={suggest.isPending}
            >
              <Sparkles className="size-4" />
              {s.offer?.trim() ? 'Improve with AI' : 'Write with AI'}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <Field
            label="What you offer"
            error={errors.offer}
            hint="One or two sentences, in plain words."
          >
            {(p) => (
              <Textarea
                {...p}
                rows={3}
                value={s.offer}
                onChange={(e) => set({ offer: e.target.value })}
              />
            )}
          </Field>
          <Field
            label="Link people should visit"
            error={errors.link}
            hint="Your website, a booking page or a sign-up page."
          >
            {(p) => (
              <Input
                {...p}
                type="url"
                placeholder="https://"
                value={s.link}
                onChange={(e) => set({ link: e.target.value })}
              />
            )}
          </Field>
          <Field
            label="Your ideal customer"
            optional
            hint="E.g. “restaurants and clinics that get lots of WhatsApp enquiries”."
          >
            {(p) => (
              <Input
                {...p}
                value={s.idealCustomer}
                onChange={(e) => set({ idealCustomer: e.target.value })}
              />
            )}
          </Field>
          <fieldset className="min-w-0">
            <legend className="mb-2 text-sm font-medium">Kinds of businesses to find</legend>
            <div className="flex flex-wrap gap-2">
              {(cats.data?.categories ?? []).map((c) => (
                <button
                  key={c.key}
                  type="button"
                  aria-pressed={s.categories.includes(c.key)}
                  onClick={() => toggleCat(c.key)}
                  className={`rounded-full border px-3 py-1 text-sm ${s.categories.includes(c.key) ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground'}`}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </fieldset>
          <Field
            label="Where to look"
            error={errors.places}
            hint="One city or area per line, with its state or country, e.g. “Ikeja, Lagos” or “Austin, Texas”. A whole country or state is only searched around its centre, so list cities. Countries that need prior consent for cold email (UK, EU, Canada, Australia, South Africa) are skipped."
          >
            {(p) => (
              <Textarea
                {...p}
                rows={3}
                value={places}
                onChange={(e) => setPlaces(e.target.value)}
              />
            )}
          </Field>
        </CardContent>
      </Card>

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>Sending</CardTitle>
          <CardDescription>
            Emails go out from your Business Email, so replies land in your inbox.{' '}
            {!data.addresses.length && (
              <Link className="underline" to={`/app/w/${workspace.id}/email`}>
                Set up Business Email first.
              </Link>
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Field label="Send from" error={errors.addressId}>
            {(p) => (
              <Select
                {...p}
                value={s.addressId ?? ''}
                onChange={(e) => set({ addressId: e.target.value || null })}
              >
                <option value="">Choose an address</option>
                {data.addresses.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.address}
                    {a.ready ? '' : ' (not ready to send yet)'}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Sign emails as" hint="E.g. “Ada from Bright Agency”.">
              {(p) => (
                <Input
                  {...p}
                  value={s.senderName}
                  onChange={(e) => set({ senderName: e.target.value })}
                />
              )}
            </Field>
            <Field label="Emails per day" hint="Start low: new domains build trust slowly.">
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={1}
                  max={200}
                  value={s.dailyCap}
                  onChange={(e) => set({ dailyCap: Number(e.target.value) || 1 })}
                />
              )}
            </Field>
          </div>
          <Field
            label="Signature"
            optional
            hint="Name, company, phone and postal address (required by anti-spam laws in many countries)."
          >
            {(p) => (
              <Textarea
                {...p}
                rows={3}
                value={s.signature}
                onChange={(e) => set({ signature: e.target.value })}
              />
            )}
          </Field>
          <Field
            label="Why they’re getting the email"
            optional
            hint="Shown next to the unsubscribe link."
          >
            {(p) => (
              <Input
                {...p}
                placeholder="your business contact details are published online"
                value={s.reason}
                onChange={(e) => set({ reason: e.target.value })}
              />
            )}
          </Field>
          <Field
            label="Emails per business"
            hint="The first email plus follow-ups, spread over about two weeks. We stop as soon as they reply or click."
          >
            {(p) => (
              <Select
                {...p}
                value={s.steps}
                onChange={(e) => set({ steps: Number(e.target.value) })}
              >
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm font-medium">Approve each email before it’s sent</p>
              <p className="text-xs text-muted-foreground">
                Recommended until you trust what the agent writes.
              </p>
            </div>
            <Switch
              label="Approve each email"
              checked={s.approval}
              onChange={(v) => set({ approval: v })}
            />
          </div>
          <Button onClick={() => save.mutate()} loading={save.isPending}>
            Save
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
