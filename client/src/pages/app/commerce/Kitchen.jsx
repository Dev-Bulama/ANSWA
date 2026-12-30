// D-221: the kitchen screen. Live open orders as tickets, oldest first, with a chime for new ones and
// one-tap status buttons (Start cooking → Ready / Out for delivery → Done). Uses the normal order APIs.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ChefHat, Maximize2, Volume2, VolumeX } from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { chime, setSoundMuted, soundMuted, unlockAudio } from '@/lib/alarm';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { CommerceTabs } from './common';

const WHERE = {
  table: (o) => `Table ${o.table}`,
  delivery: () => 'Delivery',
  pickup: () => 'Pickup',
};

function nextStep(o) {
  if (['pending_payment', 'paid'].includes(o.status)) return ['processing', 'Start cooking'];
  if (o.status === 'processing')
    return o.fulfilment === 'delivery'
      ? ['out_for_delivery', 'Out for delivery']
      : ['ready', o.fulfilment === 'table' ? 'Served' : 'Ready'];
  return ['completed', 'Done'];
}

const COLUMNS = [
  ['New', (o) => ['pending_payment', 'paid'].includes(o.status)],
  ['Cooking', (o) => o.status === 'processing'],
  ['Ready / on the way', (o) => ['ready', 'out_for_delivery'].includes(o.status)],
];

export default function Kitchen() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [muted, setMuted] = useState(soundMuted());
  const [busy, setBusy] = useState(null);
  const seen = useRef(null);
  const q = useQuery({
    queryKey: ['kitchen-orders', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/commerce/kitchen/orders`),
    refetchInterval: 10_000,
  });
  const orders = q.data?.orders ?? [];

  useEffect(() => {
    if (!q.data) return;
    const ids = new Set(q.data.orders.map((o) => o.id));
    if (seen.current && [...ids].some((id) => !seen.current.has(id))) chime();
    seen.current = ids;
  }, [q.data]);

  const move = async (o) => {
    const [status] = nextStep(o);
    setBusy(o.id);
    try {
      await api.post(`/w/${workspace.id}/orders/${o.id}/status`, { status });
      await qc.invalidateQueries({ queryKey: ['kitchen-orders', workspace.id] });
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(null);
    }
  };
  const toggleSound = () => {
    unlockAudio();
    setSoundMuted(!muted);
    setMuted(!muted);
  };
  const st = q.data?.status;

  return (
    <div>
      <PageHeader
        title="Kitchen"
        description="Orders to cook and hand over, oldest first. New orders ring."
        actions={
          <>
            <Button variant="outline" onClick={toggleSound}>
              {muted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
              {muted ? 'Sound off' : 'Sound on'}
            </Button>
            <Button
              variant="outline"
              onClick={() => document.documentElement.requestFullscreen?.().catch(() => {})}
            >
              <Maximize2 className="size-4" /> Full screen
            </Button>
          </>
        }
      />
      <CommerceTabs />
      {st && !st.always && (
        <p className="mb-3 text-sm text-muted-foreground">
          {st.open
            ? `Kitchen open${st.until ? ` until ${st.until}` : ''}.`
            : `Kitchen closed: customers can’t order${st.opens ? ` until ${st.opens}` : ''}.`}
        </p>
      )}
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !q.data ? (
        <Skeleton className="h-80 rounded-xl" />
      ) : !orders.length ? (
        <EmptyState
          icon={ChefHat}
          title="No orders waiting"
          description="Paid orders and pay-on-delivery orders appear here the moment they come in."
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-3">
          {COLUMNS.map(([title, test]) => {
            const list = orders.filter(test);
            return (
              <section key={title} aria-label={title} className="min-w-0 space-y-3">
                <h2 className="text-sm font-semibold text-muted-foreground">
                  {title} ({list.length})
                </h2>
                {list.map((o) => {
                  const [, label] = nextStep(o);
                  return (
                    <Card key={o.id} className="space-y-2 p-4">
                      <div className="flex items-start justify-between gap-2">
                        <Link
                          to={wsPath(workspace, `orders/${o.id}`)}
                          className="min-w-0 font-semibold hover:underline"
                        >
                          #{o.number} · {(WHERE[o.fulfilment] ?? (() => ''))(o)}
                        </Link>
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {timeAgo(o.createdAt)}
                        </span>
                      </div>
                      <ul className="space-y-0.5 text-sm">
                        {o.items.map((i, n) => (
                          <li key={n}>
                            <b>{i.qty}×</b> {i.name}
                          </li>
                        ))}
                      </ul>
                      {o.note && (
                        <p className="rounded-md bg-muted px-2 py-1 text-sm">Note: {o.note}</p>
                      )}
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <span className="min-w-0 truncate">{o.customer ?? 'Customer'}</span>
                        {o.paid ? (
                          <Badge variant="success">Paid</Badge>
                        ) : o.payOnDelivery ? (
                          <Badge variant="warning">Collect {o.total}</Badge>
                        ) : null}
                      </div>
                      <Button
                        className="w-full"
                        size="sm"
                        loading={busy === o.id}
                        onClick={() => move(o)}
                      >
                        {label}
                      </Button>
                    </Card>
                  );
                })}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
