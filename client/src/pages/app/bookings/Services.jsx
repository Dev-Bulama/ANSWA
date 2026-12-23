import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Plus, Scissors, Sparkles } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { toMajorInput, toMinor } from '@/pages/app/commerce/common';
import { BookingTabs } from './common';
import SuggestServicesDialog from './SuggestServicesDialog';

export default function Services() {
  const { workspace } = useWorkspace();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const [editing, setEditing] = useState(null);
  const [suggesting, setSuggesting] = useState(false);
  const q = useQuery({
    queryKey: ['services', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/services`),
  });
  const staff = useQuery({
    queryKey: ['staff', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/staff`),
  });
  return (
    <div>
      <PageHeader
        title="Bookings"
        description="What customers can book, how long it takes, and what it costs."
        actions={
          canManage && (
            <>
              <Button variant="outline" onClick={() => setSuggesting(true)}>
                <Sparkles className="size-4" /> Fill in for me
              </Button>
              <Button onClick={() => setEditing({})}>
                <Plus className="size-4" /> Add service
              </Button>
            </>
          )
        }
      />
      <BookingTabs />
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : q.isLoading ? (
        <Skeleton className="h-48 rounded-xl" />
      ) : !q.data.services.length ? (
        <EmptyState
          icon={Scissors}
          title="No services yet"
          description="Let your assistant draft them from what it knows about your business (services, lengths, prices and opening hours), then adjust. Or add them one by one."
          action={
            canManage && (
              <div className="flex flex-wrap justify-center gap-2">
                <Button onClick={() => setSuggesting(true)}>
                  <Sparkles className="size-4" /> Fill in from my business info
                </Button>
                <Button variant="outline" onClick={() => setEditing({})}>
                  Add one myself
                </Button>
              </div>
            )
          }
        />
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {q.data.services.map((s) => (
            <Card key={s.id} className="flex min-w-0 items-start gap-3 p-4">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  {s.name} {s.status === 'hidden' && <Badge variant="secondary">Hidden</Badge>}
                </p>
                <p className="text-sm text-muted-foreground">
                  {s.durationMin} min{s.bufferMin ? ` + ${s.bufferMin} min buffer` : ''} ·{' '}
                  {s.priceLabel}
                  {s.depositLabel ? ` · ${s.depositLabel} deposit` : ''}
                </p>
                <p className="mt-1 truncate text-xs text-muted-foreground">
                  {s.staffIds.length
                    ? (staff.data?.staff ?? [])
                        .filter((m) => s.staffIds.includes(m.id))
                        .map((m) => m.name)
                        .join(', ')
                    : 'Anyone on the team'}
                </p>
              </div>
              {canManage && (
                <Button variant="outline" size="sm" onClick={() => setEditing(s)}>
                  Edit
                </Button>
              )}
            </Card>
          ))}
        </div>
      )}
      {suggesting && <SuggestServicesDialog onClose={() => setSuggesting(false)} />}
      {editing && (
        <ServiceDialog
          service={editing.id ? editing : null}
          staff={staff.data?.staff ?? []}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

function ServiceDialog({ service, staff, onClose }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [v, setV] = useState({
    name: service?.name ?? '',
    description: service?.description ?? '',
    durationMin: service?.durationMin ?? 30,
    bufferMin: service?.bufferMin ?? 0,
    price: toMajorInput(service?.price ?? 0),
    deposit: toMajorInput(service?.deposit ?? 0),
    location: service?.location ?? '',
    status: service?.status ?? 'active',
    staffIds: service?.staffIds ?? [],
  });
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setV((s) => ({ ...s, [k]: e.target.value }));
  const save = async (archive = false) => {
    setSaving(true);
    try {
      if (archive) await api.del(`/w/${workspace.id}/services/${service.id}`);
      else {
        const body = {
          ...v,
          durationMin: Number(v.durationMin),
          bufferMin: Number(v.bufferMin),
          price: toMinor(v.price),
          deposit: toMinor(v.deposit),
          description: v.description || null,
          location: v.location || null,
        };
        if (service) await api.put(`/w/${workspace.id}/services/${service.id}`, body);
        else await api.post(`/w/${workspace.id}/services`, body);
      }
      qc.invalidateQueries({ queryKey: ['services', workspace.id] });
      toast.success(archive ? 'Service removed' : 'Saved');
      onClose();
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={service ? `Edit ${service.name}` : 'Add a service'}
      footer={
        <>
          {service && (
            <Button
              variant="outline"
              className="mr-auto text-danger"
              onClick={() => save(true)}
              disabled={saving}
            >
              Remove
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save(false)} loading={saving} disabled={!v.name}>
            Save
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" error={errors.name} className="sm:col-span-2">
          {(a) => (
            <Input
              {...a}
              value={v.name}
              onChange={set('name')}
              placeholder="Haircut & style"
              autoFocus
            />
          )}
        </Field>
        <Field label="Duration (minutes)" error={errors.durationMin}>
          {(a) => (
            <Input
              {...a}
              type="number"
              min={5}
              step={5}
              value={v.durationMin}
              onChange={set('durationMin')}
            />
          )}
        </Field>
        <Field
          label="Buffer after (minutes)"
          hint="Clean-up or travel time"
          error={errors.bufferMin}
        >
          {(a) => (
            <Input
              {...a}
              type="number"
              min={0}
              step={5}
              value={v.bufferMin}
              onChange={set('bufferMin')}
            />
          )}
        </Field>
        <Field
          label={`Price (${workspace.currency ?? 'NGN'})`}
          hint="0 for free"
          error={errors.price}
        >
          {(a) => <Input {...a} inputMode="decimal" value={v.price} onChange={set('price')} />}
        </Field>
        <Field
          label="Deposit to confirm"
          hint="0 for none. Unpaid bookings are released automatically."
          error={errors.deposit}
        >
          {(a) => <Input {...a} inputMode="decimal" value={v.deposit} onChange={set('deposit')} />}
        </Field>
        <Field label="Location" optional className="sm:col-span-2">
          {(a) => (
            <Input
              {...a}
              value={v.location}
              onChange={set('location')}
              placeholder="12 Admiralty Way, Lekki · or “We come to you”"
            />
          )}
        </Field>
        <Field label="Description" optional className="sm:col-span-2">
          {(a) => <Textarea {...a} rows={2} value={v.description} onChange={set('description')} />}
        </Field>
        <fieldset className="min-w-0 sm:col-span-2">
          <legend className="mb-2 text-sm font-medium">Who does it</legend>
          {!staff.length && (
            <p className="text-sm text-muted-foreground">
              Add team members under “Team & hours”. Until then, bookings use your business hours.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {staff.map((m) => (
              <label
                key={m.id}
                className="flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-sm"
              >
                <input
                  type="checkbox"
                  checked={v.staffIds.includes(m.id)}
                  onChange={(e) =>
                    setV((s) => ({
                      ...s,
                      staffIds: e.target.checked
                        ? [...s.staffIds, m.id]
                        : s.staffIds.filter((x) => x !== m.id),
                    }))
                  }
                />
                {m.name}
              </label>
            ))}
          </div>
          {staff.length > 0 && (
            <p className="mt-1 text-xs text-muted-foreground">
              Leave all unticked to let anyone on the team take it.
            </p>
          )}
        </fieldset>
        <Field label="Visibility">
          {(a) => (
            <Select {...a} value={v.status} onChange={set('status')}>
              <option value="active">Bookable by customers</option>
              <option value="hidden">Hidden (team can still book it)</option>
            </Select>
          )}
        </Field>
      </div>
    </Dialog>
  );
}
