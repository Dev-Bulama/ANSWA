import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Plus } from 'lucide-react';
import { api } from '@/lib/api';
import { formatMoney } from '@/lib/utils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Switch } from '@/components/ui/form';
import { Alert, Badge, ErrorState, PageHeader, Skeleton, Stat } from '@/components/ui/misc';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Tabs } from '@/components/ui/tabs';
import { SecretField, useGroup } from './Settings';
import BillingOutreach from './BillingOutreach';
import { BankTransfers, RecordPaymentDialog } from './BillingTransfers';

const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '—');
const GATEWAY = { paystack: 'Paystack', flutterwave: 'Flutterwave', stripe: 'Stripe' };

function Overview() {
  const q = useQuery({
    queryKey: ['admin-billing'],
    queryFn: () => api.get('/admin/billing/overview'),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data) return <Skeleton className="h-80 rounded-xl" />;
  const d = q.data;
  const max = Math.max(1, ...d.series.map((s) => s.NGN));
  return (
    <div className="space-y-4">
      {!d.gateways.some((g) => g.configured) && (
        <Alert variant="warning" title="No payment gateway connected">
          Workspaces see a demo checkout until you add a Paystack, Flutterwave or Stripe key under
          Gateways.
        </Alert>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {d.mrr.length ? (
          d.mrr.map((m) => (
            <Stat
              key={m.currency}
              label={`MRR (${m.currency})`}
              value={m.label}
              hint={`ARR ${m.arr}`}
            />
          ))
        ) : (
          <Stat label="MRR" value="—" />
        )}
        <Stat
          label="Paying workspaces"
          value={d.subscriptions.paying}
          hint={`${d.subscriptions.trialing} on trial · ${d.subscriptions.agencyClients} agency clients`}
        />
        <Stat
          label="Churn (30 days)"
          value={`${d.churn30d.rate}%`}
          hint={`${d.churn30d.canceled} canceled`}
        />
        <Stat
          label="Payment problems"
          value={d.subscriptions.pastDue}
          hint={`${d.failedPayments} invoices failing`}
        />
        <Stat label="AI cost (this month)" value={'$' + d.aiCostUsd} hint="Platform AI key spend" />
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Revenue (NGN), last 6 months</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex h-40 items-end gap-3" role="img" aria-label="Monthly revenue">
              {d.series.map((s) => (
                <div key={s.month} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                  <span className="text-[11px] tabular-nums text-muted-foreground">
                    {s.NGN ? formatMoney(s.NGN, 'NGN', { compact: true }) : ''}
                  </span>
                  <div
                    className="w-full rounded-t bg-primary"
                    style={{ height: `${Math.max(2, (s.NGN / max) * 120)}px` }}
                  />
                  <span className="text-xs text-muted-foreground">{s.month.slice(5)}</span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Last 30 days by gateway</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {!d.revenue30d.length && <p className="text-muted-foreground">No payments yet.</p>}
            {d.revenue30d.map((r) => (
              <div key={`${r.gateway}${r.currency}`} className="flex justify-between gap-2">
                <span className="text-muted-foreground">
                  {GATEWAY[r.gateway] ?? 'Demo'} · {r.payments} payments
                </span>
                <span className="tabular-nums">{r.label}</span>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function Invoices() {
  const [status, setStatus] = useState('');
  const [recording, setRecording] = useState(null);
  const q = useQuery({
    queryKey: ['admin-invoices', status],
    queryFn: () => api.get(`/admin/billing/invoices${status ? `?status=${status}` : ''}`),
  });
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2">
        <CardTitle>Invoices</CardTitle>
        <Select
          aria-label="Status"
          className="w-40"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">All</option>
          <option value="open">Open</option>
          <option value="paid">Paid</option>
          <option value="uncollectible">Uncollectible</option>
        </Select>
      </CardHeader>
      <CardContent>
        {!q.data ? (
          <Skeleton className="h-40" />
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>Invoice</TH>
                <TH>Workspace</TH>
                <TH>Total</TH>
                <TH>Status</TH>
                <TH className="hidden md:table-cell">Date</TH>
                <TH>
                  <span className="sr-only">Actions</span>
                </TH>
              </TR>
            </THead>
            <TBody>
              {q.data.invoices.map((i) => (
                <TR key={i.id}>
                  <TD>
                    <a
                      href={i.pdfUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="font-medium hover:underline"
                    >
                      {i.number}
                    </a>
                    <span className="block text-xs text-muted-foreground">
                      {i.lines[0]?.description}
                    </span>
                  </TD>
                  <TD className="max-w-40 truncate">{i.workspace.name}</TD>
                  <TD className="tabular-nums">{i.totalLabel}</TD>
                  <TD>
                    <Badge
                      variant={
                        i.status === 'paid'
                          ? 'success'
                          : i.status === 'open'
                            ? 'warning'
                            : 'secondary'
                      }
                    >
                      {i.status}
                    </Badge>
                    {i.paidWith && (
                      <span className="block text-xs text-muted-foreground">{i.paidWith}</span>
                    )}
                    {i.transferClaimed && (
                      <span className="block text-xs text-warning">Transfer to confirm</span>
                    )}
                    {i.lastError && (
                      <span className="block text-xs text-danger">{i.lastError}</span>
                    )}
                  </TD>
                  <TD className="hidden md:table-cell">{day(i.createdAt)}</TD>
                  <TD className="text-right">
                    {i.status === 'open' && (
                      <Button size="sm" variant="outline" onClick={() => setRecording(i)}>
                        Record payment
                      </Button>
                    )}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </CardContent>
      {recording && <RecordPaymentDialog invoice={recording} onClose={() => setRecording(null)} />}
    </Card>
  );
}

function Coupons() {
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState({
    code: '',
    name: '',
    percentOff: 20,
    duration: 'once',
    durationMonths: 3,
    isRetention: false,
  });
  const [errors, setErrors] = useState({});
  const q = useQuery({
    queryKey: ['admin-coupons'],
    queryFn: () => api.get('/admin/billing/coupons'),
  });
  const create = useMutation({
    mutationFn: () =>
      api.post('/admin/billing/coupons', {
        ...f,
        percentOff: Number(f.percentOff),
        durationMonths: f.duration === 'repeating' ? Number(f.durationMonths) : null,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-coupons'] });
      setAdding(false);
      setErrors({});
    },
    onError: (e) => setErrors(e.fields ?? {}),
  });
  const toggle = useMutation({
    mutationFn: (c) => api.patch(`/admin/billing/coupons/${c.id}`, { active: !c.active }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-coupons'] }),
  });
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2">
        <div>
          <CardTitle>Coupons</CardTitle>
          <CardDescription>
            Discount codes for plans. Mark one as the retention offer shown when someone cancels.
          </CardDescription>
        </div>
        <Button onClick={() => setAdding(true)}>
          <Plus className="size-4" /> New coupon
        </Button>
      </CardHeader>
      <CardContent>
        {!q.data ? (
          <Skeleton className="h-40" />
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>Code</TH>
                <TH>Discount</TH>
                <TH className="hidden sm:table-cell">Used</TH>
                <TH>Active</TH>
              </TR>
            </THead>
            <TBody>
              {q.data.coupons.map((c) => (
                <TR key={c.id}>
                  <TD>
                    <span className="font-mono font-medium">{c.code}</span>
                    {c.isRetention && (
                      <Badge variant="secondary" className="ml-2">
                        Retention
                      </Badge>
                    )}
                    <span className="block text-xs text-muted-foreground">{c.name}</span>
                  </TD>
                  <TD className="text-sm">
                    {c.percentOff
                      ? `${c.percentOff}%`
                      : Object.entries(c.amountOff ?? {})
                          .map(([k, v]) => formatMoney(v, k))
                          .join(' / ')}{' '}
                    · {c.duration === 'repeating' ? `${c.durationMonths} months` : c.duration}
                  </TD>
                  <TD className="hidden tabular-nums sm:table-cell">
                    {c.redemptions}
                    {c.maxRedemptions ? ` / ${c.maxRedemptions}` : ''}
                  </TD>
                  <TD>
                    <Switch
                      label={`Active: ${c.code}`}
                      checked={c.active}
                      onChange={() => toggle.mutate(c)}
                    />
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </CardContent>
      {adding && (
        <Dialog
          open
          onClose={() => setAdding(false)}
          title="New coupon"
          footer={
            <>
              <Button variant="outline" onClick={() => setAdding(false)}>
                Cancel
              </Button>
              <Button onClick={() => create.mutate()} loading={create.isPending}>
                Create
              </Button>
            </>
          }
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Code" error={errors.code}>
              {(p) => (
                <Input
                  {...p}
                  value={f.code}
                  onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })}
                  placeholder="LAUNCH20"
                />
              )}
            </Field>
            <Field label="Name" error={errors.name}>
              {(p) => (
                <Input
                  {...p}
                  value={f.name}
                  onChange={(e) => setF({ ...f, name: e.target.value })}
                />
              )}
            </Field>
            <Field label="Percent off" error={errors.percentOff}>
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={1}
                  max={100}
                  value={f.percentOff}
                  onChange={(e) => setF({ ...f, percentOff: e.target.value })}
                />
              )}
            </Field>
            <Field label="Applies to">
              {(p) => (
                <Select
                  {...p}
                  value={f.duration}
                  onChange={(e) => setF({ ...f, duration: e.target.value })}
                >
                  <option value="once">The first payment</option>
                  <option value="repeating">Several months</option>
                  <option value="forever">Every payment</option>
                </Select>
              )}
            </Field>
            {f.duration === 'repeating' && (
              <Field label="Months" error={errors.durationMonths}>
                {(p) => (
                  <Input
                    {...p}
                    type="number"
                    min={1}
                    max={36}
                    value={f.durationMonths}
                    onChange={(e) => setF({ ...f, durationMonths: e.target.value })}
                  />
                )}
              </Field>
            )}
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <Switch
                label="Retention offer"
                checked={f.isRetention}
                onChange={(v) => setF({ ...f, isRetention: v })}
              />{' '}
              Use as a retention offer
            </label>
          </div>
        </Dialog>
      )}
    </Card>
  );
}

function Payouts() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['admin-payouts'],
    queryFn: () => api.get('/admin/billing/payouts'),
  });
  const act = useMutation({
    mutationFn: ({ id, action }) => api.post(`/admin/billing/payouts/${id}/${action}`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-payouts'] }),
    onError: (e) => toast.error(e.message),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Referral payouts</CardTitle>
        <CardDescription>Pay by bank transfer, then mark as paid.</CardDescription>
      </CardHeader>
      <CardContent>
        {!q.data ? (
          <Skeleton className="h-40" />
        ) : !q.data.payouts.length ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No payout requests.</p>
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>Partner</TH>
                <TH>Amount</TH>
                <TH className="hidden md:table-cell">Bank details</TH>
                <TH>Status</TH>
                <TH>
                  <span className="sr-only">Actions</span>
                </TH>
              </TR>
            </THead>
            <TBody>
              {q.data.payouts.map((p) => (
                <TR key={p.id}>
                  <TD className="max-w-40">
                    <span className="block truncate font-medium">{p.user.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {p.user.email}
                    </span>
                  </TD>
                  <TD className="tabular-nums">{p.label}</TD>
                  <TD className="hidden text-xs md:table-cell">
                    {p.details
                      ? `${p.details.bankName} · ${p.details.accountNumber} · ${p.details.accountName}`
                      : '—'}
                  </TD>
                  <TD>
                    <Badge
                      variant={
                        p.status === 'paid'
                          ? 'success'
                          : p.status === 'rejected'
                            ? 'danger'
                            : 'warning'
                      }
                    >
                      {p.status}
                    </Badge>
                  </TD>
                  <TD className="text-right">
                    <div className="flex justify-end gap-1">
                      {p.status === 'requested' && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => act.mutate({ id: p.id, action: 'approve' })}
                        >
                          Approve
                        </Button>
                      )}
                      {['requested', 'approved'].includes(p.status) && (
                        <Button size="sm" onClick={() => act.mutate({ id: p.id, action: 'paid' })}>
                          Mark paid
                        </Button>
                      )}
                      {['requested', 'approved'].includes(p.status) && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => act.mutate({ id: p.id, action: 'reject' })}
                        >
                          Reject
                        </Button>
                      )}
                    </div>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

const ALL_GATEWAYS = ['paystack', 'flutterwave', 'stripe'];

/** Which gateway takes each currency first; the others stay as fallbacks. */
function CurrencyRouting({ settings, secrets }) {
  const g = useGroup('billing', settings.billing);
  const order = g.values.gatewayOrder ?? {};
  const first = (c) => order[c]?.[0] ?? '';
  const choose = (c, gw) =>
    g.setValues((v) => ({
      ...v,
      gatewayOrder: { ...v.gatewayOrder, [c]: [gw, ...ALL_GATEWAYS.filter((x) => x !== gw)] },
    }));
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>Which gateway takes each currency</CardTitle>
        <CardDescription>
          A workspace pays in its billing currency. If the chosen gateway has no key yet, the next
          one with a key is used.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="space-y-3"
          onSubmit={(e) => g.save(e, (v) => ({ gatewayOrder: v.gatewayOrder }))}
        >
          {[
            ['USD', 'US dollar payments'],
            ['NGN', 'Naira payments'],
          ].map(([c, label]) => (
            <Field key={c} label={label}>
              {(p) => (
                <Select {...p} value={first(c)} onChange={(e) => choose(c, e.target.value)}>
                  {ALL_GATEWAYS.map((gw) => (
                    <option key={gw} value={gw}>
                      {GATEWAY[gw]}
                      {secrets[`billing.${gw}.secretKey`]?.set ? '' : ' (no key yet)'}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          ))}
          <Button type="submit" loading={g.saving}>
            Save
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function Gateways({ settings, secrets }) {
  const initial = settings.billing;
  const g = useGroup('billing', initial);
  const test = useMutation({
    mutationFn: (gw) => api.post(`/admin/billing/gateways/${gw}/test`),
    onSuccess: (r) => toast.success(r.testMode ? 'Connected (test mode)' : 'Connected (live)'),
    onError: (e) => toast.error(e.message),
  });
  const origin = window.location.origin;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <CurrencyRouting settings={settings} secrets={secrets} />
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>Get paid in dollars, settled to your Nigerian bank</CardTitle>
          <CardDescription>
            Flutterwave: about 10 minutes once your account is approved.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ol className="list-decimal space-y-1.5 pl-5 text-sm">
            <li>
              Open a Flutterwave business account at app.flutterwave.com and finish the business
              verification (needed before live payments and settlements).
            </li>
            <li>
              In Flutterwave → Settings → Settlement, add your bank account: a USD domiciliary
              account to receive dollars, or keep USD in your Flutterwave wallet and convert it to
              naira and withdraw to your naira account.
            </li>
            <li>
              Copy your live Secret key from Settings → API keys and paste it in the Flutterwave
              card below.
            </li>
            <li>
              In Settings → Webhooks, paste the Webhook URL shown below and choose a secret hash;
              enter the same hash below.
            </li>
            <li>
              Press Test connection, then set “US dollar payments” to Flutterwave above. Workspaces
              billed in USD now pay by card in dollars.
            </li>
          </ol>
        </CardContent>
      </Card>
      {['paystack', 'flutterwave', 'stripe'].map((gw) => (
        <Card key={gw} className="min-w-0">
          <CardHeader>
            <CardTitle>{GATEWAY[gw]}</CardTitle>
            <CardDescription>
              {gw === 'stripe'
                ? 'USD cards worldwide.'
                : gw === 'paystack'
                  ? 'NGN cards, bank transfer and USSD.'
                  : 'NGN and USD cards. USD settles to a domiciliary account or your wallet.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <SecretField
              secretKey={`billing.${gw}.secretKey`}
              label="Secret key"
              status={secrets[`billing.${gw}.secretKey`]}
            />
            {gw === 'flutterwave' && (
              <SecretField
                secretKey="billing.flutterwave.webhookHash"
                label="Webhook secret hash"
                status={secrets['billing.flutterwave.webhookHash']}
                hint="Set the same value in Flutterwave → Settings → Webhooks."
              />
            )}
            {gw === 'stripe' && (
              <SecretField
                secretKey="billing.stripe.webhookSecret"
                label="Webhook signing secret"
                status={secrets['billing.stripe.webhookSecret']}
                hint="Events: checkout.session.completed, payment_intent.succeeded, payment_intent.payment_failed."
              />
            )}
            <Field label="Webhook URL" hint="Paste this in the gateway’s dashboard.">
              {(p) => <Input {...p} readOnly value={`${origin}/webhooks/billing/${gw}`} />}
            </Field>
            <Button
              variant="outline"
              size="sm"
              onClick={() => test.mutate(gw)}
              loading={test.isPending && test.variables === gw}
              disabled={!secrets[`billing.${gw}.secretKey`]?.set}
            >
              Test connection
            </Button>
          </CardContent>
        </Card>
      ))}
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>Invoices, renewals and programmes</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={g.save} className="grid gap-3 sm:grid-cols-2">
            <Field label="Tax name">{(p) => <Input {...p} {...g.bind('taxName')} />}</Field>
            <Field label="Tax rate (%)" error={g.errors.taxRate}>
              {(p) => (
                <Input {...p} {...g.bind('taxRate', { type: 'number' })} type="number" step="0.1" />
              )}
            </Field>
            <Field label="Your tax ID" optional>
              {(p) => <Input {...p} {...g.bind('sellerTaxId')} />}
            </Field>
            <Field label="Invoice prefix" error={g.errors.invoicePrefix}>
              {(p) => <Input {...p} {...g.bind('invoicePrefix')} />}
            </Field>
            <Field label="Grace period (days)">
              {(p) => <Input {...p} {...g.bind('graceDays', { type: 'number' })} type="number" />}
            </Field>
            <Field label="Agency wholesale (% of list)">
              {(p) => (
                <Input
                  {...p}
                  {...g.bind('agencyWholesalePercent', { type: 'number' })}
                  type="number"
                />
              )}
            </Field>
            <Field label="Referral commission (%)">
              {(p) => (
                <Input
                  {...p}
                  {...g.bind('referral.commissionPercent', { type: 'number' })}
                  type="number"
                />
              )}
            </Field>
            <Field label="Retention coupon code">
              {(p) => <Input {...p} {...g.bind('retention.couponCode')} />}
            </Field>
            <div className="sm:col-span-2">
              <Button type="submit" loading={g.saving}>
                Save
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

export default function AdminBilling() {
  const [params] = useSearchParams();
  const [tab, setTab] = useState(params.get('tab') || 'overview');
  const settings = useQuery({
    queryKey: ['admin-settings'],
    queryFn: () => api.get('/admin/settings'),
    enabled: tab === 'gateways' || tab === 'outreach' || tab === 'transfers',
  });
  return (
    <div>
      <PageHeader
        title="Billing"
        description="Subscription revenue, invoices, coupons, referral payouts and payment gateways."
      />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'overview', label: 'Overview' },
          { value: 'invoices', label: 'Invoices' },
          { value: 'transfers', label: 'Bank transfers' },
          { value: 'coupons', label: 'Coupons' },
          { value: 'payouts', label: 'Payouts' },
          { value: 'gateways', label: 'Gateways & settings' },
          { value: 'outreach', label: 'Reminders & calls' },
        ]}
      />
      {tab === 'overview' && <Overview />}
      {tab === 'invoices' && <Invoices />}
      {tab === 'transfers' && <BankTransfers settings={settings.data?.settings} />}
      {tab === 'coupons' && <Coupons />}
      {tab === 'payouts' && <Payouts />}
      {tab === 'outreach' &&
        (settings.data ? (
          <BillingOutreach settings={settings.data.settings} secrets={settings.data.secrets} />
        ) : (
          <Skeleton className="h-80 rounded-xl" />
        ))}
      {tab === 'gateways' &&
        (settings.data ? (
          <Gateways settings={settings.data.settings} secrets={settings.data.secrets} />
        ) : settings.error ? (
          <ErrorState error={settings.error} />
        ) : (
          <Skeleton className="h-80 rounded-xl" />
        ))}
    </div>
  );
}
