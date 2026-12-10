import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CreditCard, Download, Minus, Plus, Receipt, Star, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Alert, Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { BillingTabs, LIMIT_LABELS, SubStatus, date } from './common';

/** Follow the server's answer to a payment-starting request. */
export function handlePay(r, qc, workspace) {
  if (r?.url) {
    window.location.href = r.url;
    return;
  }
  if (r?.paid) toast.success('Payment received');
  if (r?.scheduled) toast.success(`Your plan changes on ${date(r.effectiveAt)}`);
  if (r?.changed) toast.success('Plan updated');
  qc.invalidateQueries({ queryKey: ['billing', workspace.id] });
  qc.invalidateQueries({ queryKey: ['workspaces'] });
}

function Meter({ label, used, limit }) {
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  return (
    <div className="min-w-0">
      <div className="mb-1 flex items-baseline justify-between gap-2 text-sm">
        <span className="min-w-0 truncate text-muted-foreground">{label}</span>
        <span className="shrink-0 tabular-nums">
          {Number(used ?? 0).toLocaleString()} /{' '}
          {limit == null ? '∞' : Number(limit).toLocaleString()}
        </span>
      </div>
      <div
        className="h-2 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-label={label}
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className={cn(
            'h-full rounded-full',
            pct >= 100 ? 'bg-danger' : pct >= 80 ? 'bg-warning' : 'bg-primary',
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

function CancelDialog({ workspace, sub, onClose }) {
  const qc = useQueryClient();
  const info = useQuery({
    queryKey: ['billing-cancel', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/billing/cancel`),
  });
  const [reason, setReason] = useState('');
  const [feedback, setFeedback] = useState('');
  const go = useMutation({
    mutationFn: (acceptOffer) =>
      api.post(`/w/${workspace.id}/billing/cancel`, {
        reason,
        feedback: feedback || null,
        acceptOffer,
      }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['billing', workspace.id] });
      toast.success(
        r.kept
          ? `Discount applied: ${r.offer.label}`
          : sub.status === 'trialing'
            ? 'Trial ended'
            : `Your plan ends on ${date(r.effectiveAt)}`,
      );
      onClose();
    },
    onError: (e) => toast.error(e.message),
  });
  const offer = info.data?.offer;
  return (
    <Dialog
      open
      onClose={onClose}
      title="Cancel your plan?"
      description={
        sub.status === 'trialing'
          ? 'Your trial ends now and you move to the Free plan.'
          : `You keep everything until ${date(sub.currentPeriodEnd)}, then move to the Free plan. Your data stays.`
      }
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Keep my plan
          </Button>
          <Button
            variant="destructive"
            onClick={() => go.mutate(false)}
            loading={go.isPending && go.variables === false}
            disabled={!reason}
          >
            Cancel plan
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Why are you leaving?">
          {(p) => (
            <Select {...p} value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="">Choose a reason…</option>
              {Object.entries(info.data?.reasons ?? {}).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Anything we could do better?" optional>
          {(p) => (
            <Textarea
              {...p}
              rows={3}
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
            />
          )}
        </Field>
        {offer && reason && (
          <Alert
            variant="success"
            title={`Stay and get ${offer.label}`}
            action={
              <Button
                size="sm"
                onClick={() => go.mutate(true)}
                loading={go.isPending && go.variables === true}
              >
                Apply discount
              </Button>
            }
          >
            We’d love to keep helping your business.
          </Alert>
        )}
      </div>
    </Dialog>
  );
}

function DetailsCard({ workspace, details }) {
  const qc = useQueryClient();
  const [d, setD] = useState({ legalName: '', email: '', address: '', taxId: '', ...details });
  const [errors, setErrors] = useState({});
  const save = useMutation({
    mutationFn: () => api.put(`/w/${workspace.id}/billing/details`, d),
    onSuccess: () => {
      setErrors({});
      toast.success('Billing details saved');
      qc.invalidateQueries({ queryKey: ['billing', workspace.id] });
    },
    onError: (e) => setErrors(e.fields ?? {}),
  });
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>Billing details</CardTitle>
        <CardDescription>Shown on your invoices.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Field label="Business name" optional>
          {(p) => (
            <Input
              {...p}
              value={d.legalName}
              onChange={(e) => setD({ ...d, legalName: e.target.value })}
              placeholder={workspace.name}
            />
          )}
        </Field>
        <Field label="Invoice email" optional error={errors.email}>
          {(p) => (
            <Input
              {...p}
              type="email"
              value={d.email}
              onChange={(e) => setD({ ...d, email: e.target.value })}
            />
          )}
        </Field>
        <Field label="Address" optional>
          {(p) => (
            <Textarea
              {...p}
              rows={2}
              value={d.address}
              onChange={(e) => setD({ ...d, address: e.target.value })}
            />
          )}
        </Field>
        <Field label="Tax ID (TIN / VAT)" optional>
          {(p) => (
            <Input {...p} value={d.taxId} onChange={(e) => setD({ ...d, taxId: e.target.value })} />
          )}
        </Field>
        <Button variant="outline" onClick={() => save.mutate()} loading={save.isPending}>
          Save details
        </Button>
      </CardContent>
    </Card>
  );
}

function Addons({ workspace, data, highlight }) {
  const qc = useQueryClient();
  const [qty, setQty] = useState(() =>
    Object.fromEntries(data.addons.map((a) => [a.key, a.quantity])),
  );
  const buy = useMutation({
    mutationFn: ({ key, quantity }) =>
      api.post(`/w/${workspace.id}/billing/addons`, { key, quantity }),
    onSuccess: (r) => {
      if (r.changed) toast.success('Add-ons updated');
      handlePay(r, qc, workspace);
    },
    onError: (e) => toast.error(e.message),
  });
  const overage = useMutation({
    mutationFn: (allow) => api.put(`/w/${workspace.id}/billing/overage`, { allow }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['billing', workspace.id] }),
  });
  const paid = ['active', 'past_due'].includes(data.subscription.status);
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>Add-ons and top-ups</CardTitle>
        <CardDescription>
          Need a bit more without changing plan? Top-ups add to this month’s allowance.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {data.addons.map((a) => (
          <div
            key={a.key}
            className={cn(
              'flex flex-wrap items-center gap-3 rounded-lg border border-border p-3',
              highlight === a.limit && 'border-primary ring-2 ring-primary/20',
            )}
          >
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{a.label}</p>
              <p className="text-xs text-muted-foreground">
                {a.priceLabel}
                {a.recurring && a.quantity ? ` · you have ${a.quantity}` : ''}
              </p>
            </div>
            {a.recurring ? (
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  size="icon"
                  variant="outline"
                  aria-label={`Fewer: ${a.label}`}
                  onClick={() => setQty({ ...qty, [a.key]: Math.max(0, (qty[a.key] ?? 0) - 1) })}
                >
                  <Minus className="size-4" />
                </Button>
                <span className="w-8 text-center tabular-nums">{qty[a.key] ?? 0}</span>
                <Button
                  size="icon"
                  variant="outline"
                  aria-label={`More: ${a.label}`}
                  onClick={() => setQty({ ...qty, [a.key]: (qty[a.key] ?? 0) + 1 })}
                >
                  <Plus className="size-4" />
                </Button>
                <Button
                  size="sm"
                  className="ml-1"
                  disabled={!paid || (qty[a.key] ?? 0) === a.quantity}
                  loading={buy.isPending && buy.variables?.key === a.key}
                  onClick={() => buy.mutate({ key: a.key, quantity: qty[a.key] })}
                >
                  Update
                </Button>
              </div>
            ) : (
              <Button
                size="sm"
                variant="outline"
                className="shrink-0"
                loading={buy.isPending && buy.variables?.key === a.key}
                onClick={() => buy.mutate({ key: a.key, quantity: 1 })}
              >
                Buy
              </Button>
            )}
          </div>
        ))}
        {!paid && (
          <p className="text-xs text-muted-foreground">
            Extra seats and phone lines need a paid plan. Top-ups work on any plan.
          </p>
        )}
        {data.limits.voice_minutes != null && paid && (
          <div className="flex items-center justify-between gap-4 border-t border-border pt-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">Pay as you go for voice</p>
              <p className="text-xs text-muted-foreground">
                When minutes run out, keep answering calls at {data.overageRate} a minute, billed
                with your renewal. Off: calls go to voicemail.
              </p>
            </div>
            <Switch
              label="Pay as you go for voice"
              checked={data.subscription.allowOverage}
              onChange={(v) => overage.mutate(v)}
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function Billing() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [canceling, setCanceling] = useState(false);
  const [removing, setRemoving] = useState(null);
  const q = useQuery({
    queryKey: ['billing', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/billing`),
  });
  useEffect(() => {
    const p = params.get('payment');
    if (!p) return;
    if (p === 'paid') toast.success('Payment received. Thank you!');
    else if (p === 'failed') toast.error('The payment didn’t go through. Please try again.');
    else toast.message('We’re waiting for the payment to be confirmed.');
    params.delete('payment');
    setParams(params, { replace: true });
    qc.invalidateQueries({ queryKey: ['billing', workspace.id] });
  }, [params, setParams, qc, workspace.id]);
  const resume = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/billing/resume`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['billing', workspace.id] }),
  });
  const payInvoice = useMutation({
    mutationFn: ({ id, saved }) =>
      api.post(`/w/${workspace.id}/billing/invoices/${id}/pay`, { useSavedCard: saved }),
    onSuccess: (r) => handlePay(r, qc, workspace),
    onError: (e) => toast.error(e.message),
  });
  // Pay to the platform's bank account (D-114): opens the transfer page with the account details.
  const payTransfer = useMutation({
    mutationFn: (id) => api.post(`/w/${workspace.id}/billing/invoices/${id}/transfer`),
    onSuccess: (r) => {
      window.location.href = r.url;
    },
    onError: (e) => toast.error(e.message),
  });
  const makeDefault = useMutation({
    mutationFn: (id) => api.post(`/w/${workspace.id}/billing/methods/${id}/default`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['billing', workspace.id] }),
  });
  const remove = useMutation({
    mutationFn: (id) => api.del(`/w/${workspace.id}/billing/methods/${id}`),
    onSuccess: () => {
      setRemoving(null);
      qc.invalidateQueries({ queryKey: ['billing', workspace.id] });
    },
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const d = q.data;
  const isAgency = workspace.plan?.code === 'agency' || d?.subscription.plan.code === 'agency';
  return (
    <div>
      <PageHeader title="Billing" description="Your plan, usage, invoices and payment details." />
      <BillingTabs agency={isAgency} />
      {!d ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : d.managedBy ? (
        <Alert title={`Billing is handled by ${d.managedBy}`}>
          Your agency manages this workspace’s plan ({d.subscription.plan.name}). Contact them to
          change it.
        </Alert>
      ) : (
        (() => {
          const s = d.subscription;
          const open = d.invoices.find((i) => i.status === 'open');
          const def = d.paymentMethods.find((m) => m.isDefault);
          return (
            <div className="space-y-4">
              {d.demo && (
                <Alert title="Demo payments">
                  Online payments aren’t connected yet, so a demo checkout stands in. No real money
                  moves.
                </Alert>
              )}
              {s.status === 'past_due' && open && (
                <Alert
                  variant="danger"
                  title={`We couldn’t collect ${open.totalLabel}`}
                  action={
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        onClick={() => payInvoice.mutate({ id: open.id, saved: false })}
                        loading={payInvoice.isPending}
                      >
                        Pay now
                      </Button>
                      {d.bankTransfer?.enabled && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => payTransfer.mutate(open.id)}
                          loading={payTransfer.isPending}
                        >
                          Pay by bank transfer
                        </Button>
                      )}
                    </div>
                  }
                >
                  {s.nextAttemptAt ? `We’ll retry on ${date(s.nextAttemptAt)}. ` : ''}Your plan
                  stays active until {date(s.graceUntil)}.
                </Alert>
              )}
              {s.status === 'trialing' && (
                <Alert
                  variant="info"
                  title={`Your free trial ends on ${date(s.trialEnd)}`}
                  action={
                    <Link
                      to={wsPath(workspace, 'billing/plans')}
                      className={buttonVariants({ size: 'sm' })}
                    >
                      Choose a plan
                    </Link>
                  }
                >
                  Pick a plan to keep your channels and assistant running. Unused trial days are
                  added to your first month.
                </Alert>
              )}
              {s.cancelAtPeriodEnd && (
                <Alert
                  variant="warning"
                  title={`Your ${s.plan.name} plan ends on ${date(s.currentPeriodEnd)}`}
                  action={
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => resume.mutate()}
                      loading={resume.isPending}
                    >
                      Keep my plan
                    </Button>
                  }
                >
                  After that you move to the Free plan. Your data stays.
                </Alert>
              )}
              {d.pendingPlan && !s.cancelAtPeriodEnd && (
                <Alert
                  variant="info"
                  title={`Moving to ${d.pendingPlan.name} on ${date(s.currentPeriodEnd)}`}
                >
                  You keep {s.plan.name} until then.
                </Alert>
              )}
              <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <Card className="min-w-0">
                  <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <CardDescription>Current plan</CardDescription>
                      <CardTitle className="mt-1 flex flex-wrap items-center gap-2 text-2xl">
                        {s.plan.name} <SubStatus value={s.status} />
                      </CardTitle>
                    </div>
                    <Link
                      to={wsPath(workspace, 'billing/plans')}
                      className={buttonVariants({ variant: 'outline', size: 'sm' })}
                    >
                      Change plan
                    </Link>
                  </CardHeader>
                  <CardContent className="space-y-2 text-sm">
                    {['active', 'past_due'].includes(s.status) && (
                      <p>
                        <span className="text-lg font-semibold">{d.price}</span>{' '}
                        <span className="text-muted-foreground">
                          / {s.interval === 'yearly' ? 'year' : 'month'}
                        </span>
                      </p>
                    )}
                    {s.status === 'active' && !s.cancelAtPeriodEnd && (
                      <p className="text-muted-foreground">
                        Renews on {date(s.currentPeriodEnd)}
                        {def ? ` with ${def.label}` : ' (you’ll get a payment link)'}.
                      </p>
                    )}
                    {d.coupon && (
                      <p>
                        <Badge variant="success">{d.coupon.code}</Badge>{' '}
                        <span className="text-muted-foreground">{d.coupon.label}</span>
                      </p>
                    )}
                    {s.status === 'free' && (
                      <p className="text-muted-foreground">
                        Upgrade for WhatsApp, more AI messages, the AI receptionist and more.
                      </p>
                    )}
                    {['active', 'past_due', 'trialing'].includes(s.status) &&
                      !s.cancelAtPeriodEnd && (
                        <Button
                          variant="link"
                          className="px-0 text-muted-foreground"
                          onClick={() => setCanceling(true)}
                        >
                          Cancel plan
                        </Button>
                      )}
                  </CardContent>
                </Card>
                <Card className="min-w-0">
                  <CardHeader>
                    <CardTitle>Usage</CardTitle>
                  </CardHeader>
                  <CardContent className="grid gap-3 sm:grid-cols-2">
                    {Object.entries(LIMIT_LABELS)
                      .filter(([k]) => d.limits[k] != null && (d.limits[k] > 0 || d.usage[k] > 0))
                      .map(([k, l]) => (
                        <Meter key={k} label={l} used={d.usage[k] ?? 0} limit={d.limits[k]} />
                      ))}
                  </CardContent>
                </Card>
              </div>
              <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <Addons
                  workspace={workspace}
                  data={d}
                  highlight={params.get('addon')}
                  key={d.addons.map((a) => a.quantity).join(',')}
                />
                <Card className="min-w-0">
                  <CardHeader>
                    <CardTitle>Payment methods</CardTitle>
                    <CardDescription>
                      Cards are saved securely by our payment partner when you pay, for automatic
                      renewals.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    {!d.paymentMethods.length ? (
                      <p className="py-4 text-center text-sm text-muted-foreground">
                        No saved card yet. You’ll add one at your first payment.
                      </p>
                    ) : (
                      <ul className="divide-y divide-border">
                        {d.paymentMethods.map((m) => (
                          <li key={m.id} className="flex items-center gap-3 py-2.5">
                            <CreditCard className="size-5 shrink-0 text-muted-foreground" />
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-sm font-medium">{m.label}</p>
                              <p className="text-xs text-muted-foreground">
                                Expires {String(m.expMonth ?? '').padStart(2, '0')}/{m.expYear} ·{' '}
                                {m.gateway}
                              </p>
                            </div>
                            {m.isDefault ? (
                              <Badge variant="secondary" className="shrink-0">
                                Default
                              </Badge>
                            ) : (
                              <Button
                                size="icon"
                                variant="ghost"
                                className="shrink-0"
                                aria-label={`Make ${m.label} the default`}
                                onClick={() => makeDefault.mutate(m.id)}
                              >
                                <Star className="size-4" />
                              </Button>
                            )}
                            <Button
                              size="icon"
                              variant="ghost"
                              className="shrink-0"
                              aria-label={`Remove ${m.label}`}
                              onClick={() => setRemoving(m)}
                            >
                              <Trash2 className="size-4" />
                            </Button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </CardContent>
                </Card>
              </div>
              <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                <Card className="min-w-0">
                  <CardHeader>
                    <CardTitle>Invoices</CardTitle>
                  </CardHeader>
                  <CardContent>
                    {!d.invoices.length ? (
                      <EmptyState
                        icon={Receipt}
                        title="No invoices yet"
                        description="Invoices and receipts appear here after your first payment."
                      />
                    ) : (
                      <Table>
                        <THead>
                          <TR>
                            <TH>Invoice</TH>
                            <TH className="hidden sm:table-cell">Date</TH>
                            <TH>Total</TH>
                            <TH>Status</TH>
                            <TH>
                              <span className="sr-only">Actions</span>
                            </TH>
                          </TR>
                        </THead>
                        <TBody>
                          {d.invoices.map((i) => (
                            <TR key={i.id}>
                              <TD className="max-w-44">
                                <span className="block truncate font-medium">{i.number}</span>
                                <span className="block truncate text-xs text-muted-foreground">
                                  {i.lines[0]?.description}
                                </span>
                              </TD>
                              <TD className="hidden whitespace-nowrap sm:table-cell">
                                {date(i.createdAt)}
                              </TD>
                              <TD className="whitespace-nowrap tabular-nums">{i.totalLabel}</TD>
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
                                  {i.status === 'open'
                                    ? 'Due'
                                    : i.status === 'paid'
                                      ? 'Paid'
                                      : i.status}
                                </Badge>
                                {i.status === 'open' &&
                                  d.bankTransfer?.byInvoice?.[i.id]?.status === 'claimed' && (
                                    <span className="mt-1 block text-xs text-muted-foreground">
                                      Transfer being checked
                                    </span>
                                  )}
                                {i.status === 'open' &&
                                  d.bankTransfer?.byInvoice?.[i.id]?.status === 'rejected' && (
                                    <span className="mt-1 block text-xs text-danger">
                                      Transfer not found
                                    </span>
                                  )}
                              </TD>
                              <TD className="text-right">
                                <div className="flex justify-end gap-1">
                                  {i.status === 'open' && (
                                    <Button
                                      size="sm"
                                      onClick={() => payInvoice.mutate({ id: i.id, saved: false })}
                                    >
                                      Pay
                                    </Button>
                                  )}
                                  {i.status === 'open' && d.bankTransfer?.enabled && (
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => payTransfer.mutate(i.id)}
                                      aria-label={`Pay ${i.number} by bank transfer`}
                                    >
                                      Transfer
                                    </Button>
                                  )}
                                  <a
                                    href={i.pdfUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className={buttonVariants({ size: 'icon', variant: 'ghost' })}
                                    aria-label={`Download ${i.number}`}
                                  >
                                    <Download className="size-4" />
                                  </a>
                                </div>
                              </TD>
                            </TR>
                          ))}
                        </TBody>
                      </Table>
                    )}
                  </CardContent>
                </Card>
                <DetailsCard
                  workspace={workspace}
                  details={d.details}
                  key={JSON.stringify(d.details)}
                />
              </div>
              {canceling && (
                <CancelDialog workspace={workspace} sub={s} onClose={() => setCanceling(false)} />
              )}
              <ConfirmDialog
                open={Boolean(removing)}
                onClose={() => setRemoving(null)}
                onConfirm={() => remove.mutate(removing.id)}
                loading={remove.isPending}
                destructive
                title="Remove this card?"
                description="Renewals will need a payment link until you add another card."
                confirmLabel="Remove card"
              />
            </div>
          );
        })()
      )}
    </div>
  );
}
