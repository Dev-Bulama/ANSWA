import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CalendarCheck, Plus, Sparkles, Trash2, Users } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate, timeAgo } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import {
  Alert,
  Avatar,
  Badge,
  EmptyState,
  ErrorState,
  PageHeader,
  Skeleton,
} from '@/components/ui/misc';
import { BookingTabs, HoursEditor } from './common';
import SuggestTeamDialog from './SuggestTeamDialog';

const COLORS = [
  '#4f46e5',
  '#0ea5e9',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#a855f7',
  '#ec4899',
  '#14b8a6',
];

export default function Team() {
  const { workspace } = useWorkspace();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const qc = useQueryClient();
  const [editing, setEditing] = useState(null);
  const [suggesting, setSuggesting] = useState(false);
  const q = useQuery({
    queryKey: ['staff', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/staff`),
  });
  const calendarMsg = new URLSearchParams(location.search).get('calendar');
  useEffect(() => {
    if (calendarMsg === 'connected') toast.success('Google Calendar connected');
    else if (calendarMsg?.startsWith('error'))
      toast.error(`Google Calendar: ${calendarMsg.slice(6)}`);
  }, [calendarMsg]);
  const connect = async (m, provider) => {
    try {
      const r = await api.post(`/w/${workspace.id}/staff/${m.id}/calendar`, { provider });
      if (r.url) location.href = r.url;
      else {
        toast.success('Demo calendar connected');
        qc.invalidateQueries({ queryKey: ['staff', workspace.id] });
      }
    } catch (err) {
      toast.error(err.message);
    }
  };
  const disconnect = async (m) => {
    await api.del(`/w/${workspace.id}/staff/${m.id}/calendar`);
    qc.invalidateQueries({ queryKey: ['staff', workspace.id] });
  };
  return (
    <div>
      <PageHeader
        title="Bookings"
        description="Who takes appointments, their working hours, calendars and days off."
        actions={
          canManage && (
            <>
              <Button variant="outline" onClick={() => setSuggesting(true)}>
                <Sparkles className="size-4" /> Fill in for me
              </Button>
              <Button onClick={() => setEditing({})}>
                <Plus className="size-4" /> Add team member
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
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
          <div className="min-w-0 space-y-3">
            {!q.data.staff.length ? (
              <EmptyState
                icon={Users}
                title="Just you for now?"
                description="Add the people (or rooms, chairs, vehicles) that take bookings. Without anyone, bookings use your business hours."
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
              q.data.staff.map((m) => (
                <Card key={m.id} className="min-w-0 p-4">
                  <div className="flex flex-wrap items-start gap-3">
                    <Avatar name={m.name} className="size-10" />
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-2 font-medium">
                        <span
                          className="inline-block size-2.5 rounded-full"
                          style={{ background: m.color ?? '#94a3b8' }}
                          aria-hidden
                        />
                        {m.name} {!m.active && <Badge variant="secondary">Inactive</Badge>}
                      </p>
                      <p className="text-sm text-muted-foreground">
                        {m.hours ? 'Own working hours' : 'Business hours'}
                        {m.email ? ` · ${m.email}` : ''}
                      </p>
                      {m.calendar ? (
                        <p className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                          <CalendarCheck className="size-3.5 text-success" aria-hidden />
                          {m.calendar.provider === 'demo'
                            ? 'Demo calendar'
                            : 'Google Calendar'} · {m.calendar.email}
                          {m.calendar.lastSyncedAt && (
                            <span className="text-muted-foreground">
                              · synced {timeAgo(m.calendar.lastSyncedAt)}
                            </span>
                          )}
                          {m.calendar.lastError && (
                            <span className="text-danger">· {m.calendar.lastError}</span>
                          )}
                        </p>
                      ) : (
                        <p className="mt-1 text-xs text-muted-foreground">No calendar connected</p>
                      )}
                    </div>
                    {canManage && (
                      <div className="flex flex-wrap gap-2">
                        {m.calendar ? (
                          <Button variant="outline" size="sm" onClick={() => disconnect(m)}>
                            Disconnect calendar
                          </Button>
                        ) : q.data.googleConfigured ? (
                          <Button variant="outline" size="sm" onClick={() => connect(m, 'google')}>
                            Connect Google Calendar
                          </Button>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => connect(m, 'demo')}
                            title="Google Calendar isn’t set up on this platform yet"
                          >
                            Connect demo calendar
                          </Button>
                        )}
                        <Button variant="outline" size="sm" onClick={() => setEditing(m)}>
                          Edit
                        </Button>
                      </div>
                    )}
                  </div>
                </Card>
              ))
            )}
            {!q.data.googleConfigured && q.data.staff.length > 0 && (
              <Alert variant="info" title="Two-way Google Calendar sync">
                Busy times in a team member’s calendar block bookings, and bookings appear in their
                calendar. The platform admin needs to add Google OAuth credentials first.
              </Alert>
            )}
          </div>
          <TimeOff staff={q.data.staff} canManage={canManage} />
        </div>
      )}
      {suggesting && <SuggestTeamDialog onClose={() => setSuggesting(false)} />}
      {editing && (
        <StaffDialog member={editing.id ? editing : null} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}

function StaffDialog({ member, onClose }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const settings = useQuery({
    queryKey: ['bookings-settings', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/bookings-settings`),
  });
  const [v, setV] = useState({
    name: member?.name ?? '',
    email: member?.email ?? '',
    color: member?.color ?? COLORS[Math.floor(Math.random() * COLORS.length)],
    ownHours: Boolean(member?.hours),
    hours: member?.hours ?? null,
    active: member?.active ?? true,
  });
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState({});
  const save = async () => {
    setSaving(true);
    try {
      const body = {
        name: v.name,
        email: v.email || null,
        color: v.color,
        hours: v.ownHours ? (v.hours ?? settings.data?.settings.hours) : null,
        active: v.active,
      };
      if (member) await api.put(`/w/${workspace.id}/staff/${member.id}`, body);
      else await api.post(`/w/${workspace.id}/staff`, body);
      qc.invalidateQueries({ queryKey: ['staff', workspace.id] });
      toast.success('Saved');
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
      size="xl"
      title={member ? `Edit ${member.name}` : 'Add team member'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} loading={saving} disabled={!v.name}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
          <Field label="Name" error={errors.name}>
            {(a) => (
              <Input
                {...a}
                value={v.name}
                onChange={(e) => setV({ ...v, name: e.target.value })}
                autoFocus
              />
            )}
          </Field>
          <Field label="Email" optional error={errors.email}>
            {(a) => (
              <Input
                {...a}
                type="email"
                value={v.email}
                onChange={(e) => setV({ ...v, email: e.target.value })}
              />
            )}
          </Field>
          <Field label="Colour">
            {(a) => (
              <div className="flex gap-1.5 pt-1" {...a}>
                {COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`Colour ${c}`}
                    aria-pressed={v.color === c}
                    onClick={() => setV({ ...v, color: c })}
                    className="size-7 rounded-full ring-offset-2 aria-pressed:ring-2 aria-pressed:ring-foreground"
                    style={{ background: c }}
                  />
                ))}
              </div>
            )}
          </Field>
        </div>
        <Field label="Working hours">
          {(a) => (
            <Select
              {...a}
              value={v.ownHours ? 'own' : 'business'}
              onChange={(e) =>
                setV({
                  ...v,
                  ownHours: e.target.value === 'own',
                  hours: v.hours ?? settings.data?.settings.hours,
                })
              }
            >
              <option value="business">Same as business hours</option>
              <option value="own">Their own hours</option>
            </Select>
          )}
        </Field>
        {v.ownHours && (
          <HoursEditor
            value={v.hours ?? settings.data?.settings.hours}
            onChange={(h) => setV({ ...v, hours: h })}
          />
        )}
        {member && (
          <Field label="Status">
            {(a) => (
              <Select
                {...a}
                value={v.active ? 'yes' : 'no'}
                onChange={(e) => setV({ ...v, active: e.target.value === 'yes' })}
              >
                <option value="yes">Takes bookings</option>
                <option value="no">Inactive</option>
              </Select>
            )}
          </Field>
        )}
      </div>
    </Dialog>
  );
}

function TimeOff({ staff, canManage }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['time-off', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/time-off`),
  });
  const [d, setD] = useState({ staffId: '', from: '', to: '', reason: '' });
  const add = async () => {
    try {
      await api.post(`/w/${workspace.id}/time-off`, {
        staffId: d.staffId || null,
        startsAt: new Date(`${d.from}T00:00`).toISOString(),
        endsAt: new Date(`${d.to || d.from}T23:59`).toISOString(),
        reason: d.reason || null,
      });
      setD({ staffId: '', from: '', to: '', reason: '' });
      qc.invalidateQueries({ queryKey: ['time-off', workspace.id] });
      toast.success('Added');
    } catch (err) {
      toast.error(err.fields?.endsAt ?? err.message);
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Days off & holidays</CardTitle>
        <CardDescription>No bookings are offered during these times.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <ul className="divide-y divide-border text-sm">
          {(q.data?.timeOff ?? []).map((t) => (
            <li key={t.id} className="flex items-center gap-2 py-2">
              <span className="min-w-0 flex-1">
                <span className="font-medium">
                  {t.staffId ? staff.find((s) => s.id === t.staffId)?.name : 'Whole business'}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {formatDate(t.startsAt)}
                  {formatDate(t.endsAt) !== formatDate(t.startsAt)
                    ? ` – ${formatDate(t.endsAt)}`
                    : ''}
                  {t.reason ? ` · ${t.reason}` : ''}
                </span>
              </span>
              {canManage && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Remove"
                  onClick={async () => {
                    await api.del(`/w/${workspace.id}/time-off/${t.id}`);
                    qc.invalidateQueries({ queryKey: ['time-off', workspace.id] });
                  }}
                >
                  <Trash2 className="size-4" />
                </Button>
              )}
            </li>
          ))}
          {q.data && !q.data.timeOff.length && (
            <li className="py-2 text-muted-foreground">Nothing planned.</li>
          )}
        </ul>
        {canManage && (
          <div className="space-y-2 border-t border-border pt-3">
            <Select
              aria-label="Who"
              value={d.staffId}
              onChange={(e) => setD({ ...d, staffId: e.target.value })}
            >
              <option value="">Whole business (holiday)</option>
              {staff.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
            <div className="grid grid-cols-2 gap-2">
              <Input
                type="date"
                aria-label="From"
                value={d.from}
                onChange={(e) => setD({ ...d, from: e.target.value })}
              />
              <Input
                type="date"
                aria-label="To"
                value={d.to}
                onChange={(e) => setD({ ...d, to: e.target.value })}
              />
            </div>
            <Input
              aria-label="Reason"
              placeholder="Reason (optional)"
              value={d.reason}
              onChange={(e) => setD({ ...d, reason: e.target.value })}
            />
            <Button variant="outline" size="sm" onClick={add} disabled={!d.from}>
              <Plus className="size-4" /> Add
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
