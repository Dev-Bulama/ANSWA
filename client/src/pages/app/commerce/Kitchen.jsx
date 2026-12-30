// D-221: the kitchen screen. Live open orders as tickets, oldest first, with a chime for new ones and
// one-tap status buttons (Start cooking → Ready / Out for delivery → Done). Uses the normal order APIs.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ChefHat, Maximize2, Printer, Volume2, VolumeX } from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { chime, setSoundMuted, soundMuted, unlockAudio } from '@/lib/alarm';
import { printTicket } from '@/lib/printTicket';
import { Switch } from '@/components/ui/form';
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
  // D-222: printers that fetch tickets themselves; otherwise print from this screen.
  const pq = useQuery({
    queryKey: ['printers', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/commerce/printers`),
  });
  const cloud = (pq.data?.printers ?? []).filter((p) => p.active);
  const AUTO = `kitchen.autoprint.${workspace.id}`;
  const [autoPrint, setAutoPrint] = useState(() => localStorage.getItem(AUTO) === '1');
  const toggleAuto = (v) => {
    localStorage.setItem(AUTO, v ? '1' : '0');
    setAutoPrint(v);
  };
  const printHere = (o) => printTicket(o, { business: workspace.name });

  useEffect(() => {
    if (!q.data) return;
    const ids = new Set(q.data.orders.map((o) => o.id));
    const fresh = seen.current ? q.data.orders.filter((o) => !seen.current.has(o.id)) : [];
    if (fresh.length) {
      chime();
      if (autoPrint) fresh.forEach(printHere);
    }
    seen.current = ids;
  }, [q.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const print = async (o) => {
    if (!cloud.length) return printHere(o);
    try {
      await api.post(`/w/${workspace.id}/orders/${o.id}/print`);
      toast.success(`Sent to ${cloud.map((p) => p.name).join(', ')}`);
    } catch (err) {
      toast.error(err.message);
    }
  };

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
      <label className="mb-3 flex w-fit items-center gap-2 text-sm">
        <Switch label="Print new orders here" checked={autoPrint} onChange={toggleAuto} />
        Print new orders here
        <span className="text-xs text-muted-foreground">
          {cloud.length
            ? `(also prints on ${cloud.map((p) => p.name).join(', ')} by itself)`
            : '(printer connected to this computer or tablet)'}
        </span>
      </label>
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
                      <div className="flex gap-2">
                        <Button
                          className="flex-1"
                          size="sm"
                          loading={busy === o.id}
                          onClick={() => move(o)}
                        >
                          {label}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label={`Print order ${o.number}`}
                          onClick={() => print(o)}
                        >
                          <Printer className="size-4" />
                        </Button>
                      </div>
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
