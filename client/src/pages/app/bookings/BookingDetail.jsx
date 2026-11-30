import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, ExternalLink, MessageSquare } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Switch } from '@/components/ui/form';
import { Badge, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { BookingStatus } from './common';
import NewBookingDialog from './NewBookingDialog';

export default function BookingDetail() {
  const { bookingId } = useParams();
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const key = ['booking', workspace.id, bookingId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/bookings/${bookingId}`),
  });
  const [moving, setMoving] = useState(false);
  const [cancel, setCancel] = useState(false);
  const [reason, setReason] = useState('');
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const canAct = ['owner', 'admin', 'agent'].includes(workspace.role);
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (q.isLoading) return <Skeleton className="h-96 rounded-xl" />;
  const b = q.data.booking;
  const act = async (body, msg) => {
    setBusy(true);
    try {
      const r = await api.post(`/w/${workspace.id}/bookings/${b.id}/action`, body);
      qc.setQueryData(key, r);
      qc.invalidateQueries({ queryKey: ['bookings', workspace.id] });
      qc.invalidateQueries({ queryKey: ['bookings-upcoming', workspace.id] });
      toast.success(msg);
      setCancel(false);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  const upcoming = ['confirmed', 'pending_deposit'].includes(b.status);
  const past = new Date(b.startsAt) < new Date();
  return (
    <div>
      <Link
        to={wsPath(workspace, 'bookings')}
        className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Bookings
      </Link>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            {b.service?.name ?? 'Booking'} <BookingStatus status={b.status} />
          </span>
        }
        description={`${b.when} · ${b.service?.durationMin} min${b.staff ? ` · ${b.staff.name}` : ''}`}
        actions={
          <a
            className={buttonVariants({ variant: 'outline' })}
            href={b.manageUrl}
            target="_blank"
            rel="noreferrer"
          >
            Customer view <ExternalLink className="size-4" />
          </a>
        }
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div className="min-w-0 space-y-4">
          {canAct && upcoming && (
            <Card>
              <CardHeader>
                <CardTitle>Actions</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2">
                {past && b.status === 'confirmed' && (
                  <>
                    <Button
                      onClick={() => act({ action: 'complete' }, 'Marked completed')}
                      loading={busy}
                    >
                      Completed
                    </Button>
                    <Button
                      variant="outline"
                      className="text-danger"
                      onClick={() => act({ action: 'no_show' }, 'Marked as no-show')}
                      disabled={busy}
                    >
                      No-show
                    </Button>
                  </>
                )}
                {!past && (
                  <Button variant="outline" onClick={() => setMoving(true)}>
                    Move
                  </Button>
                )}
                <Button variant="outline" className="text-danger" onClick={() => setCancel(true)}>
                  Cancel booking
                </Button>
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle>Details</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <Row label="When" value={b.when} />
              <Row label="Service" value={b.service?.name} />
              {b.staff && <Row label="With" value={b.staff.name} />}
              {b.service?.location && <Row label="Where" value={b.service.location} />}
              <Row label="Booked via" value={<span className="capitalize">{b.channel}</span>} />
              <Row label="Booked" value={formatDate(b.createdAt, { time: true })} />
              {b.reschedules > 0 && (
                <Row
                  label="Moved"
                  value={`${b.reschedules} time${b.reschedules === 1 ? '' : 's'}`}
                />
              )}
              {b.notes && <p className="rounded-md bg-muted p-2">“{b.notes}”</p>}
              {b.cancelReason && <p className="text-muted-foreground">{b.cancelReason}</p>}
            </CardContent>
          </Card>
        </div>
        <div className="min-w-0 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Customer</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-sm">
              <p className="font-medium">{b.customer.name ?? '—'}</p>
              {b.customer.phone && <p>{b.customer.phone}</p>}
              {b.customer.email && <p className="break-all">{b.customer.email}</p>}
              <div className="flex flex-wrap gap-2 pt-2">
                {b.customer.contactId && (
                  <Link
                    className={buttonVariants({ variant: 'outline', size: 'sm' })}
                    to={wsPath(workspace, `contacts/${b.customer.contactId}`)}
                  >
                    Contact
                  </Link>
                )}
                {b.conversationId && (
                  <Link
                    className={buttonVariants({ variant: 'outline', size: 'sm' })}
                    to={wsPath(workspace, `inbox/${b.conversationId}`)}
                  >
                    <MessageSquare className="size-4" /> Conversation
                  </Link>
                )}
              </div>
            </CardContent>
          </Card>
          {b.deposit > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Deposit</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <p>
                  {b.depositLabel} ·{' '}
                  <Badge variant={b.depositStatus === 'paid' ? 'success' : 'warning'}>
                    {b.depositStatus}
                  </Badge>
                </p>
                {b.status === 'pending_deposit' && b.holdExpiresAt && (
                  <p className="text-muted-foreground">
                    Held until {formatDate(b.holdExpiresAt, { time: true })}; released automatically
                    if unpaid.
                  </p>
                )}
                {b.payments.map((p) => (
                  <p key={p.id} className="text-xs text-muted-foreground">
                    {p.provider} · {p.amountLabel} · {p.status}
                  </p>
                ))}
              </CardContent>
            </Card>
          )}
        </div>
      </div>
      {moving && <NewBookingDialog booking={b} onClose={() => setMoving(false)} />}
      <Dialog
        open={cancel}
        onClose={() => setCancel(false)}
        size="sm"
        title="Cancel this booking?"
        description={
          b.depositStatus === 'paid'
            ? 'The deposit was paid: refund it in your payment provider’s dashboard if appropriate.'
            : 'The slot opens up again and anyone on the waitlist for that day is told.'
        }
        footer={
          <>
            <Button variant="outline" onClick={() => setCancel(false)}>
              Keep it
            </Button>
            <Button
              variant="destructive"
              loading={busy}
              onClick={() =>
                act({ action: 'cancel', reason: reason || null, notify }, 'Booking cancelled')
              }
            >
              Cancel booking
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Reason for the customer" optional>
            {(a) => (
              <Input
                {...a}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. The stylist is unwell, sorry!"
              />
            )}
          </Field>
          <div className="flex items-center justify-between">
            <span className="text-sm">Tell the customer</span>
            <Switch label="Tell the customer" checked={notify} onChange={setNotify} />
          </div>
        </div>
      </Dialog>
    </div>
  );
}

function Row({ label, value }) {
  return (
    <div className="flex gap-3">
      <span className="w-24 shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0">{value}</span>
    </div>
  );
}
