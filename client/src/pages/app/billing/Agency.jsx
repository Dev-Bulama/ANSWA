import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Building2, ExternalLink, Globe, Mail, Palette, Plus } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Switch } from '@/components/ui/form';
import {
  Alert,
  Badge,
  EmptyState,
  ErrorState,
  PageHeader,
  Skeleton,
  Stat,
} from '@/components/ui/misc';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { CopyButton } from '@/pages/app/channels/common';
import { BillingTabs } from './common';

function NewClient({ workspace, data, onClose }) {
  const qc = useQueryClient();
  const [f, setF] = useState({
    name: '',
    industry: '',
    country: workspace.country ?? 'NG',
    planCode: data.plans.find((p) => p.code === 'starter')?.code ?? data.plans[0]?.code,
    clientPrice: '',
    templateClientId: '',
  });
  const [errors, setErrors] = useState({});
  const go = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/agency/clients`, {
        name: f.name,
        industry: f.industry || null,
        country: f.country,
        planCode: f.planCode,
        clientPrice: Math.round(Number(f.clientPrice || 0) * 100),
        templateClientId: f.templateClientId || null,
      }),
    onSuccess: () => {
      toast.success('Client workspace created');
      qc.invalidateQueries({ queryKey: ['agency', workspace.id] });
      qc.invalidateQueries({ queryKey: ['workspaces'] });
      onClose();
    },
    onError: (e) => {
      setErrors(e.fields ?? {});
      if (!e.fields || !Object.keys(e.fields).length) toast.error(e.message);
    },
  });
  const plan = data.plans.find((p) => p.code === f.planCode);
  return (
    <Dialog
      open
      onClose={onClose}
      title="Add a client"
      description="A separate workspace for your client, managed by your team."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => go.mutate()}
            loading={go.isPending}
            disabled={f.name.trim().length < 2}
          >
            Create workspace
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Business name" error={errors.name} className="sm:col-span-2">
          {(p) => (
            <Input {...p} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          )}
        </Field>
        <Field label="Plan" error={errors.planCode}>
          {(p) => (
            <Select
              {...p}
              value={f.planCode}
              onChange={(e) => setF({ ...f, planCode: e.target.value })}
            >
              {data.plans.map((x) => (
                <option key={x.code} value={x.code}>
                  {x.name} (you pay {x.wholesaleLabel}/mo)
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field
          label={`Your price (${data.currency} / month)`}
          optional
          hint={plan ? `You pay ${plan.wholesaleLabel}` : undefined}
        >
          {(p) => (
            <Input
              {...p}
              type="number"
              min={0}
              value={f.clientPrice}
              onChange={(e) => setF({ ...f, clientPrice: e.target.value })}
            />
          )}
        </Field>
        <Field label="Country">
          {(p) => (
            <Select
              {...p}
              value={f.country}
              onChange={(e) => setF({ ...f, country: e.target.value })}
            >
              {[
                ['NG', 'Nigeria'],
                ['GH', 'Ghana'],
                ['KE', 'Kenya'],
                ['ZA', 'South Africa'],
                ['US', 'United States'],
                ['GB', 'United Kingdom'],
              ].map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Copy setup from" optional hint="Assistants, Q&A and saved replies">
          {(p) => (
            <Select
              {...p}
              value={f.templateClientId}
              onChange={(e) => setF({ ...f, templateClientId: e.target.value })}
            >
              <option value="">Start fresh</option>
              {data.clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
    </Dialog>
  );
}

function Branding({ workspace, agency }) {
  const qc = useQueryClient();
  const [b, setB] = useState({
    ...agency.branding,
    hidePlatformBranding: agency.hidePlatformBranding,
  });
  const [errors, setErrors] = useState({});
  const save = useMutation({
    mutationFn: () => api.put(`/w/${workspace.id}/agency/branding`, b),
    onSuccess: () => {
      setErrors({});
      toast.success('Branding saved');
      qc.invalidateQueries({ queryKey: ['agency', workspace.id] });
    },
    onError: (e) => setErrors(e.fields ?? {}),
  });
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Palette className="size-5" /> White-label
        </CardTitle>
        <CardDescription>
          Your clients see your brand in the dashboard (on your domain), their chat widget and
          emails.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Field label="Brand name" error={errors.name}>
          {(p) => (
            <Input {...p} value={b.name} onChange={(e) => setB({ ...b, name: e.target.value })} />
          )}
        </Field>
        <Field
          label="Logo URL"
          optional
          error={errors.logoUrl}
          hint="https:// link to a PNG or SVG"
        >
          {(p) => (
            <Input
              {...p}
              value={b.logoUrl}
              onChange={(e) => setB({ ...b, logoUrl: e.target.value })}
            />
          )}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Brand colour" error={errors.primaryColor}>
            {(p) => (
              <input
                {...p}
                type="color"
                value={b.primaryColor}
                onChange={(e) => setB({ ...b, primaryColor: e.target.value })}
                className="h-10 w-full cursor-pointer rounded-lg border border-input bg-transparent p-1"
              />
            )}
          </Field>
          <Field label="Support email" optional error={errors.supportEmail}>
            {(p) => (
              <Input
                {...p}
                type="email"
                value={b.supportEmail}
                onChange={(e) => setB({ ...b, supportEmail: e.target.value })}
              />
            )}
          </Field>
        </div>
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium">Hide our branding</p>
            <p className="text-xs text-muted-foreground">
              No “Powered by” badge in client widgets; emails use your name.
            </p>
          </div>
          <Switch
            label="Hide our branding"
            checked={b.hidePlatformBranding}
            onChange={(v) => setB({ ...b, hidePlatformBranding: v })}
          />
        </div>
        <Button variant="outline" onClick={() => save.mutate()} loading={save.isPending}>
          Save branding
        </Button>
      </CardContent>
    </Card>
  );
}

function Domain({ workspace, agency }) {
  const qc = useQueryClient();
  const [domain, setDomain] = useState(agency.domain.name ?? '');
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['agency', workspace.id] });
  const save = useMutation({
    mutationFn: () => api.put(`/w/${workspace.id}/agency/domain`, { domain: domain || null }),
    onSuccess: () => {
      setError(null);
      refresh();
    },
    onError: (e) => setError(e.fields?.domain ?? e.message),
  });
  const verify = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/agency/domain/verify`),
    onSuccess: (r) => {
      setResult(r);
      refresh();
    },
  });
  const st = agency.domain.status;
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Globe className="size-5" /> Dashboard domain
        </CardTitle>
        <CardDescription>
          Give clients a login on your own address, like app.youragency.com.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-end gap-2">
          <Field label="Domain" error={error} className="min-w-0 flex-1">
            {(p) => (
              <Input
                {...p}
                value={domain}
                onChange={(e) => setDomain(e.target.value.trim().toLowerCase())}
                placeholder="app.youragency.com"
              />
            )}
          </Field>
          <Button
            variant="outline"
            onClick={() => save.mutate()}
            loading={save.isPending}
            className={error ? 'mb-6' : ''}
          >
            Save
          </Button>
        </div>
        {agency.domain.name && (
          <>
            <div className="rounded-lg bg-muted/60 p-3 text-sm">
              <p className="mb-2">At your domain provider, add this record:</p>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
                <dt className="text-muted-foreground">Type</dt>
                <dd className="font-mono">CNAME</dd>
                <span />
                <dt className="text-muted-foreground">Name</dt>
                <dd className="truncate font-mono">{agency.domain.name}</dd>
                <CopyButton text={agency.domain.name} label="Copy" size="sm" variant="ghost" />
                <dt className="text-muted-foreground">Points to</dt>
                <dd className="truncate font-mono">{agency.domain.target}</dd>
                <CopyButton text={agency.domain.target} label="Copy" size="sm" variant="ghost" />
              </dl>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant={st === 'verified' ? 'success' : st === 'failed' ? 'danger' : 'warning'}
              >
                {st === 'verified'
                  ? 'Connected'
                  : st === 'failed'
                    ? 'Not found yet'
                    : 'Waiting for DNS'}
              </Badge>
              <Button
                size="sm"
                variant="outline"
                onClick={() => verify.mutate()}
                loading={verify.isPending}
              >
                Check now
              </Button>
              {st === 'verified' && (
                <a
                  href={`https://${agency.domain.name}/app/login`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-sm text-primary hover:underline"
                >
                  Open <ExternalLink className="size-3.5" />
                </a>
              )}
            </div>
            {result?.detail && <p className="text-xs text-muted-foreground">{result.detail}</p>}
            {st === 'verified' && (
              <p className="text-xs text-muted-foreground">
                Your hosting provider must also serve this domain with HTTPS (see the deployment
                guide).
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function Smtp({ workspace, agency }) {
  const qc = useQueryClient();
  const cur = agency.smtp ?? {};
  const [s, setS] = useState({
    host: cur.host ?? '',
    port: cur.port ?? 587,
    secure: cur.secure ?? false,
    user: cur.user ?? '',
    password: '',
    fromEmail: cur.fromEmail ?? '',
    fromName: cur.fromName ?? '',
  });
  const [errors, setErrors] = useState({});
  const save = useMutation({
    mutationFn: () =>
      api.put(`/w/${workspace.id}/agency/smtp`, {
        smtp: {
          ...s,
          port: Number(s.port),
          password: s.password || undefined,
          fromName: s.fromName || undefined,
        },
      }),
    onSuccess: () => {
      setErrors({});
      toast.success('Email settings saved');
      qc.invalidateQueries({ queryKey: ['agency', workspace.id] });
    },
    onError: (e) => {
      setErrors(e.fields ?? {});
      if (!e.fields || !Object.keys(e.fields).length) toast.error(e.message);
    },
  });
  const test = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/agency/smtp/test`),
    onSuccess: () => toast.success('Connected to your mail server'),
    onError: (e) => toast.error(e.message),
  });
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Mail className="size-5" /> Client emails from your server
        </CardTitle>
        <CardDescription>
          Optional. Receipts, bookings and alerts for your clients are sent through your SMTP
          account.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 sm:grid-cols-2">
        <Field label="SMTP host" error={errors['smtp.host'] ?? errors.host}>
          {(p) => (
            <Input
              {...p}
              value={s.host}
              onChange={(e) => setS({ ...s, host: e.target.value })}
              placeholder="smtp.zoho.com"
            />
          )}
        </Field>
        <Field label="Port">
          {(p) => (
            <Input
              {...p}
              type="number"
              value={s.port}
              onChange={(e) => setS({ ...s, port: e.target.value })}
            />
          )}
        </Field>
        <Field label="Username">
          {(p) => (
            <Input {...p} value={s.user} onChange={(e) => setS({ ...s, user: e.target.value })} />
          )}
        </Field>
        <Field
          label="Password"
          hint={cur.hasPassword ? 'Leave empty to keep the saved one' : undefined}
        >
          {(p) => (
            <Input
              {...p}
              type="password"
              autoComplete="off"
              value={s.password}
              onChange={(e) => setS({ ...s, password: e.target.value })}
            />
          )}
        </Field>
        <Field label="From email" error={errors['smtp.fromEmail']}>
          {(p) => (
            <Input
              {...p}
              type="email"
              value={s.fromEmail}
              onChange={(e) => setS({ ...s, fromEmail: e.target.value })}
            />
          )}
        </Field>
        <Field label="From name" optional>
          {(p) => (
            <Input
              {...p}
              value={s.fromName}
              onChange={(e) => setS({ ...s, fromName: e.target.value })}
            />
          )}
        </Field>
        <div className="flex items-center gap-2 text-sm sm:col-span-2">
          <Switch
            label="Use SSL/TLS"
            checked={s.secure}
            onChange={(v) => setS({ ...s, secure: v })}
          />{' '}
          Use SSL/TLS (port 465)
        </div>
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <Button
            variant="outline"
            onClick={() => save.mutate()}
            loading={save.isPending}
            disabled={!s.host || !s.fromEmail}
          >
            Save
          </Button>
          {agency.smtp && (
            <Button variant="ghost" onClick={() => test.mutate()} loading={test.isPending}>
              Test connection
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export default function Agency() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const q = useQuery({
    queryKey: ['agency', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/agency`),
    retry: false,
  });
  const update = useMutation({
    mutationFn: ({ id, body }) => api.patch(`/w/${workspace.id}/agency/clients/${id}`, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['agency', workspace.id] }),
    onError: (e) => toast.error(e.message),
  });
  if (q.error?.code === 'PLAN_LIMIT')
    return (
      <div>
        <PageHeader title="Billing" />
        <BillingTabs agency={false} />
        <EmptyState
          icon={Building2}
          title="Run AI front desks for your clients"
          description="The Agency plan lets you create client workspaces, bill them at your own prices and put your brand on everything."
          action={
            <Link
              to="../billing/plans?need=client_workspaces"
              relative="path"
              className={buttonVariants()}
            >
              See the Agency plan
            </Link>
          }
        />
      </div>
    );
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const d = q.data;
  return (
    <div>
      <PageHeader
        title="Billing"
        description="Your clients, what you pay for them and what they pay you, and your white-label brand."
        actions={
          <Button onClick={() => setAdding(true)}>
            <Plus className="size-4" /> Add client
          </Button>
        }
      />
      <BillingTabs agency />
      {!d ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Clients" value={d.totals.clients} />
            <Stat label="Your clients pay" value={d.totals.clientRevenue} hint="per month" />
            <Stat
              label="You pay us"
              value={d.totals.wholesale}
              hint="per month, added to your renewal"
            />
            <Stat
              label="Your margin"
              value={d.totals.margin}
              hint={`${d.totals.conversations30d.toLocaleString()} conversations in 30 days`}
            />
          </div>
          <Card>
            <CardHeader>
              <CardTitle>Clients</CardTitle>
            </CardHeader>
            <CardContent>
              {!d.clients.length ? (
                <EmptyState
                  icon={Building2}
                  title="No clients yet"
                  description="Add your first client: you can copy an existing client’s setup to get going faster."
                  action={<Button onClick={() => setAdding(true)}>Add client</Button>}
                />
              ) : (
                <Table>
                  <THead>
                    <TR>
                      <TH>Client</TH>
                      <TH>Plan</TH>
                      <TH className="hidden md:table-cell">Conversations (30d)</TH>
                      <TH className="hidden lg:table-cell">Sales (30d)</TH>
                      <TH className="hidden sm:table-cell">Price / cost</TH>
                      <TH>
                        <span className="sr-only">Actions</span>
                      </TH>
                    </TR>
                  </THead>
                  <TBody>
                    {d.clients.map((c) => (
                      <TR key={c.id}>
                        <TD className="max-w-48">
                          <Link
                            to={`/app/w/${c.id}`}
                            className="block truncate font-medium hover:underline"
                          >
                            {c.name}
                          </Link>
                          {c.status !== 'active' && <Badge variant="secondary">Suspended</Badge>}
                        </TD>
                        <TD>
                          <Select
                            aria-label={`Plan for ${c.name}`}
                            className="h-8 w-28 text-xs"
                            value={c.plan.code}
                            onChange={(e) =>
                              update.mutate({ id: c.id, body: { planCode: e.target.value } })
                            }
                          >
                            {d.plans.map((p) => (
                              <option key={p.code} value={p.code}>
                                {p.name}
                              </option>
                            ))}
                          </Select>
                        </TD>
                        <TD className="hidden tabular-nums md:table-cell">
                          {c.usage.conversations30d}
                        </TD>
                        <TD className="hidden tabular-nums lg:table-cell">
                          {c.usage.orderRevenueLabel}
                        </TD>
                        <TD className="hidden text-sm sm:table-cell">
                          <span className="tabular-nums">{c.clientPriceLabel ?? '—'}</span>
                          <span className="block text-xs text-muted-foreground">
                            cost {c.wholesaleLabel}
                          </span>
                        </TD>
                        <TD className="text-right">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              update.mutate({
                                id: c.id,
                                body: { status: c.status === 'active' ? 'suspended' : 'active' },
                              })
                            }
                          >
                            {c.status === 'active' ? 'Suspend' : 'Resume'}
                          </Button>
                        </TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              )}
              <p className="mt-3 text-xs text-muted-foreground">
                You’re billed the wholesale price for each active client with your Agency renewal.
                Suspended clients aren’t billed.
              </p>
            </CardContent>
          </Card>
          <div className="grid gap-4 lg:grid-cols-2">
            <Branding
              workspace={workspace}
              agency={d.agency}
              key={`b${JSON.stringify(d.agency.branding)}`}
            />
            <div className="min-w-0 space-y-4">
              <Domain workspace={workspace} agency={d.agency} key={`d${d.agency.domain.name}`} />
              <Smtp
                workspace={workspace}
                agency={d.agency}
                key={`s${JSON.stringify(d.agency.smtp)}`}
              />
            </div>
          </div>
          {d.agency.domain.status !== 'verified' && d.agency.domain.name && (
            <Alert
              variant="info"
              title="Until your domain is connected, clients log in on our address with your branding in emails and widgets."
            />
          )}
        </div>
      )}
      {adding && d && <NewClient workspace={workspace} data={d} onClose={() => setAdding(false)} />}
    </div>
  );
}
