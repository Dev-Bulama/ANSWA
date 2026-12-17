import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Plus, ShoppingBag } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate, timeAgo } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/form';
import { EmptyState, ErrorState, PageHeader, Stat } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { Pagination, Table, TableSkeleton, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { CommerceTabs, OrderStatus, PAYMENT } from './common';
import NewOrderDialog from './NewOrderDialog';

export default function Orders() {
  const { workspace } = useWorkspace();
  const [status, setStatus] = useState('open');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const canSell = ['owner', 'admin', 'agent'].includes(workspace.role);
  const summary = useQuery({
    queryKey: ['commerce-summary', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/commerce/summary`),
  });
  const list = useQuery({
    queryKey: ['orders', workspace.id, status, q, page],
    queryFn: () =>
      api.get(
        `/w/${workspace.id}/orders?page=${page}${status ? `&status=${status}` : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`,
      ),
    placeholderData: (p) => p,
  });
  const counts = summary.data?.statusCounts ?? {};
  const open = ['pending_payment', 'paid', 'processing', 'ready', 'out_for_delivery'].reduce(
    (a, k) => a + (counts[k] ?? 0),
    0,
  );
  return (
    <div>
      <PageHeader
        title="Orders & Products"
        description="Everything customers buy in chat, on WhatsApp and in your online shop."
        actions={
          <>
            <a
              href={`/s/${workspace.slug}`}
              target="_blank"
              rel="noreferrer"
              className={buttonVariants({ variant: 'outline' })}
            >
              Your shop <ExternalLink className="size-4" />
            </a>
            {canSell && (
              <Button onClick={() => setCreating(true)}>
                <Plus className="size-4" /> New order
              </Button>
            )}
          </>
        }
      />
      <CommerceTabs />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Revenue (30 days)" value={summary.data?.revenueLabel ?? '—'} />
        <Stat label="Paid orders (30 days)" value={summary.data?.paidOrders30d ?? '—'} />
        <Stat label="Average order" value={summary.data?.averageOrderLabel ?? '—'} />
        <Stat
          label="Open orders"
          value={summary.data ? open : '—'}
          hint={
            summary.data?.outOfStock
              ? `${summary.data.outOfStock} product(s) out of stock`
              : undefined
          }
        />
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Tabs
          className="min-w-0 flex-1 border-b-0"
          value={status}
          onChange={(v) => {
            setStatus(v);
            setPage(1);
          }}
          tabs={[
            { value: 'open', label: 'Open', count: open || undefined },
            {
              value: 'pending_payment',
              label: 'Unpaid',
              count: counts.pending_payment || undefined,
            },
            { value: 'completed', label: 'Completed' },
            { value: 'cancelled', label: 'Cancelled' },
            { value: '', label: 'All' },
          ]}
        />
        <Input
          className="w-full sm:w-64"
          placeholder="Search name, phone, #number"
          aria-label="Search orders"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
      </div>
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.refetch} />
      ) : (
        <Card className="overflow-hidden">
          {list.isLoading ? (
            <TableSkeleton />
          ) : !list.data.orders.length ? (
            <EmptyState
              icon={ShoppingBag}
              title={q || status !== 'open' ? 'No orders here' : 'No open orders'}
              description="Orders from chat, WhatsApp and your shop appear here as soon as customers check out."
              className="border-0"
            />
          ) : (
            <>
              <Table>
                <THead>
                  <TR>
                    <TH>Order</TH>
                    <TH>Customer</TH>
                    <TH>Status</TH>
                    <TH className="hidden md:table-cell">Payment</TH>
                    <TH className="hidden lg:table-cell">Channel</TH>
                    <TH className="text-right">Total</TH>
                  </TR>
                </THead>
                <TBody>
                  {list.data.orders.map((o) => (
                    <TR key={o.id}>
                      <TD>
                        <Link
                          to={wsPath(workspace, `orders/${o.id}`)}
                          className="font-medium hover:underline"
                        >
                          #{o.number}
                        </Link>
                        {o.externalRef && (
                          <span className="ml-1 text-xs text-muted-foreground">
                            (WooCommerce #{o.externalRef})
                          </span>
                        )}
                        <div
                          className="text-xs text-muted-foreground"
                          title={formatDate(o.createdAt, { time: true })}
                        >
                          {timeAgo(o.createdAt)} · {o.itemCount} item{o.itemCount === 1 ? '' : 's'}
                        </div>
                      </TD>
                      <TD className="max-w-48">
                        <div className="truncate">{o.customer.name ?? '—'}</div>
                        <div className="truncate text-xs text-muted-foreground">
                          {o.customer.phone}
                        </div>
                      </TD>
                      <TD>
                        <OrderStatus status={o.status} />
                      </TD>
                      <TD className="hidden md:table-cell">{PAYMENT[o.paymentStatus]}</TD>
                      <TD className="hidden capitalize lg:table-cell">
                        {o.channel === 'woocommerce' ? 'WooCommerce' : o.channel}
                      </TD>
                      <TD className="text-right font-medium tabular-nums">{o.totalLabel}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
              <Pagination
                page={page}
                per={list.data.per}
                total={list.data.total}
                onPage={setPage}
              />
            </>
          )}
        </Card>
      )}
      {creating && <NewOrderDialog onClose={() => setCreating(false)} />}
    </div>
  );
}
