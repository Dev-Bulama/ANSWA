import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, ExternalLink, FileText, Landmark, Link2, MessageSquare } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/form';
import { Badge, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { copyText } from '@/pages/app/channels/common';
import { TransferReview } from '@/components/TransferReview';
import { OrderStatus, ORDER_STATUS, PAYMENT } from './common';

const FULFIL = {
  pending: ['secondary', 'Waiting for payment'],
  awaiting: ['warning', 'Send it to the customer'],
  processing: ['default', 'Being delivered'],
  delivered: ['success', 'Delivered'],
  failed: ['danger', 'Automatic delivery failed'],
};

/** Token / airtime / data line (D-110): what the customer entered, what was sent, and the send form. */
/** Why a paid line is waiting for the team (D-169). */
const WAITING = {
  manual:
    'Waiting for your team: this product is set to “My team sends”. Send it below, or buy it now from VTpass. To make it automatic, edit the product and choose Delivery → Automatic from my VTpass wallet.',
  no_provider:
    'Waiting for your team: no VTpass account is connected, so it couldn’t be bought automatically. Connect VTpass under Commerce → Utilities, then tap “Buy it now from VTpass”.',
  no_service_id:
    'Waiting for your team: the product has no VTpass service ID (e.g. mtn, glo, ikeja-electric). Add it on the product, then tap “Buy it now from VTpass”.',
};

function UtilityLine({ order, item, canAct, onDone }) {
  const { workspace } = useWorkspace();
  const d = item.utility ?? {};
  const [token, setToken] = useState('');
  const [units, setUnits] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [variant, label] = FULFIL[item.fulfilStatus] ?? ['secondary', item.fulfilStatus];
  const money = (n) =>
    new Intl.NumberFormat('en-NG', { style: 'currency', currency: order.currency }).format(n / 100);
  const canSend =
    canAct &&
    order.paymentStatus === 'paid' &&
    ['awaiting', 'failed', 'processing'].includes(item.fulfilStatus);
  const call = async (path, body) => {
    setBusy(true);
    try {
      const r = await api.post(
        `/w/${workspace.id}/orders/${order.id}/lines/${item.id}/${path}`,
        body,
      );
      onDone(r);
      toast.success(
        path === 'deliver'
          ? 'Sent to the customer'
          : path === 'receipt'
            ? 'Receipt sent to the customer'
            : 'Tried again',
      );
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="ml-11 mt-2 space-y-2 rounded-lg border border-border bg-muted/40 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={variant}>{label}</Badge>
        <span className="text-xs text-muted-foreground">
          {d.accountLabel}: <b className="text-foreground">{d.account}</b>
          {d.meterType && ` · ${d.meterType}`}
          {d.customerName && ` · ${d.customerName}`}
          {d.amount != null && ` · ${money(d.amount)}`}
          {d.fee ? ` + ${money(d.fee)} charge` : ''}
          {d.serviceId && ` · ${d.serviceId}`}
        </span>
      </div>
      {item.delivery?.token && (
        <p className="break-all font-mono text-base font-semibold tracking-wide">
          {item.delivery.token}
        </p>
      )}
      {item.fulfilStatus === 'delivered' && (
        <p className="text-xs text-muted-foreground">
          {item.delivery?.units && `${item.delivery.units} kWh · `}
          {item.delivery?.by === 'auto'
            ? 'Bought automatically from your VTpass wallet'
            : item.delivery?.by === 'demo'
              ? 'Demo delivery (no real purchase)'
              : 'Sent by your team'}
          {item.delivery?.reference && ` · Ref ${item.delivery.reference}`}
        </p>
      )}
      {item.fulfilStatus === 'delivered' && (
        <div className="flex flex-wrap gap-2">
          <a
            href={`/api/w/${workspace.id}/orders/${order.id}/lines/${item.id}/receipt.jpg`}
            target="_blank"
            rel="noreferrer"
            className={buttonVariants({ size: 'sm', variant: 'outline' })}
          >
            View receipt
          </a>
          {canAct && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              loading={busy}
              onClick={() => call('receipt')}
            >
              Send receipt again
            </Button>
          )}
        </div>
      )}
      {item.fulfilStatus === 'awaiting' && WAITING[item.delivery?.waiting] && (
        <p className="rounded-md border border-warning/30 bg-warning/10 p-2 text-xs text-foreground">
          {WAITING[item.delivery.waiting]}
        </p>
      )}
      {item.fulfilStatus === 'failed' && item.delivery?.error && (
        <p className="text-xs text-danger">{item.delivery.error}</p>
      )}
      {canSend && (
        <form
          className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_7rem]"
          onSubmit={(e) => {
            e.preventDefault();
            call('deliver', { token: token || null, units: units || null, note: note || null });
          }}
        >
          <Input
            aria-label="Token or PIN"
            placeholder={
              d.service === 'electricity'
                ? 'Token, e.g. 1234-5678-9012-3456-7890'
                : 'PIN / code (leave empty if it was a direct top-up)'
            }
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
          {d.service === 'electricity' ? (
            <Input
              aria-label="Units (kWh)"
              placeholder="Units (kWh)"
              value={units}
              onChange={(e) => setUnits(e.target.value)}
            />
          ) : (
            <span />
          )}
          <Input
            className="sm:col-span-2"
            aria-label="Note to the customer"
            placeholder="Note to the customer (optional)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <Button type="submit" size="sm" loading={busy}>
              Send to customer
            </Button>
            {['failed', 'processing', 'awaiting'].includes(item.fulfilStatus) && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => call('retry')}
              >
                {item.fulfilStatus === 'awaiting'
                  ? 'Buy it now from VTpass'
                  : 'Try automatic delivery again'}
              </Button>
            )}
          </div>
        </form>
      )}
      {item.fulfilStatus === 'pending' && order.paymentStatus !== 'paid' && (
        <p className="text-xs text-muted-foreground">
          {d.service === 'electricity' ? 'The token' : 'The recharge'} goes out as soon as the
          customer pays.
        </p>
      )}
    </div>
  );
}

const ACTION_LABEL = {
  paid: 'Mark as paid',
  processing: 'Start preparing',
  ready: 'Ready for pickup',
  out_for_delivery: 'Out for delivery',
  completed: 'Mark completed',
  cancelled: 'Cancel order',
  refunded: 'Mark refunded',
};

export default function OrderDetail() {
  const { orderId } = useParams();
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const canAct = ['owner', 'admin', 'agent'].includes(workspace.role);
  const key = ['order', workspace.id, orderId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/orders/${orderId}`),
  });
  const transferQ = useQuery({
    queryKey: ['transfer-settings', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/payments/transfer`),
  });
  const transferOn = Boolean(transferQ.data?.available);
  const [confirm, setConfirm] = useState(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (q.isLoading) return <Skeleton className="h-96 rounded-xl" />;
  const o = q.data.order;
  const move = async (status, opts = {}) => {
    setBusy(true);
    try {
      const r = await api.post(`/w/${workspace.id}/orders/${o.id}/status`, {
        status,
        note: opts.note || null,
        notifyCustomer: opts.notify ?? true,
      });
      qc.setQueryData(key, r);
      qc.invalidateQueries({ queryKey: ['orders', workspace.id] });
      qc.invalidateQueries({ queryKey: ['commerce-summary', workspace.id] });
      toast.success(`Order #${o.number}: ${ORDER_STATUS[status][1]}`);
      setConfirm(null);
      setNote('');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  const payLink = async (method = null) => {
    try {
      const r = await api.post(`/w/${workspace.id}/orders/${o.id}/payment-link`, { method });
      await copyText(
        r.payment.checkoutUrl,
        method === 'transfer' ? 'Bank transfer link copied' : 'Payment link copied',
      );
      qc.invalidateQueries({ queryKey: key });
    } catch (err) {
      toast.error(err.message);
    }
  };
  return (
    <div>
      <Link
        to={wsPath(workspace, 'orders')}
        className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Orders
      </Link>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            Order #{o.number} <OrderStatus status={o.status} />
          </span>
        }
        description={`${formatDate(o.createdAt, { time: true })} · ${o.externalRef ? `WooCommerce order #${o.externalRef}` : o.channel} · ${PAYMENT[o.paymentStatus]}`}
        actions={
          <>
            <a
              className={buttonVariants({ variant: 'outline' })}
              href={`/api/w/${workspace.id}/orders/${o.id}/receipt.pdf`}
              target="_blank"
              rel="noreferrer"
            >
              <FileText className="size-4" /> {o.paymentStatus === 'paid' ? 'Receipt' : 'Invoice'}
            </a>
            <a
              className={buttonVariants({ variant: 'outline' })}
              href={o.statusUrl}
              target="_blank"
              rel="noreferrer"
            >
              Customer view <ExternalLink className="size-4" />
            </a>
          </>
        }
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div className="min-w-0 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Items</CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="divide-y divide-border">
                {o.items.map((i, n) => (
                  <li key={n} className="py-2 text-sm">
                    <div className="flex gap-3">
                      <span className="w-8 shrink-0 text-muted-foreground">{i.qty}×</span>
                      <span className="min-w-0 flex-1 break-words">{i.name}</span>
                      <span className="tabular-nums">{i.totalLabel}</span>
                    </div>
                    {i.download && (
                      <div className="mt-1 flex flex-wrap items-center gap-2 pl-11 text-xs text-muted-foreground">
                        <span>
                          📥 Download ·{' '}
                          {o.paymentStatus === 'paid'
                            ? `used ${i.downloads} of 10 times`
                            : 'available once paid'}
                        </span>
                        {canAct && i.downloads >= 10 && (
                          <button
                            type="button"
                            className="underline"
                            onClick={async () => {
                              const r = await api.post(
                                `/w/${workspace.id}/orders/${o.id}/downloads/reset`,
                              );
                              qc.setQueryData(key, r);
                              toast.success('The buyer can download again');
                            }}
                          >
                            Reset downloads
                          </button>
                        )}
                      </div>
                    )}
                    {i.fulfilStatus && (
                      <UtilityLine
                        order={o}
                        item={i}
                        canAct={canAct}
                        onDone={(r) => {
                          qc.setQueryData(key, r);
                          qc.invalidateQueries({ queryKey: ['orders', workspace.id] });
                        }}
                      />
                    )}
                  </li>
                ))}
              </ul>
              <div className="mt-3 space-y-1 border-t border-border pt-3 text-sm">
                <Row label="Subtotal" value={o.subtotalLabel} />
                {o.discount > 0 && (
                  <Row
                    label={`Discount${o.couponCode ? ` (${o.couponCode})` : ''}`}
                    value={`−${o.discountLabel}`}
                  />
                )}
                {o.fulfilment === 'delivery' && <Row label="Delivery" value={o.deliveryLabel} />}
                <Row label="Total" value={o.totalLabel} bold />
              </div>
            </CardContent>
          </Card>
          {canAct && o.next.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Update the order</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2">
                {o.next.map((s) => (
                  <Button
                    key={s}
                    variant={
                      ['cancelled', 'refunded'].includes(s)
                        ? 'outline'
                        : s === o.next[0]
                          ? 'default'
                          : 'outline'
                    }
                    className={['cancelled', 'refunded'].includes(s) ? 'text-danger' : ''}
                    onClick={() =>
                      ['cancelled', 'refunded', 'paid'].includes(s) ? setConfirm(s) : move(s)
                    }
                    disabled={busy}
                  >
                    {ACTION_LABEL[s]}
                  </Button>
                ))}
                {o.paymentStatus === 'unpaid' && !['cancelled', 'refunded'].includes(o.status) && (
                  <Button variant="outline" onClick={() => payLink()}>
                    <Link2 className="size-4" /> Copy payment link
                  </Button>
                )}
                {o.paymentStatus === 'unpaid' &&
                  !['cancelled', 'refunded'].includes(o.status) &&
                  transferOn && (
                    <Button variant="outline" onClick={() => payLink('transfer')}>
                      <Landmark className="size-4" /> Copy bank transfer link
                    </Button>
                  )}
                <p className="w-full text-xs text-muted-foreground">
                  The customer gets a message in their chat (and an email if we have one) at each
                  step.
                </p>
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle>Timeline</CardTitle>
            </CardHeader>
            <CardContent>
              <ol className="space-y-3 border-l border-border pl-4 text-sm">
                {o.events.map((e, i) => (
                  <li key={i} className="relative">
                    <span
                      className="absolute -left-[21px] top-1.5 size-2.5 rounded-full bg-primary"
                      aria-hidden
                    />
                    <span className="font-medium capitalize">{e.type}</span>
                    {e.detail && <span className="text-muted-foreground"> · {e.detail}</span>}
                    <div className="text-xs text-muted-foreground">
                      {formatDate(e.at, { time: true })}
                      {e.by && ` · ${e.by}`}
                    </div>
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
        </div>
        <div className="min-w-0 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Customer</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-sm">
              <p className="font-medium">{o.customer.name ?? '—'}</p>
              {o.customer.phone && <p>{o.customer.phone}</p>}
              {o.customer.email && <p className="break-all">{o.customer.email}</p>}
              <div className="flex flex-wrap gap-2 pt-2">
                {o.customer.contactId && (
                  <Link
                    className={buttonVariants({ variant: 'outline', size: 'sm' })}
                    to={wsPath(workspace, `contacts/${o.customer.contactId}`)}
                  >
                    Contact
                  </Link>
                )}
                {o.conversationId && (
                  <Link
                    className={buttonVariants({ variant: 'outline', size: 'sm' })}
                    to={wsPath(workspace, `inbox/${o.conversationId}`)}
                  >
                    <MessageSquare className="size-4" /> Conversation
                  </Link>
                )}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="capitalize">
                {o.fulfilment === 'none'
                  ? 'Fulfilment'
                  : o.fulfilment === 'table'
                    ? 'Dine in'
                    : o.fulfilment}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-sm">
              {o.fulfilment === 'delivery' ? (
                <>
                  <p className="whitespace-pre-wrap">{o.address}</p>
                  {o.zone && (
                    <p className="text-muted-foreground">
                      {o.zone.name}
                      {o.zone.eta ? ` · ${o.zone.eta}` : ''}
                    </p>
                  )}
                </>
              ) : (
                <p className="text-muted-foreground">
                  {o.fulfilment === 'pickup'
                    ? 'Customer collects.'
                    : o.fulfilment === 'table'
                      ? `Bring it to table ${o.table}.`
                      : 'Nothing to deliver.'}
                </p>
              )}
              {o.note && <p className="rounded-md bg-muted p-2">“{o.note}”</p>}
            </CardContent>
          </Card>
          {o.transfer && (
            <Card>
              <CardHeader>
                <CardTitle>Bank transfer</CardTitle>
              </CardHeader>
              <CardContent>
                <TransferReview
                  transfer={o.transfer}
                  compact
                  canAct={canAct}
                  onConfirm={async () => {
                    await api.post(`/w/${workspace.id}/transfers/${o.transfer.id}/confirm`);
                    toast.success('Payment confirmed. The customer has been told.');
                    qc.invalidateQueries({ queryKey: key });
                    qc.invalidateQueries({ queryKey: ['orders', workspace.id] });
                  }}
                  onReject={async (reason) => {
                    await api.post(`/w/${workspace.id}/transfers/${o.transfer.id}/reject`, {
                      reason,
                    });
                    toast.success('Marked as not received. The customer has been told.');
                    qc.invalidateQueries({ queryKey: key });
                  }}
                />
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle>Payments</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              {!o.payments.length && (
                <p className="text-muted-foreground">No payment attempts yet.</p>
              )}
              {o.payments.map((p) => (
                <div key={p.id} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate capitalize">
                    {p.provider} · {p.amountLabel}
                    <span className="block truncate text-xs text-muted-foreground">
                      {p.reference}
                    </span>
                  </span>
                  <Badge
                    variant={
                      p.status === 'succeeded'
                        ? 'success'
                        : p.status === 'pending'
                          ? 'warning'
                          : 'secondary'
                    }
                  >
                    {p.status}
                  </Badge>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      </div>
      <Dialog
        open={Boolean(confirm)}
        onClose={() => setConfirm(null)}
        size="sm"
        title={confirm ? `${ACTION_LABEL[confirm]}?` : ''}
        description={
          confirm === 'paid'
            ? 'Use this when the customer paid by transfer or cash. Online payments are marked automatically.'
            : confirm === 'refunded'
              ? 'Refund the money in your payment provider’s dashboard; this records it here and tells the customer.'
              : 'Stock is put back and the customer is told.'
        }
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirm(null)}>
              Back
            </Button>
            <Button
              variant={confirm === 'paid' ? 'default' : 'destructive'}
              loading={busy}
              onClick={() => move(confirm, { note })}
            >
              {confirm ? ACTION_LABEL[confirm] : ''}
            </Button>
          </>
        }
      >
        <Field label="Note to the customer" optional>
          {(a) => (
            <Input
              {...a}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={confirm === 'cancelled' ? 'e.g. Sorry, we’re out of jollof today.' : ''}
            />
          )}
        </Field>
      </Dialog>
    </div>
  );
}

function Row({ label, value, bold }) {
  return (
    <div className={`flex justify-between ${bold ? 'pt-1 text-base font-semibold' : ''}`}>
      <span className={bold ? '' : 'text-muted-foreground'}>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}
