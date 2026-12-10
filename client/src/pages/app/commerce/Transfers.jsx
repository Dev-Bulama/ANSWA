import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Landmark } from 'lucide-react';
import { api } from '@/lib/api';
import { getSocket } from '@/lib/socket';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent } from '@/components/ui/card';
import { buttonVariants } from '@/components/ui/button';
import { Alert, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { TransferReview } from '@/components/TransferReview';
import { CommerceTabs } from './common';

/** Bank transfers customers say they've made: check the receipt and confirm (D-114). */
export default function Transfers() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [status, setStatus] = useState('open');
  const canAct = ['owner', 'admin', 'agent'].includes(workspace.role);
  const key = ['transfers', workspace.id, status];
  const list = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/transfers?status=${status}`),
  });
  const settings = useQuery({
    queryKey: ['transfer-settings', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/payments/transfer`),
  });
  // A customer says they've paid: refresh the queue straight away.
  useEffect(() => {
    const s = getSocket();
    const on = () => qc.invalidateQueries({ queryKey: ['transfers', workspace.id] });
    s.on('transfer.claimed', on);
    return () => {
      s.off('transfer.claimed', on);
    };
  }, [qc, workspace.id]);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['transfers', workspace.id] });
    qc.invalidateQueries({ queryKey: ['orders', workspace.id] });
    qc.invalidateQueries({ queryKey: ['commerce-summary', workspace.id] });
  };
  const counts = list.data?.counts ?? {};
  return (
    <div>
      <PageHeader
        title="Orders & Products"
        description="Everything customers buy in chat, on WhatsApp and in your online shop."
      />
      <CommerceTabs />
      {settings.data && !settings.data.available && (
        <Alert
          variant="info"
          title="Bank transfer is off"
          className="mb-4"
          action={
            <Link
              to={wsPath(workspace, 'settings/payments')}
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
            >
              Set it up
            </Link>
          }
        >
          Add your bank account in Settings → Payments so customers can pay by transfer.
        </Alert>
      )}
      <Tabs
        className="mb-4"
        value={status}
        onChange={setStatus}
        tabs={[
          { value: 'open', label: 'To confirm', count: counts.claimed || undefined },
          { value: 'awaiting', label: 'Waiting for payment', count: counts.awaiting || undefined },
          { value: 'confirmed', label: 'Confirmed' },
          { value: 'rejected', label: 'Not received' },
          { value: 'all', label: 'All' },
        ]}
      />
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.refetch} />
      ) : list.isLoading ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : !list.data.transfers.length ? (
        <EmptyState
          icon={Landmark}
          title={status === 'open' ? 'Nothing to confirm' : 'No transfers here'}
          description="When a customer pays by bank transfer and tells us, it appears here with their receipt so you can check your bank and confirm."
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {list.data.transfers.map((t) => (
            <Card key={t.id} className="min-w-0">
              <CardContent className="space-y-2 pt-5">
                <TransferReview
                  transfer={t}
                  compact
                  canAct={canAct}
                  onConfirm={async () => {
                    await api.post(`/w/${workspace.id}/transfers/${t.id}/confirm`);
                    toast.success(`${t.amountLabel} confirmed. The customer has been told.`);
                    refresh();
                  }}
                  onReject={async (reason) => {
                    await api.post(`/w/${workspace.id}/transfers/${t.id}/reject`, { reason });
                    toast.success('Marked as not received. The customer has been told.');
                    refresh();
                  }}
                />
                {t.for?.orderId && (
                  <Link
                    to={wsPath(workspace, `orders/${t.for.orderId}`)}
                    className="inline-block text-sm text-primary hover:underline"
                  >
                    Open {t.for.label}
                  </Link>
                )}
                {t.for?.bookingId && (
                  <Link
                    to={wsPath(workspace, `bookings/${t.for.bookingId}`)}
                    className="inline-block text-sm text-primary hover:underline"
                  >
                    Open booking
                  </Link>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
