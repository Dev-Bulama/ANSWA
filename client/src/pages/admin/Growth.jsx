import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, Input, Switch, Textarea } from '@/components/ui/form';
import { Alert, Badge, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';

const errorToast = (e) => toast.error(Object.values(e.fields ?? {})[0] ?? e.message);

/** Search workspaces by name and pick the house one (saved straight away). */
function HousePicker({ house, value, onPick, saving }) {
  const [term, setTerm] = useState('');
  const found = useQuery({
    queryKey: ['admin-house-search', term],
    queryFn: () => api.get(`/admin/workspaces?per=8&q=${encodeURIComponent(term)}`),
    enabled: term.trim().length >= 2,
  });
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">House workspace</p>
      {house ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge variant="success">{house.name}</Badge>
          <span className="text-xs text-muted-foreground">ID {value}</span>
          <Button size="sm" variant="ghost" disabled={saving} onClick={() => onPick(null)}>
            Clear
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">None chosen yet.</p>
      )}
      <Field label="Find a workspace by name" hint="Type at least 2 letters, then click it.">
        {(p) => (
          <Input
            {...p}
            value={term}
            placeholder="e.g. Zatai"
            onChange={(e) => setTerm(e.target.value)}
          />
        )}
      </Field>
      {term.trim().length >= 2 && (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {found.isLoading ? (
            <li className="px-3 py-2 text-sm text-muted-foreground">Searching…</li>
          ) : !found.data?.rows?.length ? (
            <li className="px-3 py-2 text-sm text-muted-foreground">
              No workspace with that name.
            </li>
          ) : (
            found.data.rows.map((w) => (
              <li key={w.id} className="flex items-center justify-between gap-2 px-3 py-2">
                <span className="min-w-0 truncate text-sm">
                  {w.name} <span className="text-muted-foreground">· {w.plan?.name}</span>
                </span>
                <Button
                  size="sm"
                  className="shrink-0"
                  variant={w.id === value ? 'default' : 'outline'}
                  disabled={saving || w.id === value}
                  onClick={() => {
                    onPick(w);
                    setTerm('');
                  }}
                >
                  {w.id === value ? 'Chosen' : 'Use this one'}
                </Button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}

const codes = (v) =>
  String(v ?? '')
    .split(/[\s,]+/)
    .map((c) => c.trim().toUpperCase())
    .filter((c) => /^[A-Z]{2}$/.test(c));
/** D-194: the two country lists back into rules; countries removed from both are switched off. */
function publishedRules(s, before = {}) {
  const out = Object.fromEntries(Object.keys(before).map((k) => [k, 'off']));
  for (const c of codes(s.published)) out[c] = 'published';
  for (const c of codes(s.corporate)) out[c] = 'corporate';
  return out;
}

export default function AdminGrowth() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin-growth'], queryFn: () => api.get('/admin/growth') });
  const [s, setS] = useState(null);
  const [braveKey, setBraveKey] = useState('');
  const [googleKey, setGoogleKey] = useState('');
  useEffect(() => {
    if (q.data) {
      const pub = q.data.settings.publishedCountries ?? {};
      const of = (rule) =>
        Object.entries(pub)
          .filter(([, v]) => v === rule)
          .map(([k]) => k)
          .join(', ');
      setS({
        ...q.data.settings,
        blocked: q.data.settings.blockedCountries.join(', '),
        published: of('published'),
        corporate: of('corporate'),
      });
    }
  }, [q.data]);
  const put = useMutation({
    mutationFn: (body) => api.put('/admin/growth', body),
    onSuccess: (r) => {
      qc.setQueryData(['admin-growth'], r);
      setBraveKey('');
      setGoogleKey('');
      toast.success('Saved');
    },
    onError: errorToast,
  });
  const agent = useMutation({
    mutationFn: ({ id, action }) => api.post(`/admin/growth/agents/${id}/${action}`),
    onSuccess: (r) => qc.setQueryData(['admin-growth'], r),
    onError: errorToast,
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data || !s) return <Skeleton className="h-96 rounded-xl" />;
  const set = (p) => setS({ ...s, ...p });
  const save = () =>
    put.mutate({
      enabled: s.enabled,
      houseWorkspaceId: s.houseWorkspaceId || null,
      dailyCap: s.dailyCap,
      discoveryBatch: s.discoveryBatch,
      discoveryEveryHours: s.discoveryEveryHours,
      minFitScore: s.minFitScore,
      visibilityBait: s.visibilityBait !== false,
      blockedCountries: s.blocked
        .split(/[\s,]+/)
        .map((c) => c.trim().toUpperCase())
        .filter(Boolean),
      publishedCountries: publishedRules(s, q.data.settings.publishedCountries),
      brave: { enabled: s.brave.enabled },
      ...(braveKey ? { braveApiKey: braveKey } : {}),
      google: { enabled: s.google?.enabled !== false },
      ...(googleKey ? { googleApiKey: googleKey } : {}),
    });
  const paused = q.data.settings.globalPaused;
  return (
    <div>
      <PageHeader
        title="Growth Agent"
        description="AI prospecting for every workspace: finds businesses, writes to them, follows up and hands over the ones who respond."
        actions={
          <Button
            variant={paused ? 'default' : 'outline'}
            loading={put.isPending}
            onClick={() => put.mutate({ globalPaused: !paused })}
          >
            {paused ? 'Resume all agents' : 'Pause all agents'}
          </Button>
        }
      />
      {paused && (
        <Alert variant="warning" title="All agents are paused" className="mb-4">
          No agent finds businesses or sends email until you resume.
        </Alert>
      )}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Our own agent</CardTitle>
            <CardDescription>
              Pick the workspace that markets this platform. Set it up like any customer: Business
              Email to send from, then the Growth Agent page.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <HousePicker
              house={q.data.house}
              value={s.houseWorkspaceId}
              onPick={(w) => put.mutate({ houseWorkspaceId: w ? w.id : null })}
              saving={put.isPending}
            />
            {q.data.house && (
              <Link
                className={buttonVariants({ variant: 'outline' })}
                to={`/app/w/${q.data.house.id}/growth`}
              >
                Open {q.data.house.name}’s Growth Agent
              </Link>
            )}
          </CardContent>
        </Card>
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Limits and sources</CardTitle>
            <CardDescription>
              Businesses come from OpenStreetMap (free). Brave Search adds more when a key is set.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between gap-4">
              <p className="text-sm font-medium">Growth Agent available to workspaces</p>
              <Switch label="Enabled" checked={s.enabled} onChange={(v) => set({ enabled: v })} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Max emails a day per agent">
                {(p) => (
                  <Input
                    {...p}
                    type="number"
                    value={s.dailyCap}
                    onChange={(e) => set({ dailyCap: Number(e.target.value) })}
                  />
                )}
              </Field>
              <Field label="Minimum fit score (0–100)">
                {(p) => (
                  <Input
                    {...p}
                    type="number"
                    value={s.minFitScore}
                    onChange={(e) => set({ minFitScore: Number(e.target.value) })}
                  />
                )}
              </Field>
              <div className="sm:col-span-2">
                <Switch
                  label="Ask an AI assistant about each prospect and mention the answer in the first email (one short AI call per prospect)"
                  checked={s.visibilityBait !== false}
                  onChange={(v) => set({ visibilityBait: v })}
                />
              </div>
              <Field label="Businesses per search">
                {(p) => (
                  <Input
                    {...p}
                    type="number"
                    value={s.discoveryBatch}
                    onChange={(e) => set({ discoveryBatch: Number(e.target.value) })}
                  />
                )}
              </Field>
              <Field label="Search every (hours)">
                {(p) => (
                  <Input
                    {...p}
                    type="number"
                    value={s.discoveryEveryHours}
                    onChange={(e) => set({ discoveryEveryHours: Number(e.target.value) })}
                  />
                )}
              </Field>
            </div>
            <Field
              label="Countries we never cold-email"
              hint="Two-letter codes. These require prior consent for marketing email (EU/EEA, UK, Canada, Australia, South Africa…). The two lists below let published business addresses through in some of them."
            >
              {(p) => (
                <Textarea
                  {...p}
                  rows={3}
                  value={s.blocked}
                  onChange={(e) => set({ blocked: e.target.value })}
                />
              )}
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field
                label="Allowed: address on their own website"
                hint="Canada (CASL), Australia, New Zealand: a relevant email to an address the business publishes itself. Wins over the list above."
              >
                {(p) => (
                  <Input
                    {...p}
                    value={s.published}
                    onChange={(e) => set({ published: e.target.value })}
                  />
                )}
              </Field>
              <Field
                label="Allowed: companies on their own domain"
                hint="UK (PECR): companies only, never sole traders or personal mailboxes."
              >
                {(p) => (
                  <Input
                    {...p}
                    value={s.corporate}
                    onChange={(e) => set({ corporate: e.target.value })}
                  />
                )}
              </Field>
            </div>
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-medium">Use Google Places first</p>
                <p className="text-xs text-muted-foreground">
                  Most reliable source of businesses with websites. OpenStreetMap (free) tops it up
                  and is used when there is no key.
                </p>
              </div>
              <Switch
                label="Google Places"
                checked={s.google?.enabled !== false}
                onChange={(v) => set({ google: { ...s.google, enabled: v } })}
              />
            </div>
            <Field
              label="Google Places API key"
              hint={
                q.data.googleKeySet
                  ? 'A key is saved. Type a new one to replace it.'
                  : 'Google Cloud console → enable “Places API (New)” → Credentials → API key (restrict it to that API). Google bills after its monthly free usage.'
              }
            >
              {(p) => (
                <Input
                  {...p}
                  type="password"
                  autoComplete="off"
                  value={googleKey}
                  onChange={(e) => setGoogleKey(e.target.value)}
                />
              )}
            </Field>
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-medium">Use Brave Search</p>
                <p className="text-xs text-muted-foreground">
                  Needed for buyer posts and intent search, and adds more businesses. Needs the key
                  below and this switch on.
                </p>
              </div>
              <Switch
                label="Brave Search"
                checked={s.brave.enabled}
                onChange={(v) => set({ brave: { ...s.brave, enabled: v } })}
              />
            </div>
            <Field
              label="Brave Search API key"
              hint={
                q.data.braveKeySet ? 'A key is saved. Type a new one to replace it.' : 'Optional.'
              }
            >
              {(p) => (
                <Input
                  {...p}
                  type="password"
                  autoComplete="off"
                  value={braveKey}
                  onChange={(e) => setBraveKey(e.target.value)}
                />
              )}
            </Field>
            <Button onClick={save} loading={put.isPending}>
              Save
            </Button>
          </CardContent>
        </Card>
      </div>

      <Card className="mt-4">
        <CardHeader>
          <CardTitle>Agents</CardTitle>
        </CardHeader>
        <CardContent>
          {!q.data.agents.length ? (
            <p className="text-sm text-muted-foreground">
              No workspace has set up a Growth Agent yet.
            </p>
          ) : (
            <Table>
              <THead>
                <TR>
                  <TH>Workspace</TH>
                  <TH>Status</TH>
                  <TH>Found</TH>
                  <TH>Sent (week)</TH>
                  <TH>Responded</TH>
                  <TH className="text-right">Actions</TH>
                </TR>
              </THead>
              <TBody>
                {q.data.agents.map((a) => (
                  <TR key={a.id}>
                    <TD className="max-w-xs">
                      <p className="truncate font-medium">
                        {a.workspace} {a.house && <Badge>House</Badge>}
                      </p>
                      {a.lastError && (
                        <p className="truncate text-xs text-warning">{a.lastError}</p>
                      )}
                    </TD>
                    <TD>
                      <Badge
                        variant={
                          a.adminPaused
                            ? 'danger'
                            : a.status === 'running'
                              ? 'success'
                              : 'secondary'
                        }
                      >
                        {a.adminPaused ? 'Paused by staff' : a.status}
                      </Badge>
                    </TD>
                    <TD>{a.stats.found}</TD>
                    <TD>
                      {a.stats.emailsThisWeek}{' '}
                      <span className="text-muted-foreground">/ {a.stats.emailsSent}</span>
                    </TD>
                    <TD>
                      {a.stats.responded}{' '}
                      <span className="text-muted-foreground">({a.stats.responseRate}%)</span>
                    </TD>
                    <TD className="text-right">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          agent.mutate({ id: a.id, action: a.adminPaused ? 'resume' : 'pause' })
                        }
                      >
                        {a.adminPaused ? 'Lift pause' : 'Pause'}
                      </Button>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
