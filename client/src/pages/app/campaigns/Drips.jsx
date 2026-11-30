import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Clock, Pencil, Plus, Repeat, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Alert, Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { CampaignTabs, CHANNEL_LABEL } from './common';

export const TRIGGERS = {
  contact_created: 'A new contact is added',
  lead_received: 'A lead comes in (forms, ads)',
  tag_added: 'A tag is added to a contact',
  order_paid: 'An order is paid',
  booking_completed: 'An appointment is completed',
};
const UNITS = [
  ['minutes', 1],
  ['hours', 60],
  ['days', 1440],
];
const splitDelay = (m) => {
  const [u, f] = [...UNITS].reverse().find(([, f]) => m % f === 0 && m >= f) ?? UNITS[0];
  return { n: m / f, unit: u, f };
};
export const delayLabel = (m) => {
  if (!m) return 'Straight away';
  const { n, unit } = splitDelay(m);
  return `After ${n} ${n === 1 ? unit.slice(0, -1) : unit}`;
};

const blank = {
  name: '',
  trigger: 'contact_created',
  triggerValue: null,
  channelType: 'sms',
  channelId: null,
  stopOnReply: true,
  active: false,
  steps: [
    {
      delayMinutes: 0,
      body: 'Hi {{first_name|there}}, welcome to {{business}}! ',
      subject: '',
      templateId: null,
      templateVars: [],
    },
  ],
};

function DripEditor({ drip, onClose, workspace }) {
  const qc = useQueryClient();
  const [d, setD] = useState(drip ?? blank);
  const [errors, setErrors] = useState({});
  const meta = useQuery({
    queryKey: ['campaigns-meta', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/campaigns/meta`),
  });
  const tags = useQuery({
    queryKey: ['tags', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/tags`),
    enabled: d.trigger === 'tag_added',
  });
  const save = useMutation({
    mutationFn: () => {
      const channels = meta.data?.channels.filter((c) => c.type === d.channelType) ?? [];
      const body = {
        ...d,
        channelId: d.channelType === 'email' ? null : d.channelId || channels[0]?.id || null,
        triggerValue: d.trigger === 'tag_added' ? d.triggerValue : null,
        steps: d.steps.map((s) => ({
          ...s,
          subject: s.subject || null,
          body: s.body || null,
          templateId: s.templateId || null,
        })),
      };
      return drip
        ? api.put(`/w/${workspace.id}/drips/${drip.id}`, body)
        : api.post(`/w/${workspace.id}/drips`, body);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['drips', workspace.id] });
      toast.success('Sequence saved');
      onClose();
    },
    onError: (err) => {
      setErrors(err.fields ?? {});
      toast.error(Object.values(err.fields ?? {})[0] ?? err.message);
    },
  });
  const set = (p) => setD({ ...d, ...p });
  const setStep = (i, p) => set({ steps: d.steps.map((s, j) => (j === i ? { ...s, ...p } : s)) });
  const channels = meta.data?.channels.filter((c) => c.type === d.channelType) ?? [];
  const chId = d.channelId || channels[0]?.id;
  const templates = meta.data?.templates.filter((t) => t.channelId === chId) ?? [];
  return (
    <Dialog
      open
      size="xl"
      onClose={onClose}
      title={drip ? 'Edit sequence' : 'New drip sequence'}
      description="A series of messages sent automatically when something happens. Consent and quiet hours are checked before every message."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} loading={save.isPending}>
            Save sequence
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" error={errors.name}>
            {(p) => (
              <Input
                {...p}
                value={d.name}
                onChange={(e) => set({ name: e.target.value })}
                placeholder="Welcome series"
              />
            )}
          </Field>
          <Field label="Start when">
            {(p) => (
              <Select {...p} value={d.trigger} onChange={(e) => set({ trigger: e.target.value })}>
                {Object.entries(TRIGGERS).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {d.trigger === 'tag_added' && (
            <Field label="Tag" error={errors.triggerValue}>
              {(p) => (
                <Select
                  {...p}
                  value={d.triggerValue ?? ''}
                  onChange={(e) => set({ triggerValue: e.target.value || null })}
                >
                  <option value="">Choose a tag…</option>
                  {tags.data?.tags.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <Field label="Channel">
            {(p) => (
              <Select
                {...p}
                value={d.channelType}
                onChange={(e) => set({ channelType: e.target.value, channelId: null })}
              >
                {Object.entries(CHANNEL_LABEL).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {d.channelType !== 'email' && channels.length > 1 && (
            <Field label="Send from">
              {(p) => (
                <Select {...p} value={chId} onChange={(e) => set({ channelId: e.target.value })}>
                  {channels.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
        </div>
        {d.channelType !== 'email' && meta.data && !channels.length && (
          <Alert variant="warning" title={`No ${CHANNEL_LABEL[d.channelType]} channel connected`}>
            Connect one in Channels before turning this on.
          </Alert>
        )}
        {errors.steps && <Alert variant="danger" title={errors.steps} />}
        <ol className="space-y-3">
          {d.steps.map((s, i) => {
            const { n, unit, f } = splitDelay(s.delayMinutes);
            return (
              <li key={i} className="rounded-xl border border-border p-3">
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <Badge variant="secondary">Step {i + 1}</Badge>
                  <Clock className="size-4 text-muted-foreground" />
                  <Input
                    aria-label={`Step ${i + 1} delay`}
                    type="number"
                    min={0}
                    className="w-20"
                    value={n}
                    onChange={(e) =>
                      setStep(i, { delayMinutes: Math.max(0, Number(e.target.value) || 0) * f })
                    }
                  />
                  <Select
                    aria-label={`Step ${i + 1} delay unit`}
                    className="w-28"
                    value={unit}
                    onChange={(e) =>
                      setStep(i, { delayMinutes: n * UNITS.find(([u]) => u === e.target.value)[1] })
                    }
                  >
                    {UNITS.map(([u]) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </Select>
                  <span className="text-xs text-muted-foreground">
                    {i === 0 ? 'after the trigger' : 'after the previous step'}
                  </span>
                  {d.steps.length > 1 && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="ml-auto"
                      aria-label={`Remove step ${i + 1}`}
                      onClick={() => set({ steps: d.steps.filter((_, j) => j !== i) })}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  )}
                </div>
                {d.channelType === 'email' && (
                  <Input
                    aria-label={`Step ${i + 1} subject`}
                    className="mb-2"
                    placeholder="Subject"
                    value={s.subject ?? ''}
                    onChange={(e) => setStep(i, { subject: e.target.value })}
                  />
                )}
                {d.channelType === 'whatsapp' ? (
                  <Select
                    aria-label={`Step ${i + 1} template`}
                    value={s.templateId ?? ''}
                    onChange={(e) => setStep(i, { templateId: e.target.value || null })}
                  >
                    <option value="">Choose an approved template…</option>
                    {templates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} ({t.language})
                      </option>
                    ))}
                  </Select>
                ) : (
                  <Textarea
                    aria-label={`Step ${i + 1} message`}
                    rows={3}
                    value={s.body ?? ''}
                    onChange={(e) => setStep(i, { body: e.target.value })}
                  />
                )}
              </li>
            );
          })}
        </ol>
        {d.steps.length < 10 && (
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              set({
                steps: [
                  ...d.steps,
                  { delayMinutes: 1440, body: '', subject: '', templateId: null, templateVars: [] },
                ],
              })
            }
          >
            <Plus className="size-4" /> Add step
          </Button>
        )}
        <div className="flex flex-wrap gap-6 border-t border-border pt-4">
          <label className="flex items-center gap-2 text-sm">
            <Switch
              label="Stop when they reply"
              checked={d.stopOnReply}
              onChange={(v) => set({ stopOnReply: v })}
            />{' '}
            Stop when they reply
          </label>
          <label className="flex items-center gap-2 text-sm">
            <Switch label="Active" checked={d.active} onChange={(v) => set({ active: v })} /> Active
          </label>
        </div>
      </div>
    </Dialog>
  );
}

export default function Drips() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const q = useQuery({
    queryKey: ['drips', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/drips`),
  });
  const toggle = useMutation({
    mutationFn: (d) => api.put(`/w/${workspace.id}/drips/${d.id}`, { ...d, active: !d.active }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['drips', workspace.id] }),
    onError: (err) => toast.error(Object.values(err.fields ?? {})[0] ?? err.message),
  });
  const del = useMutation({
    mutationFn: (d) => api.del(`/w/${workspace.id}/drips/${d.id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['drips', workspace.id] });
      setDeleting(null);
    },
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  return (
    <div>
      <PageHeader
        title="Campaigns"
        description="Automatic message sequences that run on their own."
        actions={
          <Button onClick={() => setEditing('new')}>
            <Plus className="size-4" /> New sequence
          </Button>
        }
      />
      <CampaignTabs />
      {!q.data ? (
        <Skeleton className="h-48 rounded-xl" />
      ) : !q.data.drips.length ? (
        <EmptyState
          icon={Repeat}
          title="No sequences yet"
          description="Welcome new contacts, follow up after a purchase or check in after an appointment, automatically."
          action={<Button onClick={() => setEditing('new')}>Create a sequence</Button>}
        />
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {q.data.drips.map((d) => {
            const e = d.enrollments;
            return (
              <Card key={d.id} className="min-w-0">
                <CardContent className="pt-5">
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold">{d.name}</p>
                      <p className="text-sm text-muted-foreground">
                        {TRIGGERS[d.trigger]} · {CHANNEL_LABEL[d.channelType]} · {d.steps.length}{' '}
                        step{d.steps.length === 1 ? '' : 's'}
                      </p>
                    </div>
                    <Switch
                      label={`${d.active ? 'Pause' : 'Activate'} ${d.name}`}
                      checked={d.active}
                      onChange={() => toggle.mutate(d)}
                    />
                  </div>
                  <ol className="mt-3 space-y-1 text-sm">
                    {d.steps.slice(0, 3).map((s, i) => (
                      <li key={i} className="flex min-w-0 gap-2">
                        <span className="shrink-0 text-muted-foreground">
                          {delayLabel(s.delayMinutes)}:
                        </span>
                        <span className="min-w-0 truncate">
                          {s.body || s.subject || 'WhatsApp template'}
                        </span>
                      </li>
                    ))}
                  </ol>
                  <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3 text-xs text-muted-foreground">
                    <span>{e.active ?? 0} in progress</span>·
                    <span>{e.completed ?? 0} finished</span>·<span>{e.stopped ?? 0} stopped</span>
                    <span className="ml-auto flex gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Edit ${d.name}`}
                        onClick={() => setEditing(d)}
                      >
                        <Pencil className="size-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Delete ${d.name}`}
                        onClick={() => setDeleting(d)}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </span>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
      {editing && (
        <DripEditor
          drip={editing === 'new' ? null : editing}
          workspace={workspace}
          onClose={() => setEditing(null)}
        />
      )}
      <ConfirmDialog
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        onConfirm={() => del.mutate(deleting)}
        loading={del.isPending}
        destructive
        title="Delete this sequence?"
        description="People in progress stop receiving its messages."
        confirmLabel="Delete"
      />
    </div>
  );
}
