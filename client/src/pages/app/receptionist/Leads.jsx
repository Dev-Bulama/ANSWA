import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Ban, FileText, Plus, Trash2, Webhook, Zap } from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Badge, EmptyState, ErrorState, PageHeader, Stat } from '@/components/ui/misc';
import { Pagination, Table, TableSkeleton, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Snippet } from '@/pages/app/channels/common';
import { ReceptionistTabs, msLabel, phone } from './common';

const TYPES = {
  form: [
    'Website form',
    'A hosted form (link or embed) that texts every lead within seconds.',
    FileText,
  ],
  webhook: [
    'Webhook / Zapier',
    'POST leads from any tool (Zapier, Make, your CRM) as JSON.',
    Webhook,
  ],
  facebook: [
    'Facebook Lead Ads',
    'Leads from your Facebook/Instagram lead forms arrive instantly.',
    Zap,
  ],
  google: [
    'Google Ads lead form',
    'Paste our webhook URL and key into your Google Ads lead form.',
    Zap,
  ],
};
const STATUS = {
  received: ['secondary', 'Received'],
  contacted: ['success', 'Contacted'],
  scheduled: ['warning', 'Scheduled'],
  blocked: ['danger', 'Blocked'],
  failed: ['danger', 'Failed'],
};

function NewSource({ open, onClose, workspace }) {
  const qc = useQueryClient();
  const [type, setType] = useState('form');
  const [name, setName] = useState('');
  const [externalId, setExternalId] = useState('');
  const [credential, setCredential] = useState('');
  const [errors, setErrors] = useState({});
  const create = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/receptionist/lead-sources`, {
        type,
        name: name || TYPES[type][0],
        ...(credential ? { credential } : {}),
        ...(externalId ? { externalId } : {}),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['lead-sources', workspace.id] });
      toast.success('Lead source added');
      onClose();
    },
    onError: (err) => setErrors(err.fields ?? { name: err.message }),
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add a lead source"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => create.mutate()} loading={create.isPending}>
            Add
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Source type">
          {Object.entries(TYPES).map(([k, [l, d, Icon]]) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={type === k}
              onClick={() => setType(k)}
              className={`rounded-lg border p-3 text-left text-sm ${type === k ? 'border-primary bg-primary/5' : 'border-border'}`}
            >
              <span className="flex items-center gap-2 font-medium">
                <Icon className="size-4" /> {l}
              </span>
              <span className="mt-1 block text-xs text-muted-foreground">{d}</span>
            </button>
          ))}
        </div>
        <Field label="Name" optional error={errors.name}>
          {(p) => (
            <Input
              {...p}
              placeholder={TYPES[type][0]}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        {type === 'facebook' && (
          <>
            <Field
              label="Facebook Page ID"
              error={errors.externalId}
              hint="Page → About → Page transparency → Page ID"
            >
              {(p) => (
                <Input
                  {...p}
                  inputMode="numeric"
                  value={externalId}
                  onChange={(e) => setExternalId(e.target.value)}
                />
              )}
            </Field>
            <Field
              label="Page access token"
              error={errors.credential}
              hint="A long-lived Page token with leads_retrieval permission."
            >
              {(p) => (
                <Input
                  {...p}
                  type="password"
                  autoComplete="off"
                  value={credential}
                  onChange={(e) => setCredential(e.target.value)}
                />
              )}
            </Field>
          </>
        )}
        {type === 'google' && (
          <Field
            label="Webhook key"
            error={errors.credential}
            hint="Any secret you choose; paste the same key in Google Ads → lead form → Webhook integration."
          >
            {(p) => (
              <Input
                {...p}
                autoComplete="off"
                value={credential}
                onChange={(e) => setCredential(e.target.value)}
              />
            )}
          </Field>
        )}
      </div>
    </Dialog>
  );
}

function SourceCard({ s, workspace, canManage }) {
  const qc = useQueryClient();
  const toggle = useMutation({
    mutationFn: (active) =>
      api.patch(`/w/${workspace.id}/receptionist/lead-sources/${s.id}`, { active }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lead-sources', workspace.id] }),
  });
  const test = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/receptionist/lead-sources/${s.id}/test`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['leads', workspace.id] });
      toast.success('Test lead received (test leads are never contacted)');
    },
  });
  const [, label, Icon] = [null, TYPES[s.type][0], TYPES[s.type][2]];
  return (
    <Card className="min-w-0">
      <CardHeader className="flex-row items-start justify-between gap-3">
        <div className="min-w-0">
          <CardTitle className="flex items-center gap-2 text-base">
            <Icon className="size-4 shrink-0" /> <span className="truncate">{s.name}</span>
          </CardTitle>
          <CardDescription>
            {label} · {s.leads} lead{s.leads === 1 ? '' : 's'}
          </CardDescription>
        </div>
        {canManage && (
          <Switch
            label={`${s.name} active`}
            checked={s.active}
            onChange={(v) => toggle.mutate(v)}
          />
        )}
      </CardHeader>
      <CardContent className="space-y-2">
        {s.urls.form && <Snippet code={s.urls.form} />}
        {s.urls.embed && (
          <details>
            <summary className="cursor-pointer text-sm text-muted-foreground">
              Embed on your website
            </summary>
            <Snippet code={s.urls.embed} className="mt-2" />
          </details>
        )}
        {s.type === 'webhook' && (
          <>
            <Snippet code={s.urls.webhook} />
            <p className="text-xs text-muted-foreground">
              POST JSON like {'{"name":"…","phone":"…","email":"…","message":"…"}'}. Field names are
              matched loosely.
            </p>
          </>
        )}
        {s.type === 'google' && (
          <>
            <Snippet code={s.urls.webhook} />
            <p className="text-xs text-muted-foreground">
              Google Ads → your lead form → Lead delivery → Webhook: paste this URL and your key,
              then “Send test data”.
            </p>
          </>
        )}
        {s.type === 'facebook' && (
          <p className="text-sm text-muted-foreground">
            Page {s.externalId}: leads arrive through the platform’s Facebook app. Submit a test
            lead with Meta’s Lead Ads Testing Tool.
          </p>
        )}
        {canManage && s.type !== 'facebook' && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => test.mutate()}
            loading={test.isPending}
          >
            Send a test lead
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

function Dnc({ workspace }) {
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const canEdit = ['owner', 'admin', 'agent'].includes(workspace.role);
  const q = useQuery({
    queryKey: ['dnc', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/receptionist/dnc`),
  });
  const add = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/receptionist/dnc`, {
        values: text
          .split(/[\n,;]+/)
          .map((x) => x.trim())
          .filter(Boolean),
      }),
    onSuccess: (r) => {
      setText('');
      qc.invalidateQueries({ queryKey: ['dnc', workspace.id] });
      toast.success(
        `${r.added} added${r.invalid.length ? ` · ${r.invalid.length} not recognised` : ''}`,
      );
    },
    onError: (err) => toast.error(err.message),
  });
  const del = useMutation({
    mutationFn: (id) => api.del(`/w/${workspace.id}/receptionist/dnc/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['dnc', workspace.id] }),
  });
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Ban className="size-5" /> Do-not-contact list
        </CardTitle>
        <CardDescription>
          Nobody here is ever texted or called automatically. People who reply STOP are blocked too.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {canEdit && (
          <div className="space-y-2">
            <Textarea
              aria-label="Numbers or emails to block"
              rows={2}
              placeholder="+1 214 555 0100, jo@example.com"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <Button
              size="sm"
              onClick={() => add.mutate()}
              disabled={!text.trim()}
              loading={add.isPending}
            >
              Add to list
            </Button>
          </div>
        )}
        {!q.data ? null : !q.data.entries.length ? (
          <p className="text-sm text-muted-foreground">The list is empty.</p>
        ) : (
          <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded-lg border border-border">
            {q.data.entries.map((e) => (
              <li key={e.id} className="flex items-center gap-2 px-3 py-1.5 text-sm">
                <span className="min-w-0 flex-1 truncate">
                  {e.kind === 'phone' ? phone(e.value) : e.value}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{e.source}</span>
                {canEdit && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7 shrink-0"
                    aria-label={`Remove ${e.value}`}
                    onClick={() => del.mutate(e.id)}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export default function Leads() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const sources = useQuery({
    queryKey: ['lead-sources', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/receptionist/lead-sources`),
  });
  const leads = useQuery({
    queryKey: ['leads', workspace.id, status, page],
    queryFn: () =>
      api.get(
        `/w/${workspace.id}/receptionist/leads?page=${page}${status ? `&status=${status}` : ''}`,
      ),
    placeholderData: (p) => p,
  });
  const retry = useMutation({
    mutationFn: (id) => api.post(`/w/${workspace.id}/receptionist/leads/${id}/retry`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['leads', workspace.id] }),
    onError: (err) => toast.error(err.message),
  });
  const active = (sources.data?.sources ?? []).filter((s) => s.active || s.leads);
  return (
    <div>
      <PageHeader
        title="AI Receptionist"
        description="Speed-to-lead: every new lead gets a text (or a call) from your assistant within a minute."
        actions={
          canManage && (
            <Button onClick={() => setAdding(true)}>
              <Plus className="size-4" /> Add lead source
            </Button>
          )
        }
      />
      <ReceptionistTabs />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Leads" value={leads.data?.total ?? '—'} />
        <Stat
          label="Median first response"
          value={msLabel(leads.data?.medianResponseMs)}
          hint="Industry average is hours"
        />
        <Stat label="Sources" value={active.length} />
        <Stat
          label="Needs attention"
          value={
            (leads.data?.leads ?? []).filter((l) => ['failed', 'blocked'].includes(l.status)).length
          }
        />
      </div>
      {sources.error ? (
        <ErrorState error={sources.error} onRetry={sources.refetch} />
      ) : sources.data && !active.length ? (
        <EmptyState
          icon={Zap}
          className="mb-4"
          title="Connect where your leads come from"
          description="Add a website form, Facebook Lead Ads, a Google Ads lead form or a webhook. Your assistant replies to each lead in seconds."
          action={canManage && <Button onClick={() => setAdding(true)}>Add lead source</Button>}
        />
      ) : (
        <div className="mb-4 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {active.map((s) => (
            <SourceCard key={s.id} s={s} workspace={workspace} canManage={canManage} />
          ))}
        </div>
      )}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <Card className="min-w-0 overflow-hidden">
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle>Recent leads</CardTitle>
            <Select
              aria-label="Status"
              className="w-40"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All</option>
              {Object.entries(STATUS).map(([k, [, l]]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
          </CardHeader>
          {!leads.data ? (
            <TableSkeleton rows={5} cols={4} />
          ) : !leads.data.leads.length ? (
            <p className="px-6 pb-6 text-sm text-muted-foreground">No leads yet.</p>
          ) : (
            <>
              <Table>
                <THead>
                  <TR>
                    <TH>Lead</TH>
                    <TH className="hidden md:table-cell">Source</TH>
                    <TH>Status</TH>
                    <TH className="text-right">Received</TH>
                  </TR>
                </THead>
                <TBody>
                  {leads.data.leads.map((l) => (
                    <TR key={l.id}>
                      <TD className="max-w-[14rem]">
                        <p className="truncate font-medium">
                          {l.fields.name ?? l.contact?.name ?? 'Unknown'}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {l.fields.message ??
                            l.fields.service ??
                            phone(l.contact?.phone ?? l.fields.phone ?? '')}
                        </p>
                      </TD>
                      <TD className="hidden max-w-[11rem] md:table-cell">
                        <p className="truncate text-sm" title={l.source?.name}>
                          {l.source?.name}
                        </p>
                      </TD>
                      <TD>
                        <div className="flex flex-wrap items-center gap-1">
                          <Badge variant={STATUS[l.status][0]} title={l.statusDetail ?? undefined}>
                            {l.isTest ? 'Test' : STATUS[l.status][1]}
                          </Badge>
                          {l.status === 'contacted' && (
                            <span className="text-xs text-muted-foreground">
                              in {msLabel(l.responseMs)} by {l.channel}
                            </span>
                          )}
                          {l.status === 'failed' && canManage && (
                            <Button
                              variant="link"
                              size="sm"
                              className="h-auto p-0"
                              onClick={() => retry.mutate(l.id)}
                            >
                              Retry
                            </Button>
                          )}
                        </div>
                        {['failed', 'blocked', 'scheduled'].includes(l.status) &&
                          l.statusDetail && (
                            <p className="mt-0.5 max-w-xs truncate text-xs text-muted-foreground">
                              {l.statusDetail}
                            </p>
                          )}
                      </TD>
                      <TD className="whitespace-nowrap text-right text-sm text-muted-foreground">
                        {timeAgo(l.createdAt)}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
              <Pagination page={page} per={25} total={leads.data.total} onPage={setPage} />
            </>
          )}
        </Card>
        <Dnc workspace={workspace} />
      </div>
      {adding && <NewSource open onClose={() => setAdding(false)} workspace={workspace} />}
    </div>
  );
}
