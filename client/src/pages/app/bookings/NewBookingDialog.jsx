import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Skeleton } from '@/components/ui/misc';

/** Book on behalf of a customer (phone, walk-in or from a chat). Also used to reschedule. */
export default function NewBookingDialog({ onClose, booking = null }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const services = useQuery({
    queryKey: ['services', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/services`),
  });
  const staff = useQuery({
    queryKey: ['staff', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/staff`),
  });
  const [serviceId, setServiceId] = useState(booking?.service?.id ?? '');
  const [staffId, setStaffId] = useState(booking?.staff?.id ?? '');
  const [day, setDay] = useState(null);
  const [start, setStart] = useState(null);
  const [c, setC] = useState({ name: '', phone: '', email: '' });
  const [notes, setNotes] = useState('');
  const [deposit, setDeposit] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState({});
  useEffect(() => {
    if (!serviceId && services.data?.services.length) setServiceId(services.data.services[0].id);
  }, [services.data, serviceId]);
  const slots = useQuery({
    queryKey: ['availability', workspace.id, serviceId, staffId],
    queryFn: () =>
      api.get(
        `/w/${workspace.id}/services/${serviceId}/availability?days=14${staffId ? `&staffId=${staffId}` : ''}`,
      ),
    enabled: Boolean(serviceId),
  });
  useEffect(() => {
    setStart(null);
    setDay(slots.data?.days.find((d) => d.slots.length)?.date ?? null);
  }, [slots.data]);
  const service = services.data?.services.find((s) => s.id === serviceId);
  const theDay = slots.data?.days.find((d) => d.date === day);
  const save = async () => {
    setSaving(true);
    setErrors({});
    try {
      let r;
      if (booking)
        r = await api.post(`/w/${workspace.id}/bookings/${booking.id}/action`, {
          action: 'reschedule',
          start,
          staffId: staffId || null,
        });
      else
        r = await api.post(`/w/${workspace.id}/bookings`, {
          serviceId,
          staffId: staffId || null,
          start,
          customer: { name: c.name, phone: c.phone || null, email: c.email || null },
          notes: notes || null,
          requireDeposit: deposit,
        });
      qc.invalidateQueries({ queryKey: ['bookings', workspace.id] });
      qc.invalidateQueries({ queryKey: ['bookings-upcoming', workspace.id] });
      qc.invalidateQueries({ queryKey: ['booking', workspace.id, r.booking.id] });
      toast.success(booking ? 'Booking moved; the customer was told' : 'Booked; confirmation sent');
      onClose();
      if (!booking) navigate(wsPath(workspace, `bookings/${r.booking.id}`));
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) toast.error(err.message);
      if (err.code === 'SLOT_TAKEN') slots.refetch();
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={booking ? 'Move booking' : 'New booking'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} loading={saving} disabled={!start || (!booking && !c.name.trim())}>
            {booking ? 'Move booking' : 'Book'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Service">
            {(a) => (
              <Select
                {...a}
                value={serviceId}
                disabled={Boolean(booking)}
                onChange={(e) => setServiceId(e.target.value)}
              >
                {(services.data?.services ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} · {s.durationMin} min
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="With">
            {(a) => (
              <Select {...a} value={staffId} onChange={(e) => setStaffId(e.target.value)}>
                <option value="">Anyone available</option>
                {(staff.data?.staff ?? [])
                  .filter(
                    (m) =>
                      m.active && (!service?.staffIds.length || service.staffIds.includes(m.id)),
                  )
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
        </div>
        <div>
          <p className="mb-2 text-sm font-medium">
            Time{' '}
            {slots.data && (
              <span className="font-normal text-muted-foreground">({slots.data.timezone})</span>
            )}
          </p>
          {slots.isLoading ? (
            <Skeleton className="h-24" />
          ) : (
            <>
              <div
                className="mb-2 flex gap-1.5 overflow-x-auto pb-1"
                role="toolbar"
                aria-label="Days"
              >
                {(slots.data?.days ?? []).map((d) => (
                  <button
                    key={d.date}
                    type="button"
                    disabled={!d.slots.length}
                    aria-pressed={d.date === day}
                    onClick={() => setDay(d.date)}
                    className={cn(
                      'shrink-0 rounded-lg border px-2.5 py-1.5 text-xs disabled:opacity-40',
                      d.date === day
                        ? 'border-primary bg-primary/10 font-semibold'
                        : 'border-border',
                    )}
                  >
                    {new Date(`${d.date}T12:00:00Z`).toLocaleDateString('en-GB', {
                      weekday: 'short',
                      day: 'numeric',
                      timeZone: 'UTC',
                    })}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-6">
                {(theDay?.slots ?? []).map((s) => (
                  <button
                    key={s.start}
                    type="button"
                    aria-pressed={s.start === start}
                    onClick={() => setStart(s.start)}
                    className={cn(
                      'rounded-md border px-1 py-1.5 text-sm tabular-nums',
                      s.start === start
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border hover:bg-muted',
                    )}
                  >
                    {s.label}
                  </button>
                ))}
                {theDay && !theDay.slots.length && (
                  <p className="col-span-full text-sm text-muted-foreground">Fully booked.</p>
                )}
              </div>
            </>
          )}
        </div>
        {!booking && (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Customer name" error={errors['customer.name']}>
                {(a) => (
                  <Input
                    {...a}
                    value={c.name}
                    onChange={(e) => setC({ ...c, name: e.target.value })}
                  />
                )}
              </Field>
              <Field label="Phone" optional>
                {(a) => (
                  <Input
                    {...a}
                    type="tel"
                    value={c.phone}
                    onChange={(e) => setC({ ...c, phone: e.target.value })}
                  />
                )}
              </Field>
              <Field label="Email" optional error={errors['customer.email']}>
                {(a) => (
                  <Input
                    {...a}
                    type="email"
                    value={c.email}
                    onChange={(e) => setC({ ...c, email: e.target.value })}
                  />
                )}
              </Field>
            </div>
            <Field label="Notes" optional>
              {(a) => (
                <Textarea
                  {...a}
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              )}
            </Field>
            {service?.deposit > 0 && (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={deposit}
                  onChange={(e) => setDeposit(e.target.checked)}
                />{' '}
                Ask for the {service.depositLabel} deposit (sends a payment link)
              </label>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
