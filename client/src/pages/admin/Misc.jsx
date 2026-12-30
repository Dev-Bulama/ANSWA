import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, Inbox, ListChecks, RotateCcw, Search, Trash2, X } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate, formatMoney, formatNumber, timeAgo, describeUserAgent } from '@/lib/utils';
import { useAdminList } from '@/hooks/useAdminList';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Switch, Textarea } from '@/components/ui/form';
import { Button } from '@/components/ui/button';
import { Alert, Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Pagination, Table, TableSkeleton, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Tabs } from '@/components/ui/tabs';
import { Dialog } from '@/components/ui/dialog';

// ---- Plans ----------------------------------------------------------------------
const LIMIT_LABELS = {
  bots: 'Bots',
  seats: 'Team seats',
  ai_messages: 'AI messages / mo',
  kb_pages: 'KB pages',
  kb_files: 'KB files',
  channels: 'Channels',
  phone_numbers: 'Phone numbers',
  voice_minutes: 'Voice minutes',
  voice_minutes_ng: 'Nigerian line minutes (empty = shared)',
  image_credits: 'Image credits',
  sms_messages: 'SMS through us / mo',
  campaign_emails: 'Campaign emails / mo (empty = unlimited)',
  ad_campaigns: 'WhatsApp ads at once (empty = unlimited, 0 = none)',
  google_review_replies: 'Google review replies / mo (empty = unlimited)',
  monitors: 'Monitors',
  email_domains: 'Email domains',
  email_addresses: 'Email addresses',
  emails_per_day: 'Emails a day',
  email_storage_mb: 'Email storage (MB)',
  client_workspaces: 'Client workspaces',
  email_templates: 'Own Growth Agent email templates (1 = included, 0 = not)',
  orders_box: 'Orders box on their own website (1 = included, 0 = not)',
};

// Growth Agent limits (D-123): yearly subscribers can get more. Empty yearly = same as monthly.
const GROWTH_LIMITS = [
  ['growth_prospects', 'New prospects a month', 'Empty = unlimited, 0 = not included'],
  ['growth_daily_emails', 'Agent emails a day', 'Empty = no plan cap, 0 = not included'],
  // D-214: the SMS sending agent (large sends in batches).
  ['sms_blast_numbers', 'SMS agent numbers a month', 'Empty = unlimited, 0 = not included'],
];
const GROWTH_KEYS = GROWTH_LIMITS.flatMap(([k]) => [k, `${k}_yearly`]);
const growthSummary = (l) => {
  if (l.growth_prospects === 0 || l.growth_prospects === undefined) return ['Not included'];
  const fmt = (v) => (v == null ? 'unlimited' : formatNumber(v));
  const line = (y) => {
    const pick = (k) => (y && l[`${k}_yearly`] != null ? l[`${k}_yearly`] : l[k]);
    const d = pick('growth_daily_emails');
    return `${y ? 'Yearly' : 'Monthly'}: ${fmt(pick('growth_prospects'))} prospects${d != null ? `, ${fmt(d)} emails/day` : ''}`;
  };
  return [line(false), line(true)];
};

const major = (v) => (v ? v / 100 : 0);
function PlanEditor({ plan, onClose }) {
  const qc = useQueryClient();
  const [f, setF] = useState(() => ({
    name: plan.name,
    tagline: plan.tagline ?? '',
    prices: {
      NGN: { monthly: major(plan.prices.NGN?.monthly), yearly: major(plan.prices.NGN?.yearly) },
      USD: { monthly: major(plan.prices.USD?.monthly), yearly: major(plan.prices.USD?.yearly) },
    },
    limits: { ...plan.limits },
    highlights: (plan.highlights ?? []).join('\n'),
    trialDays: plan.trialDays,
    isPublic: plan.isPublic,
  }));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const setPrice = (c, k, v) =>
    setF({ ...f, prices: { ...f.prices, [c]: { ...f.prices[c], [k]: v } } });
  const save = async () => {
    setSaving(true);
    try {
      const toMinor = (v) => Math.round(Number(v || 0) * 100);
      await api.put(`/admin/plans/${plan.code}`, {
        name: f.name,
        tagline: f.tagline || null,
        prices: Object.fromEntries(
          ['NGN', 'USD'].map((c) => [
            c,
            { monthly: toMinor(f.prices[c].monthly), yearly: toMinor(f.prices[c].yearly) },
          ]),
        ),
        limits: Object.fromEntries(
          Object.entries(f.limits)
            .filter(([k]) => LIMIT_LABELS[k] || GROWTH_KEYS.includes(k))
            .map(([k, v]) => [k, v === '' || v == null ? null : Number(v)]),
        ),
        highlights: f.highlights
          .split('\n')
          .map((x) => x.trim())
          .filter(Boolean),
        trialDays: Number(f.trialDays) || 0,
        isPublic: f.isPublic,
      });
      toast.success('Plan saved');
      qc.invalidateQueries({ queryKey: ['admin-plans'] });
      onClose();
    } catch (e) {
      setErrors(e.fields ?? {});
      toast.error(e.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open
      size="lg"
      onClose={onClose}
      title={`Edit ${plan.name}`}
      description="Price changes apply to new subscriptions and the next renewal of existing ones."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} loading={saving}>
            Save plan
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" error={errors.name}>
            {(p) => (
              <Input {...p} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
            )}
          </Field>
          <Field label="Free trial (days)">
            {(p) => (
              <Input
                {...p}
                type="number"
                min={0}
                max={90}
                value={f.trialDays}
                onChange={(e) => setF({ ...f, trialDays: e.target.value })}
              />
            )}
          </Field>
          <Field label="Tagline" className="sm:col-span-2">
            {(p) => (
              <Input
                {...p}
                value={f.tagline}
                onChange={(e) => setF({ ...f, tagline: e.target.value })}
              />
            )}
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {['NGN', 'USD'].flatMap((c) =>
            ['monthly', 'yearly'].map((k) => (
              <Field key={c + k} label={`${c} ${k}`}>
                {(p) => (
                  <Input
                    {...p}
                    type="number"
                    min={0}
                    value={f.prices[c][k]}
                    onChange={(e) => setPrice(c, k, e.target.value)}
                  />
                )}
              </Field>
            )),
          )}
        </div>
        <fieldset className="min-w-0">
          <legend className="mb-2 text-sm font-medium">Limits (empty = unlimited)</legend>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {Object.keys(LIMIT_LABELS).map((k) => (
              <Field key={k} label={LIMIT_LABELS[k]}>
                {(p) => (
                  <Input
                    {...p}
                    type="number"
                    min={0}
                    value={f.limits[k] ?? ''}
                    onChange={(e) => setF({ ...f, limits: { ...f.limits, [k]: e.target.value } })}
                  />
                )}
              </Field>
            ))}
          </div>
        </fieldset>
        <fieldset className="min-w-0 rounded-lg border p-3">
          <legend className="px-1 text-sm font-medium">Growth Agent and SMS agent</legend>
          <p className="mb-3 text-xs text-muted-foreground">
            What this plan's agents may do. Yearly subscribers get the yearly numbers; leave a
            yearly box empty to use the monthly number.
          </p>
          <div className="space-y-3">
            {GROWTH_LIMITS.map(([k, label, hint]) => (
              <div key={k} className="grid min-w-0 grid-cols-2 gap-3">
                {[
                  [k, `${label} (monthly)`, hint],
                  [`${k}_yearly`, `${label} (yearly)`, 'Empty = same as monthly'],
                ].map(([key, l, h]) => (
                  <Field key={key} label={l} hint={h}>
                    {(p) => (
                      <Input
                        {...p}
                        type="number"
                        min={0}
                        value={f.limits[key] ?? ''}
                        onChange={(e) =>
                          setF({ ...f, limits: { ...f.limits, [key]: e.target.value } })
                        }
                      />
                    )}
                  </Field>
                ))}
              </div>
            ))}
          </div>
        </fieldset>
        <Field label="Highlights (one per line)">
          {(p) => (
            <Textarea
              {...p}
              rows={3}
              value={f.highlights}
              onChange={(e) => setF({ ...f, highlights: e.target.value })}
            />
          )}
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <Switch
            label="Shown on the pricing page"
            checked={f.isPublic}
            onChange={(v) => setF({ ...f, isPublic: v })}
          />{' '}
          Shown on the pricing page
        </label>
      </div>
    </Dialog>
  );
}

export function AdminPlans() {
  const [editing, setEditing] = useState(null);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['admin-plans'],
    queryFn: () => api.get('/admin/plans'),
  });
  return (
    <div>
      <PageHeader
        title="Plans"
        description="Prices are in NGN and USD. Coupons, add-ons and gateways are under Billing."
      />
      {error ? (
        <ErrorState error={error} onRetry={refetch} />
      ) : isLoading ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {data.plans.map((p) => (
            <Card key={p.code}>
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <CardTitle>{p.name}</CardTitle>
                  <div className="flex items-center gap-2">
                    <Badge variant="secondary">{p.workspaces} workspaces</Badge>
                    <Button size="sm" variant="outline" onClick={() => setEditing(p)}>
                      Edit
                    </Button>
                  </div>
                </div>
                <CardDescription>{p.tagline}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-2 gap-2 text-sm">
                  {['NGN', 'USD'].map((c) => (
                    <div key={c} className="rounded-lg bg-muted p-2.5">
                      <p className="text-xs text-muted-foreground">{c} monthly / yearly</p>
                      <p className="font-semibold">{formatMoney(p.prices[c].monthly, c)}</p>
                      <p className="text-xs text-muted-foreground">
                        {formatMoney(p.prices[c].yearly, c)} / yr
                      </p>
                    </div>
                  ))}
                </div>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm">
                  {Object.entries(p.limits)
                    .filter(([k]) => LIMIT_LABELS[k])
                    .map(([k, v]) => (
                      <div key={k} className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">{LIMIT_LABELS[k]}</dt>
                        <dd className="font-medium">{formatNumber(v)}</dd>
                      </div>
                    ))}
                  <div className="col-span-2 flex justify-between gap-2">
                    <dt className="text-muted-foreground">Growth Agent</dt>
                    <dd className="text-right font-medium">
                      {growthSummary(p.limits).map((x) => (
                        <span key={x} className="block">
                          {x}
                        </span>
                      ))}
                    </dd>
                  </div>
                </dl>
                <p className="text-xs text-muted-foreground">
                  {p.trialDays ? `${p.trialDays}-day free trial` : 'No trial'}
                </p>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      {editing && <PlanEditor plan={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

// ---- Feature flags ------------------------------------------------------------------
export function AdminFlags() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ['admin-flags'],
    queryFn: () => api.get('/admin/flags'),
  });
  const update = async (key, patch) => {
    try {
      await api.patch(`/admin/flags/${key}`, patch);
      qc.invalidateQueries({ queryKey: ['admin-flags'] });
      qc.invalidateQueries({ queryKey: ['bootstrap'] });
      toast.success('Flag updated');
    } catch (e) {
      toast.error(e.message);
    }
  };
  return (
    <div>
      <PageHeader
        title="Feature flags"
        description="Turn modules on or off for everyone, or show them as “Coming Soon”. Per-plan rules arrive with billing."
      />
      <Card>
        {isLoading ? (
          <TableSkeleton />
        ) : (
          <ul className="divide-y divide-border">
            {data.flags.map((f) => (
              <li key={f.key} className="flex flex-wrap items-center gap-4 px-5 py-3.5">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{f.label}</p>
                  <p className="font-mono text-xs text-muted-foreground">{f.key}</p>
                </div>
                <label className="flex items-center gap-2 text-sm text-muted-foreground">
                  Coming soon{' '}
                  <Switch
                    checked={f.comingSoon}
                    onChange={(v) => update(f.key, { comingSoon: v })}
                    label={`${f.label} coming soon`}
                  />
                </label>
                <label className="flex items-center gap-2 text-sm text-muted-foreground">
                  Enabled{' '}
                  <Switch
                    checked={f.enabled}
                    onChange={(v) => update(f.key, { enabled: v })}
                    label={`${f.label} enabled`}
                  />
                </label>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

// ---- Email templates ------------------------------------------------------------------
function TemplateEditor({ template, onClose }) {
  const qc = useQueryClient();
  const [subject, setSubject] = useState(template.subject);
  const [body, setBody] = useState(template.bodyHtml);
  const [saving, setSaving] = useState(false);
  const { data: preview, refetch } = useQuery({
    queryKey: ['tpl-preview', template.key],
    queryFn: () => api.get(`/admin/email-templates/${template.key}/preview`),
  });
  const save = async () => {
    setSaving(true);
    try {
      await api.put(`/admin/email-templates/${template.key}`, { subject, bodyHtml: body });
      toast.success('Template saved');
      qc.invalidateQueries({ queryKey: ['admin-templates'] });
      refetch();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setSaving(false);
    }
  };
  const reset = async () => {
    await api.post(`/admin/email-templates/${template.key}/reset`);
    toast.success('Restored the default');
    qc.invalidateQueries({ queryKey: ['admin-templates'] });
    onClose();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={template.name}
      size="xl"
      description={`Variables: ${(template.variables ?? []).map((v) => `{{${v}}}`).join(' ')}  ·  {{{button}}} renders the action button`}
      footer={
        <>
          <Button variant="ghost" onClick={reset}>
            Restore default
          </Button>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button onClick={save} loading={saving}>
            Save
          </Button>
        </>
      }
    >
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-3">
          <Field label="Subject">
            {(a) => <Input {...a} value={subject} onChange={(e) => setSubject(e.target.value)} />}
          </Field>
          <Field label="Body (HTML)">
            {(a) => (
              <Textarea
                {...a}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                rows={14}
                className="font-mono text-xs"
              />
            )}
          </Field>
        </div>
        <div>
          <p className="mb-1.5 text-sm font-medium">Preview (saved version, sample data)</p>
          <p className="mb-2 truncate text-sm text-muted-foreground">{preview?.subject}</p>
          <iframe
            title="Email preview"
            sandbox=""
            srcDoc={preview?.html ?? ''}
            className="h-96 w-full rounded-lg border border-border bg-white"
          />
        </div>
      </div>
    </Dialog>
  );
}

export function AdminEmailTemplates() {
  const { data, isLoading } = useQuery({
    queryKey: ['admin-templates'],
    queryFn: () => api.get('/admin/email-templates'),
  });
  const [editing, setEditing] = useState(null);
  return (
    <div>
      <PageHeader
        title="Email templates"
        description="System emails sent by the platform. Branding and layout are applied automatically."
      />
      <Card>
        {isLoading ? (
          <TableSkeleton />
        ) : (
          <ul className="divide-y divide-border">
            {data.templates.map((t) => (
              <li key={t.key} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{t.name}</p>
                  <p className="truncate text-sm text-muted-foreground">{t.subject}</p>
                </div>
                <span className="text-xs text-muted-foreground">
                  Updated {timeAgo(t.updatedAt)}
                </span>
                <Button variant="outline" size="sm" onClick={() => setEditing(t)}>
                  Edit
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {editing && <TemplateEditor template={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

// ---- Jobs ------------------------------------------------------------------------------
const JOB_VARIANT = {
  pending: 'secondary',
  running: 'default',
  done: 'success',
  failed: 'warning',
  dead: 'danger',
};

export function AdminJobs() {
  const list = useAdminList('/admin/jobs');
  const qc = useQueryClient();
  const act = async (id, action) => {
    try {
      if (action === 'retry') await api.post(`/admin/jobs/${id}/retry`);
      else await api.del(`/admin/jobs/${id}`);
      toast.success(action === 'retry' ? 'Job queued again' : 'Job deleted');
      qc.invalidateQueries({ queryKey: ['/admin/jobs'] });
    } catch (e) {
      toast.error(e.message);
    }
  };
  const counts = list.data?.counts ?? {};
  return (
    <div>
      <PageHeader
        title="Job queue"
        description="Background work: emails, crawls, scans, campaigns. Dead jobs failed every retry and can be re-queued."
      />
      <Card>
        <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
          <Tabs
            className="border-0"
            value={list.status}
            onChange={list.setStatus}
            tabs={[
              { value: '', label: 'All' },
              ...['pending', 'running', 'done', 'dead'].map((s) => ({
                value: s,
                label: s[0].toUpperCase() + s.slice(1),
                count: counts[s] ?? 0,
              })),
            ]}
          />
          <div className="relative sm:w-64">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              value={list.q}
              onChange={(e) => list.setQ(e.target.value)}
              placeholder="Job name"
              className="pl-9"
              aria-label="Search jobs"
            />
          </div>
        </div>
        {list.isLoading ? (
          <TableSkeleton />
        ) : list.data.rows.length === 0 ? (
          <div className="p-4">
            <EmptyState icon={ListChecks} title="No jobs here" description="The queue is clear." />
          </div>
        ) : (
          <>
            <Table>
              <THead>
                <tr>
                  <TH>Job</TH>
                  <TH>Status</TH>
                  <TH className="hidden md:table-cell">Attempts</TH>
                  <TH className="hidden lg:table-cell">Run at</TH>
                  <TH className="text-right">Actions</TH>
                </tr>
              </THead>
              <TBody>
                {list.data.rows.map((j) => (
                  <TR key={j.id}>
                    <TD>
                      <p className="font-mono text-xs font-medium">{j.name}</p>
                      <p className="text-xs text-muted-foreground">
                        #{j.id} · {j.queue}
                      </p>
                      {j.lastError && (
                        <p
                          className="mt-1 max-w-md truncate text-xs text-danger"
                          title={j.lastError}
                        >
                          {j.lastError}
                        </p>
                      )}
                    </TD>
                    <TD>
                      <Badge variant={JOB_VARIANT[j.status]} className="capitalize">
                        {j.status}
                      </Badge>
                    </TD>
                    <TD className="hidden md:table-cell">
                      {j.attempts}/{j.maxAttempts}
                    </TD>
                    <TD className="hidden text-muted-foreground lg:table-cell">
                      {formatDate(j.runAt, { time: true })}
                    </TD>
                    <TD className="text-right">
                      <div className="flex justify-end gap-1">
                        {['dead', 'failed'].includes(j.status) && (
                          <Button size="sm" variant="outline" onClick={() => act(j.id, 'retry')}>
                            <RotateCcw /> Retry
                          </Button>
                        )}
                        {j.status !== 'running' && (
                          <Button
                            size="icon"
                            variant="ghost"
                            onClick={() => act(j.id, 'delete')}
                            aria-label={`Delete job ${j.id}`}
                          >
                            <Trash2 />
                          </Button>
                        )}
                      </div>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
            <Pagination
              page={list.page}
              per={list.data.per}
              total={list.data.total}
              onPage={list.setPage}
            />
          </>
        )}
      </Card>
    </div>
  );
}

// ---- Logs ------------------------------------------------------------------------------
function LogTable({ kind }) {
  const list = useAdminList(`/admin/logs/${kind}`);
  const [preview, setPreview] = useState(null);
  const openPreview = async (id) => {
    try {
      setPreview(await api.get(`/admin/logs/emails/${id}/preview`));
    } catch {
      toast.error('No preview stored for this email (only Demo Mode emails keep one).');
    }
  };
  return (
    <Card>
      <div className="p-4">
        <div className="relative sm:w-72">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            value={list.q}
            onChange={(e) => list.setQ(e.target.value)}
            placeholder="Search"
            className="pl-9"
            aria-label="Search logs"
          />
        </div>
      </div>
      {list.isLoading ? (
        <TableSkeleton />
      ) : list.data.rows.length === 0 ? (
        <div className="p-4">
          <EmptyState icon={Inbox} title="Nothing logged yet" />
        </div>
      ) : (
        <>
          <Table>
            {kind === 'audit' && (
              <>
                <THead>
                  <tr>
                    <TH>Action</TH>
                    <TH className="hidden md:table-cell">Actor</TH>
                    <TH className="hidden lg:table-cell">Workspace</TH>
                    <TH>When</TH>
                  </tr>
                </THead>
                <TBody>
                  {list.data.rows.map((r) => (
                    <TR key={r.id}>
                      <TD>
                        <code className="text-xs font-medium">{r.action}</code>
                        {r.target_type && (
                          <p className="text-xs text-muted-foreground">
                            {r.target_type} {r.target_id}
                          </p>
                        )}
                        {r.impersonator && (
                          <Badge variant="warning" className="mt-1">
                            via {r.impersonator}
                          </Badge>
                        )}
                      </TD>
                      <TD className="hidden md:table-cell">{r.actor ?? 'system'}</TD>
                      <TD className="hidden lg:table-cell">{r.workspace ?? '—'}</TD>
                      <TD className="whitespace-nowrap text-muted-foreground">
                        {timeAgo(r.created_at)}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </>
            )}
            {kind === 'errors' && (
              <>
                <THead>
                  <tr>
                    <TH>Error</TH>
                    <TH className="hidden md:table-cell">Request</TH>
                    <TH>When</TH>
                  </tr>
                </THead>
                <TBody>
                  {list.data.rows.map((r) => (
                    <TR key={r.id}>
                      <TD>
                        <p className="font-medium text-danger">{r.message}</p>
                        <p className="font-mono text-xs text-muted-foreground">{r.request_id}</p>
                      </TD>
                      <TD className="hidden font-mono text-xs md:table-cell">
                        {r.method} {r.path}
                      </TD>
                      <TD className="whitespace-nowrap text-muted-foreground">
                        {timeAgo(r.created_at)}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </>
            )}
            {kind === 'emails' && (
              <>
                <THead>
                  <tr>
                    <TH>Email</TH>
                    <TH className="hidden md:table-cell">Driver</TH>
                    <TH>Status</TH>
                    <TH className="hidden sm:table-cell">When</TH>
                  </tr>
                </THead>
                <TBody>
                  {list.data.rows.map((r) => (
                    <TR key={r.id} className="cursor-pointer" onClick={() => openPreview(r.id)}>
                      <TD>
                        <p className="max-w-xs truncate font-medium">{r.subject}</p>
                        <p className="text-xs text-muted-foreground">
                          {r.to_email} · {r.template}
                        </p>
                        {r.error && <p className="text-xs text-danger">{r.error}</p>}
                      </TD>
                      <TD className="hidden md:table-cell">
                        <Badge variant="outline">{r.driver}</Badge>
                      </TD>
                      <TD>
                        <Badge
                          variant={r.status === 'sent' ? 'success' : 'danger'}
                          className="capitalize"
                        >
                          {r.status}
                        </Badge>
                      </TD>
                      <TD className="hidden whitespace-nowrap text-muted-foreground sm:table-cell">
                        {timeAgo(r.created_at)}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </>
            )}
            {kind === 'logins' && (
              <>
                <THead>
                  <tr>
                    <TH>Account</TH>
                    <TH className="hidden md:table-cell">Device</TH>
                    <TH>Result</TH>
                    <TH className="hidden sm:table-cell">When</TH>
                  </tr>
                </THead>
                <TBody>
                  {list.data.rows.map((r) => (
                    <TR key={r.id}>
                      <TD>
                        <p className="font-medium">{r.email}</p>
                        <p className="text-xs text-muted-foreground">{r.ip}</p>
                      </TD>
                      <TD className="hidden md:table-cell">{describeUserAgent(r.user_agent)}</TD>
                      <TD>
                        {r.success ? (
                          <Badge variant="success">
                            <Check className="size-3" /> {r.reason === '2fa' ? '2FA' : 'OK'}
                          </Badge>
                        ) : (
                          <Badge variant="danger">
                            <X className="size-3" /> {r.reason ?? 'Failed'}
                          </Badge>
                        )}
                      </TD>
                      <TD className="hidden whitespace-nowrap text-muted-foreground sm:table-cell">
                        {timeAgo(r.created_at)}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </>
            )}
          </Table>
          <Pagination
            page={list.page}
            per={list.data.per}
            total={list.data.total}
            onPage={list.setPage}
          />
        </>
      )}
      <Dialog
        open={Boolean(preview)}
        onClose={() => setPreview(null)}
        title={preview?.subject}
        size="lg"
      >
        <iframe
          title="Email preview"
          sandbox=""
          srcDoc={preview?.html ?? ''}
          className="h-[60vh] w-full rounded-lg border border-border bg-white"
        />
      </Dialog>
    </Card>
  );
}

export function AdminLogs() {
  const [tab, setTab] = useState('audit');
  return (
    <div>
      <PageHeader title="Logs" description="Audit trail, errors, outgoing email and sign-ins." />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'audit', label: 'Audit log' },
          { value: 'errors', label: 'Errors' },
          { value: 'emails', label: 'Emails' },
          { value: 'logins', label: 'Sign-ins' },
        ]}
      />
      <LogTable key={tab} kind={tab} />
    </div>
  );
}

// ---- Contact messages --------------------------------------------------------------------
export function AdminMessages() {
  const list = useAdminList('/admin/contact-messages');
  return (
    <div>
      <PageHeader
        title="Contact messages"
        description="Sent from the Contact page on the marketing site."
      />
      <Card>
        {list.isLoading ? (
          <TableSkeleton />
        ) : list.data.rows.length === 0 ? (
          <div className="p-4">
            <EmptyState icon={Inbox} title="No messages yet" />
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {list.data.rows.map((m) => (
              <li key={m.id} className="space-y-1 px-5 py-4">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium">{m.name}</p>
                  <a href={`mailto:${m.email}`} className="text-sm text-primary hover:underline">
                    {m.email}
                  </a>
                  {m.company && (
                    <span className="text-sm text-muted-foreground">· {m.company}</span>
                  )}
                  {m.status === 'new' && <Badge>New</Badge>}
                  <span className="ml-auto text-xs text-muted-foreground">
                    {timeAgo(m.created_at)}
                  </span>
                </div>
                <p className="whitespace-pre-wrap text-sm text-muted-foreground">{m.message}</p>
              </li>
            ))}
          </ul>
        )}
        {list.data && (
          <Pagination
            page={list.page}
            per={list.data.per}
            total={list.data.total}
            onPage={list.setPage}
          />
        )}
      </Card>
    </div>
  );
}

// ---- System ------------------------------------------------------------------------------
function bytes(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`;
}

function Row({ label, children }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium">{children}</dd>
    </div>
  );
}

/** Daily database backups (D-077): list, back up now, download. Owner-only on the server. */
function BackupsCard() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['admin-backups'],
    queryFn: () => api.get('/admin/system/backups'),
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      await api.post('/admin/system/backups');
      toast.success('Backup written');
      qc.invalidateQueries({ queryKey: ['admin-backups'] });
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="min-w-0">
      <CardHeader className="flex-row items-start justify-between gap-2">
        <div>
          <CardTitle>Backups</CardTitle>
          <CardDescription>
            A full database backup runs every day; the last 7 are kept on the server.
          </CardDescription>
        </div>
        <Button size="sm" onClick={run} loading={busy} disabled={Boolean(q.error)}>
          Back up now
        </Button>
      </CardHeader>
      <CardContent>
        {q.error ? (
          <p className="text-sm text-muted-foreground">
            Only the platform owner can manage backups.
          </p>
        ) : !q.data ? (
          <Skeleton className="h-20" />
        ) : !q.data.backups.length ? (
          <p className="text-sm text-muted-foreground">No backups yet.</p>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {q.data.backups.map((b) => (
              <li key={b.name} className="flex items-center justify-between gap-2 py-2">
                <span className="min-w-0 truncate font-mono text-xs">{b.name}</span>
                <span className="flex shrink-0 items-center gap-3">
                  <span className="text-muted-foreground">{bytes(b.size)}</span>
                  <a
                    href={`/api/admin/system/backups/${b.name}`}
                    className="text-primary hover:underline"
                  >
                    Download
                  </a>
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs text-muted-foreground">
          Keep a copy off the server too (see DEPLOY.md). Backups contain all customer data: store
          them safely.
        </p>
      </CardContent>
    </Card>
  );
}

export function AdminSystem() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['admin-system'],
    queryFn: () => api.get('/admin/system'),
    refetchInterval: 15_000,
  });
  const [transport, setTransport] = useState(null);
  useEffect(() => {
    import('@/lib/socket').then(({ getSocket }) => {
      const s = getSocket();
      const report = () => setTransport(s.io.engine?.transport?.name ?? null);
      report();
      s.on('connect', report);
      s.io.engine?.on('upgrade', report);
    });
  }, []);
  if (error) return <ErrorState error={error} onRetry={refetch} />;
  if (isLoading) return <Skeleton className="h-96 rounded-xl" />;
  const rt = data.realtime;
  return (
    <div>
      <PageHeader
        title="System"
        description="Health of this deployment. Refreshes every 15 seconds."
      />
      <StorageWarning check={data.storage.check} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Application</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="divide-y divide-border">
              <Row label="Version">{data.version}</Row>
              <Row label="Environment">
                <Badge variant={data.env === 'production' ? 'success' : 'secondary'}>
                  {data.env}
                </Badge>
              </Row>
              <Row label="Node.js">{data.node}</Row>
              <Row label="Uptime">
                {Math.floor(data.uptimeSeconds / 3600)}h{' '}
                {Math.floor((data.uptimeSeconds % 3600) / 60)}m
              </Row>
              <Row label="Memory">{data.memoryMb} MB</Row>
              <Row label="Demo Mode">
                {data.demo.active ? (
                  <Badge variant="warning">On ({data.demo.mocks.join(', ')})</Badge>
                ) : (
                  <Badge variant="success">Off</Badge>
                )}
              </Row>
            </dl>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Database & storage</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="divide-y divide-border">
              <Row label="Engine">
                {data.database.engine} {data.database.version.split('-')[0]}
              </Row>
              <Row label="SKIP LOCKED">
                {data.database.skipLocked ? (
                  <Badge variant="success">Supported</Badge>
                ) : (
                  <Badge variant="warning">Fallback mode</Badge>
                )}
              </Row>
              <Row label="Database size">
                {bytes(data.database.bytes)} · {data.database.tables} tables
              </Row>
              <Row label="Storage driver">{data.storage.driver}</Row>
              <Row label="Stored files">
                {formatNumber(data.storage.files)} · {bytes(data.storage.bytes)}
              </Row>
            </dl>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Real-time (Socket.IO)</CardTitle>
            <CardDescription>
              Whether real WebSockets work on this host, or only long-polling.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="divide-y divide-border">
              <Row label="Your connection">
                {transport ? (
                  <Badge variant={transport === 'websocket' ? 'success' : 'warning'}>
                    {transport}
                  </Badge>
                ) : (
                  '—'
                )}
              </Row>
              <Row label="WebSockets on this host">
                {rt.websocketWorks == null ? (
                  'Not tested yet'
                ) : rt.websocketWorks ? (
                  <Badge variant="success">Working</Badge>
                ) : (
                  <Badge variant="warning">Polling only</Badge>
                )}
              </Row>
              <Row label="Connected clients">{rt.connectedClients}</Row>
              <Row label="Upgrades to WebSocket">{rt.upgrades}</Row>
            </dl>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Scheduler & queue</CardTitle>
            <CardDescription>
              Backup cron for hPanel: POST {data.cronEndpoint} every minute.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="divide-y divide-border">
              {data.cron.map((c) => (
                <Row key={c.task} label={c.task}>
                  {timeAgo(c.lastRunAt)}{' '}
                  <span className="text-xs font-normal text-muted-foreground">({c.source})</span>
                </Row>
              ))}
              <Row label="Jobs">
                {Object.entries(data.jobs)
                  .map(([k, v]) => `${v} ${k}`)
                  .join(' · ') || 'empty'}
              </Row>
              <Row label="Voice gateway">{data.voiceGateway.mode}</Row>
            </dl>
          </CardContent>
        </Card>
        <BackupsCard />
      </div>
    </div>
  );
}

/** Uploads or backups that a redeploy would delete (D-086), and files left behind after switching to S3/R2. */
function StorageWarning({ check }) {
  if (!check) return null;
  const cloud = check.driver === 's3';
  const missing = !cloud && check.missing > 0;
  const risky = missing || check.filesInsideApp || check.backupsInsideApp;
  return (
    <>
      {check.onServer > 0 && <MoveToCloud count={check.onServer} />}
      {check.lost > 0 && (
        <Alert
          variant="warning"
          title={`${formatNumber(check.lost)} files were lost before they could be moved`}
          className="mb-6"
        >
          <span className="block break-words">
            They were deleted from the server (usually by a redeploy) before cloud storage was set
            up, so they can’t be recovered. Upload those logos and product photos again, and
            regenerate any images.
          </span>
        </Alert>
      )}
      {risky && (
        <Alert
          variant={missing ? 'danger' : 'warning'}
          title={
            missing
              ? `${check.missing} of the last ${check.checked} uploaded files are missing from disk`
              : 'A redeploy will delete uploaded files'
          }
          className="mb-6"
        >
          <span className="block break-words">
            {check.filesInsideApp &&
              `Uploads (logos, product photos, generated images) are saved in ${check.localPath}, inside the app folder, which your host replaces on every deploy. `}
            {check.backupsInsideApp &&
              `Backups are in ${check.backupDir}, also inside the app folder. `}
            Fix: in Admin → Settings → Storage switch to an S3-compatible bucket (e.g. Cloudflare
            R2), or set STORAGE_LOCAL_PATH and BACKUP_DIR in your environment to folders outside the
            app folder, then restart. Files already lost need to be uploaded or generated again.
          </span>
        </Alert>
      )}
    </>
  );
}

/** Copy files saved on the server before the switch to S3/R2 into the bucket, 100 at a time. */
function MoveToCloud({ count }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const move = async () => {
    setBusy(true);
    let moved = 0;
    let missing = 0;
    try {
      for (;;) {
        const r = await api.post('/admin/system/storage/move');
        moved += r.moved;
        missing += r.missing;
        if (!r.remaining || r.moved + r.missing === 0) break;
      }
      toast.success(
        `Moved ${formatNumber(moved)} files to cloud storage` +
          (missing ? `. ${formatNumber(missing)} were already gone from the server.` : '.'),
      );
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
      qc.invalidateQueries({ queryKey: ['admin-system'] });
    }
  };
  return (
    <Alert
      variant="warning"
      title={`${formatNumber(count)} files are still on the server`}
      className="mb-6"
    >
      <span className="block break-words">
        They were uploaded before you switched to cloud storage. They still show while they’re on
        the server, but the next redeploy deletes them. Move them to your bucket now.
      </span>
      <Button className="mt-3" size="sm" onClick={move} loading={busy}>
        Move files to cloud storage
      </Button>
    </Alert>
  );
}
