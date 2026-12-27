import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Plus,
  RotateCw,
  Send,
  Sheet,
  Trash2,
  Webhook,
  Zap,
} from 'lucide-react';
import { api } from '@/lib/api';
import { cn, timeAgo } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Switch, Textarea } from '@/components/ui/form';
import { Alert, Badge, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Dialog, ConfirmDialog } from '@/components/ui/dialog';
import { copyText } from '../channels/common';
import DeveloperApiCard from './DeveloperApiCard';
import OrdersBoxCard from './OrdersBoxCard';
import HubspotCard from './HubspotCard';

function EventPicker({ events, value, onChange }) {
  return (
    <div className="grid gap-1.5 sm:grid-cols-2">
      {events.map((e) => (
        <label key={e.key} className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4 accent-[var(--color-primary)]"
            checked={value.includes(e.key)}
            onChange={(ev) =>
              onChange(ev.target.checked ? [...value, e.key] : value.filter((x) => x !== e.key))
            }
          />
          {e.label} <span className="font-mono text-[11px] text-muted-foreground">{e.key}</span>
        </label>
      ))}
    </div>
  );
}

function WebhookDialog({ open, onClose, events, hook, onCreated }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [v, setV] = useState({
    url: hook?.url ?? '',
    description: hook?.description ?? '',
    events: hook?.events ?? ['lead.captured'],
  });
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const r = hook
        ? await api.patch(`/w/${workspace.id}/webhooks/${hook.id}`, v)
        : await api.post(`/w/${workspace.id}/webhooks`, v);
      qc.invalidateQueries({ queryKey: ['webhooks', workspace.id] });
      qc.invalidateQueries({ queryKey: ['integrations', workspace.id] });
      if (r.secret) onCreated(r.secret);
      else toast.success('Webhook saved');
      onClose();
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title={hook ? 'Edit webhook' : 'Add a webhook'}
      description="We’ll POST JSON to this address when the events you choose happen. Works with Zapier (Catch Hook), Make (Custom webhook) and n8n."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="hook-form" loading={saving}>
            {hook ? 'Save' : 'Add webhook'}
          </Button>
        </>
      }
    >
      <form id="hook-form" onSubmit={save} className="space-y-4" noValidate>
        <Field label="Endpoint URL" error={errors.url}>
          {(a) => (
            <Input
              {...a}
              type="url"
              autoFocus
              value={v.url}
              onChange={(e) => setV({ ...v, url: e.target.value })}
              placeholder="https://hooks.zapier.com/hooks/catch/…"
            />
          )}
        </Field>
        <Field label="Description" optional>
          {(a) => (
            <Input
              {...a}
              value={v.description}
              onChange={(e) => setV({ ...v, description: e.target.value })}
              placeholder="New leads to Zapier"
            />
          )}
        </Field>
        <Field label="Events" error={errors.events}>
          {() => (
            <EventPicker
              events={events}
              value={v.events}
              onChange={(events2) => setV({ ...v, events: events2 })}
            />
          )}
        </Field>
      </form>
    </Dialog>
  );
}

function Deliveries({ hook }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['deliveries', workspace.id, hook.id],
    queryFn: () => api.get(`/w/${workspace.id}/webhooks/${hook.id}/deliveries`),
    refetchInterval: 5000,
  });
  const [open, setOpen] = useState(null);
  if (!q.data) return <Skeleton className="h-16" />;
  if (!q.data.deliveries.length)
    return <p className="text-sm text-muted-foreground">No deliveries yet. Send a test event.</p>;
  return (
    <ul className="divide-y divide-border rounded-lg border border-border">
      {q.data.deliveries.map((d) => (
        <li key={d.id} className="text-sm">
          <button
            type="button"
            className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted/50"
            onClick={() => setOpen(open === d.id ? null : d.id)}
            aria-expanded={open === d.id}
          >
            {open === d.id ? (
              <ChevronDown className="size-4" />
            ) : (
              <ChevronRight className="size-4" />
            )}
            <Badge
              variant={
                d.status === 'succeeded' ? 'success' : d.status === 'failed' ? 'danger' : 'warning'
              }
            >
              {d.responseStatus ?? d.status}
            </Badge>
            <span className="font-mono text-xs">{d.event}</span>
            <span className="ml-auto text-xs text-muted-foreground">
              {d.attempts} attempt{d.attempts === 1 ? '' : 's'} · {timeAgo(d.createdAt)}
            </span>
          </button>
          {open === d.id && (
            <div className="space-y-2 px-3 pb-3">
              <pre className="max-h-56 overflow-auto rounded-md bg-muted p-2 text-xs">
                {JSON.stringify(d.payload, null, 2)}
              </pre>
              {d.responseBody && (
                <p className="text-xs text-muted-foreground">
                  Response: {d.responseBody.slice(0, 300)}
                </p>
              )}
              <Button
                size="sm"
                variant="outline"
                onClick={async () => {
                  await api.post(
                    `/w/${workspace.id}/webhooks/${hook.id}/deliveries/${d.id}/redeliver`,
                    {},
                  );
                  toast.success('Queued again');
                  qc.invalidateQueries({ queryKey: ['deliveries', workspace.id, hook.id] });
                }}
              >
                <RotateCw className="size-3.5" /> Redeliver
              </Button>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function SheetsCard({ data }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const i = data.integration;
  const [v, setV] = useState({
    spreadsheetId: i?.spreadsheetId ?? '',
    sheetName: i?.sheetName ?? 'Leads',
    events: i?.events ?? ['lead.captured'],
    serviceAccount: '',
  });
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [edit, setEdit] = useState(!i);
  const save = async (demo) => {
    setSaving(true);
    setErrors({});
    try {
      const sid = v.spreadsheetId.match(/\/d\/([A-Za-z0-9_-]+)/)?.[1] ?? v.spreadsheetId.trim();
      await api.put(`/w/${workspace.id}/integrations/google-sheets`, {
        spreadsheetId: demo && !sid ? 'demoSpreadsheet01' : sid,
        sheetName: v.sheetName,
        events: v.events,
        ...(demo ? { demo: true } : v.serviceAccount ? { serviceAccount: v.serviceAccount } : {}),
      });
      qc.invalidateQueries({ queryKey: ['integrations', workspace.id] });
      toast.success('Google Sheets connected');
      setEdit(false);
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Card>
      <CardHeader className="flex-row items-start gap-4">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-emerald-500/12 text-emerald-700 dark:text-emerald-300">
          <Sheet className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <CardTitle>Google Sheets</CardTitle>
          <CardDescription>
            Add a row to your sheet for every new lead, contact or won deal.
          </CardDescription>
        </div>
        {i && (
          <Badge variant={i.status === 'connected' ? 'success' : 'danger'} className="capitalize">
            {i.demo ? 'Demo sheet' : i.status}
          </Badge>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {i && !edit ? (
          <div className="space-y-2 text-sm">
            <p>
              <CheckCircle2 className="mr-1 inline size-4 text-success" /> Writing to{' '}
              <strong>{i.spreadsheetTitle ?? i.spreadsheetId}</strong> → “{i.sheetName}”
            </p>
            <p className="text-muted-foreground">
              Events:{' '}
              {i.events.map((e) => data.events.find((x) => x.key === e)?.label ?? e).join(', ')}
              {i.lastSyncedAt ? ` · last row ${timeAgo(i.lastSyncedAt)}` : ''}
            </p>
            {i.lastError && <Alert variant="danger" title={i.lastError} />}
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => setEdit(true)}>
                Change
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  await api.del(`/w/${workspace.id}/integrations/google-sheets`);
                  qc.invalidateQueries({ queryKey: ['integrations', workspace.id] });
                  toast.success('Disconnected');
                }}
              >
                Disconnect
              </Button>
            </div>
          </div>
        ) : (
          <>
            <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
              <li>In Google Cloud, create a service account and download its JSON key.</li>
              <li>
                Share your spreadsheet with the service account’s email as an{' '}
                <strong>Editor</strong>.
              </li>
              <li>Paste the key and the sheet link below.</li>
            </ol>
            <Field label="Spreadsheet link or ID" error={errors.spreadsheetId}>
              {(a) => (
                <Input
                  {...a}
                  value={v.spreadsheetId}
                  onChange={(e) => setV({ ...v, spreadsheetId: e.target.value })}
                  placeholder="https://docs.google.com/spreadsheets/d/…/edit"
                />
              )}
            </Field>
            <Field label="Sheet (tab) name" error={errors.sheetName}>
              {(a) => (
                <Input
                  {...a}
                  value={v.sheetName}
                  onChange={(e) => setV({ ...v, sheetName: e.target.value })}
                  className="max-w-xs"
                />
              )}
            </Field>
            <Field
              label="Service account key (JSON)"
              optional={Boolean(i)}
              hint="Stored encrypted. Leave empty to keep the current key."
              error={errors.serviceAccount}
            >
              {(a) => (
                <Textarea
                  {...a}
                  rows={3}
                  value={v.serviceAccount}
                  onChange={(e) => setV({ ...v, serviceAccount: e.target.value })}
                  className="font-mono text-xs"
                  placeholder='{"type": "service_account", "client_email": "…", "private_key": "…"}'
                />
              )}
            </Field>
            <Field label="Add a row when" error={errors.events}>
              {() => (
                <EventPicker
                  events={data.events}
                  value={v.events}
                  onChange={(events) => setV({ ...v, events })}
                />
              )}
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button
                onClick={() => save(false)}
                loading={saving}
                disabled={!v.spreadsheetId.trim() || (!i && !v.serviceAccount.trim())}
              >
                Connect sheet
              </Button>
              {data.demoAvailable && (
                <Button variant="outline" onClick={() => save(true)} loading={saving}>
                  Try with a demo sheet
                </Button>
              )}
              {i && (
                <Button variant="ghost" onClick={() => setEdit(false)}>
                  Cancel
                </Button>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

export default function Integrations() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const q = useQuery({
    queryKey: ['integrations', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/integrations`),
    enabled: canManage,
  });
  const hooks = useQuery({
    queryKey: ['webhooks', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/webhooks`),
    enabled: canManage,
  });
  const [dialog, setDialog] = useState(null);
  const [secret, setSecret] = useState(null);
  const [expanded, setExpanded] = useState(null);
  if (!canManage)
    return (
      <div>
        <PageHeader title="Integrations" />
        <Alert title="Only owners and admins can manage integrations." />
      </div>
    );
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />;
  const act = async (fn, msg) => {
    try {
      const r = await fn();
      qc.invalidateQueries({ queryKey: ['webhooks', workspace.id] });
      if (msg) toast.success(msg);
      return r;
    } catch (err) {
      toast.error(err.message);
    }
  };
  const groups = [...new Set(q.data.integrations.map((i) => i.category))];
  return (
    <div className="space-y-6">
      <PageHeader
        title="Integrations"
        description="Connect your other tools: webhooks for Zapier and Make, Google Sheets, HubSpot, and the developer API."
      />
      <Card>
        <CardHeader className="flex-row items-start gap-4">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
            <Webhook className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <CardTitle>Webhooks</CardTitle>
            <CardDescription>
              Send events to Zapier, Make, n8n or your own server. Each request is signed (
              <code className="text-xs">X-Webhook-Signature</code>) and retried up to 6 times.
            </CardDescription>
          </div>
          <Button size="sm" onClick={() => setDialog({ type: 'hook' })}>
            <Plus className="size-4" /> Add
          </Button>
        </CardHeader>
        <CardContent>
          {!hooks.data ? (
            <Skeleton className="h-16" />
          ) : !hooks.data.webhooks.length ? (
            <p className="text-sm text-muted-foreground">No webhooks yet.</p>
          ) : (
            <ul className="space-y-3">
              {hooks.data.webhooks.map((h) => (
                <li key={h.id} className="rounded-xl border border-border p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="min-w-0 basis-full sm:basis-0 sm:flex-1">
                      <p className="truncate font-mono text-sm">{h.url}</p>
                      <p className="text-xs text-muted-foreground">
                        {h.description ? `${h.description} · ` : ''}
                        {h.events.join(', ')}
                      </p>
                    </div>
                    {!h.enabled && (
                      <Badge variant="danger">
                        {h.disabledAt ? 'Switched off after failures' : 'Off'}
                      </Badge>
                    )}
                    <Switch
                      label="Enabled"
                      checked={h.enabled}
                      onChange={(x) =>
                        act(
                          () => api.patch(`/w/${workspace.id}/webhooks/${h.id}`, { enabled: x }),
                          x ? 'Webhook on' : 'Webhook off',
                        )
                      }
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        act(
                          () => api.post(`/w/${workspace.id}/webhooks/${h.id}/test`, {}),
                          'Test event sent',
                        ).then(() => setExpanded(h.id))
                      }
                    >
                      <Send className="size-3.5" /> Test
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setExpanded(expanded === h.id ? null : h.id)}
                      aria-expanded={expanded === h.id}
                    >
                      Log
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setDialog({ type: 'hook', hook: h })}
                    >
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Rotate secret"
                      title="Rotate signing secret"
                      onClick={async () => {
                        const r = await act(() =>
                          api.post(`/w/${workspace.id}/webhooks/${h.id}/rotate-secret`, {}),
                        );
                        if (r) setSecret(r.secret);
                      }}
                    >
                      <RotateCw className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Delete webhook"
                      onClick={() => setDialog({ type: 'delete', hook: h })}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                  {expanded === h.id && (
                    <div className="mt-3">
                      <Deliveries hook={h} />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          {q.data.upcomingEvents.length > 0 && (
            <p className="mt-4 text-xs text-muted-foreground">
              Coming with later modules: {q.data.upcomingEvents.map((e) => e.label).join(', ')}.
            </p>
          )}
        </CardContent>
      </Card>
      <OrdersBoxCard workspace={workspace} />
      <SheetsCard data={q.data.sheets} />
      <HubspotCard workspace={workspace} data={q.data.hubspot} />
      <DeveloperApiCard workspace={workspace} />
      {groups.map((g) => (
        <section key={g}>
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            {g}
          </h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {q.data.integrations
              .filter((i) => i.category === g)
              .map((i) => (
                <Card key={i.key} className="flex items-start gap-3 p-4">
                  <span
                    className={cn(
                      'grid size-9 shrink-0 place-items-center rounded-lg',
                      i.status === 'connected'
                        ? 'bg-success/12 text-success'
                        : 'bg-muted text-muted-foreground',
                    )}
                  >
                    <Zap className="size-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-1.5 font-medium">
                      {i.name}{' '}
                      {i.status === 'connected' ? (
                        <Badge variant="success">Connected</Badge>
                      ) : i.status === 'coming_soon' ? (
                        <Badge variant="secondary">Coming soon</Badge>
                      ) : null}
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{i.description}</p>
                  </div>
                  {i.to && (
                    <Link
                      to={`/app/w/${workspace.id}/${i.to}`}
                      className="shrink-0 self-center text-sm font-medium text-primary hover:underline"
                    >
                      {i.status === 'connected' ? 'Manage' : 'Set up'}
                    </Link>
                  )}
                </Card>
              ))}
          </div>
        </section>
      ))}
      {dialog?.type === 'hook' && (
        <WebhookDialog
          open
          onClose={() => setDialog(null)}
          events={q.data.webhookEvents}
          hook={dialog.hook}
          onCreated={setSecret}
        />
      )}
      <ConfirmDialog
        open={dialog?.type === 'delete'}
        onClose={() => setDialog(null)}
        title="Delete this webhook?"
        description="Events stop being sent to it right away."
        confirmLabel="Delete"
        destructive
        onConfirm={async () => {
          await act(
            () => api.del(`/w/${workspace.id}/webhooks/${dialog.hook.id}`),
            'Webhook deleted',
          );
          setDialog(null);
        }}
      />
      <Dialog
        open={Boolean(secret)}
        onClose={() => setSecret(null)}
        title="Your signing secret"
        description="Copy it now: for your security we won’t show it again. Use it to verify the X-Webhook-Signature header (HMAC-SHA256 of “timestamp.body”)."
        footer={<Button onClick={() => setSecret(null)}>Done</Button>}
      >
        <div className="flex items-center gap-2 rounded-lg bg-muted p-3">
          <code className="min-w-0 flex-1 break-all text-sm">{secret}</code>
          <Button size="sm" variant="outline" onClick={() => copyText(secret)}>
            <Copy className="size-4" /> Copy
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
