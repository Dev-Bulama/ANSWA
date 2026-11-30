import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CalendarDays, ChevronLeft, ChevronRight, ExternalLink, Plus } from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { EmptyState, ErrorState, PageHeader, Skeleton, Stat } from '@/components/ui/misc';
import { BookingStatus, BookingTabs, dayKey, fmt } from './common';
import NewBookingDialog from './NewBookingDialog';

function startOfWeek(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}

export default function Bookings() {
  const { workspace } = useWorkspace();
  const tz = workspace.timezone || 'UTC';
  const [week, setWeek] = useState(() => startOfWeek(new Date()));
  const [staffId, setStaffId] = useState('');
  const [creating, setCreating] = useState(false);
  const canBook = ['owner', 'admin', 'agent'].includes(workspace.role);
  const from = new Date(week.getTime() - 86400_000);
  const to = new Date(week.getTime() + 8 * 86400_000);
  const q = useQuery({
    queryKey: ['bookings', workspace.id, week.toISOString(), staffId],
    queryFn: () =>
      api.get(
        `/w/${workspace.id}/bookings?from=${from.toISOString()}&to=${to.toISOString()}${staffId ? `&staffId=${staffId}` : ''}`,
      ),
    placeholderData: (p) => p,
  });
  const staff = useQuery({
    queryKey: ['staff', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/staff`),
  });
  const services = useQuery({
    queryKey: ['services', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/services`),
  });
  const upcoming = useQuery({
    queryKey: ['bookings-upcoming', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/bookings?status=upcoming`),
  });
  const days = useMemo(
    () =>
      Array.from({ length: 7 }, (_, i) => new Date(week.getTime() + i * 86400_000 + 12 * 3600_000)),
    [week],
  );
  const byDay = useMemo(() => {
    const m = new Map();
    for (const b of q.data?.bookings ?? []) {
      const k = dayKey(b.startsAt, tz);
      m.set(k, [...(m.get(k) ?? []), b]);
    }
    for (const list of m.values()) list.sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt));
    return m;
  }, [q.data, tz]);
  const today = dayKey(new Date(), tz);
  const weekBookings = (q.data?.bookings ?? []).filter((b) =>
    days.some((d) => dayKey(d, tz) === dayKey(b.startsAt, tz)),
  );
  const noServices = services.data && !services.data.services.length;
  return (
    <div>
      <PageHeader
        title="Bookings"
        description={`Appointments from chat, WhatsApp, your booking page and your team. Times in ${tz}.`}
        actions={
          <>
            <a
              href={`/book/${workspace.slug}`}
              target="_blank"
              rel="noreferrer"
              className={buttonVariants({ variant: 'outline' })}
            >
              Booking page <ExternalLink className="size-4" />
            </a>
            {canBook && !noServices && (
              <Button onClick={() => setCreating(true)}>
                <Plus className="size-4" /> New booking
              </Button>
            )}
          </>
        }
      />
      <BookingTabs />
      {noServices ? (
        <EmptyState
          icon={CalendarDays}
          title="Add your first service"
          description="Tell us what customers can book (e.g. “Haircut, 45 min”), who does it and when you’re open. Then your assistant and booking page can take bookings."
          action={
            <Link to={wsPath(workspace, 'bookings/services')} className={buttonVariants()}>
              Add a service
            </Link>
          }
        />
      ) : (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat
              label="This week"
              value={weekBookings.filter((b) => b.status !== 'cancelled').length}
            />
            <Stat label="Upcoming" value={upcoming.data?.bookings.length ?? '—'} />
            <Stat
              label="Awaiting deposit"
              value={
                (upcoming.data?.bookings ?? []).filter((b) => b.status === 'pending_deposit').length
              }
            />
            <Stat
              label="No-shows this week"
              value={weekBookings.filter((b) => b.status === 'no_show').length}
            />
          </div>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="icon"
              aria-label="Previous week"
              onClick={() => setWeek(new Date(week.getTime() - 7 * 86400_000))}
            >
              <ChevronLeft />
            </Button>
            <Button
              variant="outline"
              size="icon"
              aria-label="Next week"
              onClick={() => setWeek(new Date(week.getTime() + 7 * 86400_000))}
            >
              <ChevronRight />
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setWeek(startOfWeek(new Date()))}>
              Today
            </Button>
            <span className="min-w-0 flex-1 truncate text-sm font-medium">
              {fmt(days[0], tz, { day: 'numeric', month: 'short' })} –{' '}
              {fmt(days[6], tz, { day: 'numeric', month: 'short', year: 'numeric' })}
            </span>
            {(staff.data?.staff ?? []).length > 1 && (
              <Select
                className="w-auto"
                aria-label="Team member"
                value={staffId}
                onChange={(e) => setStaffId(e.target.value)}
              >
                <option value="">Everyone</option>
                {staff.data.staff.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            )}
          </div>
          {q.error ? (
            <ErrorState error={q.error} onRetry={q.refetch} />
          ) : q.isLoading ? (
            <Skeleton className="h-96 rounded-xl" />
          ) : (
            <div className="grid gap-2 md:grid-cols-7" role="list" aria-label="Week">
              {days.map((d) => {
                const k = dayKey(d, tz);
                const list = byDay.get(k) ?? [];
                return (
                  <Card
                    key={k}
                    role="listitem"
                    className={cn('min-h-28 min-w-0 p-2', k === today && 'border-primary/50')}
                  >
                    <p
                      className={cn(
                        'mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground',
                        k === today && 'text-primary',
                      )}
                    >
                      {fmt(d, tz, { weekday: 'short', day: 'numeric' })}
                    </p>
                    <ul className="space-y-1.5">
                      {list.map((b) => (
                        <li key={b.id}>
                          <Link
                            to={wsPath(workspace, `bookings/${b.id}`)}
                            className={cn(
                              'block rounded-md border-l-4 bg-muted/60 px-2 py-1.5 text-xs hover:bg-muted',
                              b.status === 'cancelled' && 'opacity-50 line-through',
                            )}
                            style={{ borderLeftColor: b.staff?.color ?? 'var(--color-primary)' }}
                          >
                            <span className="font-semibold tabular-nums">
                              {fmt(b.startsAt, tz, { hour: '2-digit', minute: '2-digit' })}
                            </span>{' '}
                            {b.customer.name ?? 'Customer'}
                            <span className="block truncate text-muted-foreground">
                              {b.service?.name}
                              {b.staff ? ` · ${b.staff.name}` : ''}
                            </span>
                            {b.status !== 'confirmed' && b.status !== 'cancelled' && (
                              <span className="mt-1 block">
                                <BookingStatus status={b.status} />
                              </span>
                            )}
                          </Link>
                        </li>
                      ))}
                      {!list.length && <li className="text-xs text-muted-foreground">—</li>}
                    </ul>
                  </Card>
                );
              })}
            </div>
          )}
        </>
      )}
      {creating && <NewBookingDialog onClose={() => setCreating(false)} />}
    </div>
  );
}
