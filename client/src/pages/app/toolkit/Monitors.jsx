import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, Plus } from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Switch } from '@/components/ui/form';
import { EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { MonitorState, TYPE_LABEL, ToolkitTabs, pct } from './common';

const TYPES = [
  ['http', 'Website up', 'Alerts you when the page stops loading or gets slow.'],
  [
    'keyword',
    'Word on page',
    'Alerts you when a word disappears (or appears), like “Add to cart”.',
  ],
  ['ssl', 'SSL certificate', 'Warns 30, 14, 7 and 1 days before it expires.'],
  ['domain', 'Domain expiry', 'Warns before your domain registration runs out.'],
];
const INTERVALS = [1, 5, 15, 30, 60, 720, 1440];
const label = (m) =>
  m >= 60 ? `${m / 60} hour${m === 60 ? '' : 's'}` : `${m} minute${m === 1 ? '' : 's'}`;

function Row({ label: l, hint, checked, onChange }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <p className="text-sm font-medium">{l}</p>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      <Switch label={l} checked={checked} onChange={onChange} />
    </div>
  );
}

export function MonitorDialog({ sites, site: fixedSite, monitor, minInterval = 5, onClose }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const editing = Boolean(monitor);
  const firstSite = fixedSite ?? sites?.find((s) => s.verified);
  const [f, setF] = useState(() =>
    monitor
      ? {
          siteId: null,
          name: monitor.name,
          type: monitor.type,
          url: monitor.url,
          keyword: monitor.keyword ?? '',
          keywordMode: monitor.keywordMode,
          intervalMin: monitor.intervalS / 60,
          retries: monitor.retries,
          thresholdMs: monitor.thresholdMs ?? '',
          alerts: monitor.alerts,
        }
      : {
          siteId: firstSite?.id ?? '',
          name: 'Homepage',
          type: 'http',
          url: firstSite?.homeUrl ?? '',
          keyword: '',
          keywordMode: 'present',
          intervalMin: Math.max(5, minInterval),
          retries: 2,
          thresholdMs: '',
          alerts: {
            team: true,
            email: true,
            sms: false,
            whatsapp: false,
            webhook: true,
            contacts: [],
            escalateAfterMin: 15,
          },
        },
  );
  const [errors, setErrors] = useState({});
  const set = (patch) => setF((x) => ({ ...x, ...patch }));
  const setAlerts = (patch) => setF((x) => ({ ...x, alerts: { ...x.alerts, ...patch } }));
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: f.name,
        url: f.url,
        keyword: f.type === 'keyword' ? f.keyword : null,
        keywordMode: f.keywordMode,
        intervalMin: Number(f.intervalMin),
        retries: Number(f.retries),
        thresholdMs: f.type === 'http' && f.thresholdMs ? Number(f.thresholdMs) : null,
        alerts: { ...f.alerts, contacts: f.alerts.contacts.filter((c) => c.email || c.phone) },
      };
      return editing
        ? api.patch(`/w/${workspace.id}/toolkit/monitors/${monitor.id}`, body)
        : api.post(`/w/${workspace.id}/toolkit/monitors`, {
            ...body,
            siteId: f.siteId,
            type: f.type,
          });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['toolkit-monitors', workspace.id] });
      qc.invalidateQueries({ queryKey: ['toolkit-site', workspace.id] });
      qc.invalidateQueries({ queryKey: ['toolkit-monitor', workspace.id] });
      qc.invalidateQueries({ queryKey: ['toolkit', workspace.id] });
      onClose();
    },
    onError: (e) => setErrors({ ...e.fields, form: e.message }),
  });
  const contacts = f.alerts.contacts.length ? f.alerts.contacts : [];
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={editing ? `Edit ${monitor.name}` : 'Add a monitor'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} loading={save.isPending}>
            {editing ? 'Save' : 'Start monitoring'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {errors.form && (
          <p className="text-sm text-danger" role="alert">
            {errors.form}
          </p>
        )}
        {!editing && !fixedSite && (
          <Field label="Website">
            {(p) => (
              <Select
                {...p}
                value={f.siteId}
                onChange={(e) => {
                  const s = sites.find((x) => x.id === e.target.value);
                  set({ siteId: e.target.value, url: s?.homeUrl ?? f.url });
                }}
              >
                {sites
                  .filter((s) => s.verified)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.domain}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
        )}
        {!editing && (
          <fieldset className="grid min-w-0 gap-2 sm:grid-cols-2">
            <legend className="mb-2 text-sm font-medium">What to watch</legend>
            {TYPES.map(([v, l, d]) => (
              <label
                key={v}
                className="flex cursor-pointer gap-3 rounded-lg border border-border p-3 has-[:checked]:border-primary has-[:checked]:bg-primary/5"
              >
                <input
                  type="radio"
                  name="type"
                  value={v}
                  checked={f.type === v}
                  onChange={() =>
                    set({
                      type: v,
                      name: l === 'Website up' ? 'Homepage' : l,
                      intervalMin: ['ssl', 'domain'].includes(v) ? 720 : Math.max(5, minInterval),
                    })
                  }
                  className="mt-1"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{l}</span>
                  <span className="block text-xs text-muted-foreground">{d}</span>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" error={errors.name}>
            {(p) => <Input {...p} value={f.name} onChange={(e) => set({ name: e.target.value })} />}
          </Field>
          <Field label="Page address" error={errors.url}>
            {(p) => (
              <Input
                {...p}
                type="url"
                value={f.url}
                onChange={(e) => set({ url: e.target.value })}
              />
            )}
          </Field>
          {f.type === 'keyword' && (
            <>
              <Field label="Word or phrase" error={errors.keyword}>
                {(p) => (
                  <Input
                    {...p}
                    value={f.keyword}
                    onChange={(e) => set({ keyword: e.target.value })}
                    placeholder="Add to cart"
                  />
                )}
              </Field>
              <Field label="Alert me when it is">
                {(p) => (
                  <Select
                    {...p}
                    value={f.keywordMode}
                    onChange={(e) => set({ keywordMode: e.target.value })}
                  >
                    <option value="present">Missing from the page</option>
                    <option value="absent">Showing on the page</option>
                  </Select>
                )}
              </Field>
            </>
          )}
          <Field
            label="Check every"
            hint={minInterval > 1 ? `Your plan checks at most every ${label(minInterval)}.` : null}
          >
            {(p) => (
              <Select
                {...p}
                value={f.intervalMin}
                onChange={(e) => set({ intervalMin: Number(e.target.value) })}
              >
                {INTERVALS.filter((m) => m >= minInterval || m === f.intervalMin).map((m) => (
                  <option key={m} value={m}>
                    {label(m)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field
            label="Confirm before alerting"
            hint="Re-checks 30 seconds apart, so a blip doesn’t wake you."
          >
            {(p) => (
              <Select
                {...p}
                value={f.retries}
                onChange={(e) => set({ retries: Number(e.target.value) })}
              >
                {[0, 1, 2, 3].map((n) => (
                  <option key={n} value={n}>
                    {n === 0 ? 'Alert on the first failure' : `${n} more check${n > 1 ? 's' : ''}`}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {f.type === 'http' && (
            <Field label="Slow if it takes longer than (ms)" optional error={errors.thresholdMs}>
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={100}
                  step={100}
                  value={f.thresholdMs}
                  onChange={(e) => set({ thresholdMs: e.target.value })}
                  placeholder="5000"
                />
              )}
            </Field>
          )}
        </div>
        <fieldset className="min-w-0 space-y-3 rounded-lg border border-border p-4">
          <legend className="px-1 text-sm font-medium">Alerts</legend>
          <Row
            label="Notify my team"
            hint="In the dashboard, by email and push, per each person’s notification settings."
            checked={f.alerts.team}
            onChange={(v) => setAlerts({ team: v })}
          />
          <Row
            label="Webhook"
            hint="Sends monitor.down / monitor.up to your webhooks (Integrations)."
            checked={f.alerts.webhook}
            onChange={(v) => setAlerts({ webhook: v })}
          />
          <div className="space-y-2">
            <p className="text-sm font-medium">Also alert these people</p>
            {[
              ...contacts,
              ...(contacts.length < 5 ? [{ name: '', email: '', phone: '' }] : []),
            ].map((c, i) => (
              <div key={i} className="grid gap-2 sm:grid-cols-3">
                {['name', 'email', 'phone'].map((k) => (
                  <Input
                    key={k}
                    aria-label={`Contact ${i + 1} ${k}`}
                    placeholder={k === 'name' ? 'Name' : k === 'email' ? 'Email' : '+234…'}
                    type={k === 'email' ? 'email' : k === 'phone' ? 'tel' : 'text'}
                    value={c[k]}
                    onChange={(e) => {
                      const list = [...contacts];
                      list[i] = { ...c, [k]: e.target.value };
                      setAlerts({ contacts: list });
                    }}
                  />
                ))}
              </div>
            ))}
            {errors['alerts.contacts'] && (
              <p className="text-sm text-danger">{errors['alerts.contacts']}</p>
            )}
          </div>
          <Row
            label="Email them"
            checked={f.alerts.email}
            onChange={(v) => setAlerts({ email: v })}
          />
          <Row
            label="WhatsApp them"
            checked={f.alerts.whatsapp}
            onChange={(v) => setAlerts({ whatsapp: v })}
          />
          <Row
            label="Text them (SMS)"
            checked={f.alerts.sms}
            onChange={(v) => setAlerts({ sms: v })}
          />
          <Field label="Still down? Escalate after" hint="Re-alerts these people by every channel.">
            {(p) => (
              <Select
                {...p}
                value={f.alerts.escalateAfterMin}
                onChange={(e) => setAlerts({ escalateAfterMin: Number(e.target.value) })}
              >
                {[0, 5, 15, 30, 60].map((m) => (
                  <option key={m} value={m}>
                    {m === 0 ? 'Don’t escalate' : `${m} minutes`}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </fieldset>
      </div>
    </Dialog>
  );
}

function MonitorRows({ monitors, showSite }) {
  const { workspace } = useWorkspace();
  return (
    <ul className="divide-y divide-border">
      {monitors.map((m) => (
        <li key={m.id}>
          <Link
            to={wsPath(workspace, `toolkit/monitors/${m.id}`)}
            className="flex min-w-0 items-center gap-3 px-4 py-3 hover:bg-muted/50"
          >
            <MonitorState state={m.state} />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{m.name}</p>
              <p className="truncate text-xs text-muted-foreground">
                {TYPE_LABEL[m.type]}
                {showSite && m.site?.domain ? ` · ${m.site.domain}` : ''}
                {m.lastCheckedAt ? ` · checked ${timeAgo(m.lastCheckedAt)}` : ''}
              </p>
            </div>
            <div className="shrink-0 text-right text-sm tabular-nums">
              <p>{pct(m.stats?.uptime?.d30)}</p>
              <p className="text-xs text-muted-foreground">
                {m.type === 'ssl' || m.type === 'domain'
                  ? m.expiresAt
                    ? `expires ${new Date(m.expiresAt).toLocaleDateString()}`
                    : '30 days'
                  : m.stats?.avgMs24h != null
                    ? `${m.stats.avgMs24h} ms`
                    : '30 days'}
              </p>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Monitors of one site (Site → Monitors tab). */
export function MonitorList({ site, monitors }) {
  const { workspace } = useWorkspace();
  const [adding, setAdding] = useState(false);
  const overview = useQuery({
    queryKey: ['toolkit', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/toolkit`),
  });
  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button onClick={() => setAdding(true)}>
          <Plus className="size-4" /> Add monitor
        </Button>
      </div>
      {monitors.length ? (
        <Card className="overflow-hidden p-0">
          <MonitorRows monitors={monitors} />
        </Card>
      ) : (
        <EmptyState
          icon={Activity}
          title="Nothing is being watched yet"
          description="Add a monitor and we’ll check your website around the clock."
        />
      )}
      {adding && (
        <MonitorDialog
          site={site}
          minInterval={overview.data?.limits.minIntervalMin ?? 5}
          onClose={() => setAdding(false)}
        />
      )}
    </div>
  );
}

export default function Monitors() {
  const { workspace } = useWorkspace();
  const [adding, setAdding] = useState(false);
  const q = useQuery({
    queryKey: ['toolkit-monitors', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/toolkit/monitors`),
    refetchInterval: 60_000,
  });
  const overview = useQuery({
    queryKey: ['toolkit', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/toolkit`),
  });
  const verified = overview.data?.sites.filter((s) => s.verified) ?? [];
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Website Toolkit"
        description="Find and fix SEO problems, know the moment your website goes down, and check it’s safe."
        actions={
          <Button onClick={() => setAdding(true)} disabled={!verified.length}>
            <Plus className="size-4" /> Add monitor
          </Button>
        }
      />
      <ToolkitTabs />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !q.data ? (
        <Skeleton className="h-48" />
      ) : q.data.monitors.length ? (
        <Card className="overflow-hidden p-0">
          <MonitorRows monitors={q.data.monitors} showSite />
        </Card>
      ) : (
        <EmptyState
          icon={Activity}
          title="No monitors yet"
          description={
            verified.length
              ? 'Add one to get alerts when your website goes down or a certificate is about to expire.'
              : 'Add and verify your website first (Websites tab).'
          }
        />
      )}
      {adding && (
        <MonitorDialog
          sites={verified}
          minInterval={overview.data?.limits.minIntervalMin ?? 5}
          onClose={() => setAdding(false)}
        />
      )}
    </div>
  );
}
