import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowLeft,
  Download,
  MoreHorizontal,
  Trash2,
  Merge,
  Plus,
  ShieldCheck,
  ShieldOff,
  MessageSquareText,
  StickyNote,
  Sparkles,
  Handshake,
  CheckSquare,
  UserPlus,
  Star,
  Ban,
} from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate, formatMoney, timeAgo } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Avatar, Badge, ErrorState, Skeleton } from '@/components/ui/misc';
import { Menu, MenuItem, MenuSeparator } from '@/components/ui/menu';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { ChannelIcon, CHANNELS, TagPill } from '../inbox/common';
import { ScoreBadge } from '../inbox/ContactPanel';
import { DealDialog } from './DealDialog';

const TIMELINE_ICONS = {
  note: StickyNote,
  consent: ShieldCheck,
  deal_created: Handshake,
  deal_stage: Handshake,
  task_created: CheckSquare,
  task_done: CheckSquare,
  contact_created: UserPlus,
  lead_captured: Star,
  dnc: Ban,
  merged: Merge,
};

function DetailsCard({ d, canWrite, save, members, fields }) {
  const c = d.contact;
  const [v, setV] = useState({
    name: c.name ?? '',
    email: c.email ?? '',
    phone: c.phone ?? '',
    company: c.company ?? '',
    city: c.city ?? '',
    ownerId: c.owner?.id ?? '',
    customFields: c.customFields,
  });
  const [errors, setErrors] = useState({});
  const dirty =
    JSON.stringify(v) !==
    JSON.stringify({
      name: c.name ?? '',
      email: c.email ?? '',
      phone: c.phone ?? '',
      company: c.company ?? '',
      city: c.city ?? '',
      ownerId: c.owner?.id ?? '',
      customFields: c.customFields,
    });
  const submit = async (e) => {
    e.preventDefault();
    const errs = await save({ ...v, ownerId: v.ownerId || null });
    setErrors(errs ?? {});
  };
  const cf = (k) => v.customFields?.[k] ?? '';
  return (
    <Card>
      <CardHeader>
        <CardTitle>Details</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-3" noValidate>
          <fieldset disabled={!canWrite} className="space-y-3">
            <Field label="Name" error={errors.name}>
              {(a) => (
                <Input
                  {...a}
                  value={v.name}
                  onChange={(e) => setV({ ...v, name: e.target.value })}
                />
              )}
            </Field>
            <Field label="Email" error={errors.email}>
              {(a) => (
                <Input
                  {...a}
                  type="email"
                  value={v.email}
                  onChange={(e) => setV({ ...v, email: e.target.value })}
                />
              )}
            </Field>
            <Field label="Phone" error={errors.phone}>
              {(a) => (
                <Input
                  {...a}
                  type="tel"
                  value={v.phone}
                  onChange={(e) => setV({ ...v, phone: e.target.value })}
                />
              )}
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Company" error={errors.company}>
                {(a) => (
                  <Input
                    {...a}
                    value={v.company}
                    onChange={(e) => setV({ ...v, company: e.target.value })}
                  />
                )}
              </Field>
              <Field label="City" error={errors.city}>
                {(a) => (
                  <Input
                    {...a}
                    value={v.city}
                    onChange={(e) => setV({ ...v, city: e.target.value })}
                  />
                )}
              </Field>
            </div>
            <Field label="Owner" error={errors.ownerId}>
              {(a) => (
                <Select
                  {...a}
                  value={v.ownerId}
                  onChange={(e) => setV({ ...v, ownerId: e.target.value })}
                >
                  <option value="">No owner</option>
                  {members
                    .filter((m) => m.role !== 'viewer')
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                </Select>
              )}
            </Field>
            {fields.map((f) => (
              <Field key={f.key} label={f.label} error={errors[`customFields.${f.key}`]}>
                {(a) =>
                  f.type === 'select' ? (
                    <Select
                      {...a}
                      value={cf(f.key)}
                      onChange={(e) =>
                        setV({
                          ...v,
                          customFields: { ...v.customFields, [f.key]: e.target.value || null },
                        })
                      }
                    >
                      <option value="">—</option>
                      {f.options.map((o) => (
                        <option key={o} value={o}>
                          {o}
                        </option>
                      ))}
                    </Select>
                  ) : f.type === 'boolean' ? (
                    <Switch
                      label={f.label}
                      checked={Boolean(cf(f.key))}
                      onChange={(x) =>
                        setV({ ...v, customFields: { ...v.customFields, [f.key]: x } })
                      }
                    />
                  ) : (
                    <Input
                      {...a}
                      type={
                        f.type === 'number'
                          ? 'number'
                          : f.type === 'date'
                            ? 'date'
                            : f.type === 'url'
                              ? 'url'
                              : 'text'
                      }
                      value={cf(f.key)}
                      onChange={(e) =>
                        setV({ ...v, customFields: { ...v.customFields, [f.key]: e.target.value } })
                      }
                    />
                  )
                }
              </Field>
            ))}
          </fieldset>
          {canWrite && dirty && <Button type="submit">Save changes</Button>}
        </form>
      </CardContent>
    </Card>
  );
}

function ConsentDialog({ open, onClose, onSave }) {
  const [v, setV] = useState({
    channel: 'whatsapp',
    purpose: 'marketing',
    status: 'granted',
    source: 'dashboard',
    wording: '',
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Record consent"
      description="Keep proof of what the customer agreed to, when and how. Marketing messages are only sent with consent."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => onSave({ ...v, wording: v.wording || undefined })}>Save</Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Channel">
          {(a) => (
            <Select
              {...a}
              value={v.channel}
              onChange={(e) => setV({ ...v, channel: e.target.value })}
            >
              {['whatsapp', 'sms', 'email', 'voice', 'all'].map((c) => (
                <option key={c} value={c}>
                  {c === 'all' ? 'All channels' : CHANNELS[c]?.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Purpose">
          {(a) => (
            <Select
              {...a}
              value={v.purpose}
              onChange={(e) => setV({ ...v, purpose: e.target.value })}
            >
              <option value="marketing">Marketing</option>
              <option value="transactional">Service messages</option>
            </Select>
          )}
        </Field>
        <Field label="Status">
          {(a) => (
            <Select
              {...a}
              value={v.status}
              onChange={(e) => setV({ ...v, status: e.target.value })}
            >
              <option value="granted">Agreed</option>
              <option value="revoked">Opted out</option>
            </Select>
          )}
        </Field>
        <Field label="How was it collected?">
          {(a) => (
            <Input
              {...a}
              value={v.source}
              onChange={(e) => setV({ ...v, source: e.target.value })}
              placeholder="In-store sign-up form"
            />
          )}
        </Field>
      </div>
      <Field label="Exact wording shown" optional className="mt-4">
        {(a) => (
          <Textarea
            {...a}
            rows={2}
            value={v.wording}
            onChange={(e) => setV({ ...v, wording: e.target.value })}
            placeholder="Yes, send me offers on WhatsApp. Reply STOP to opt out."
          />
        )}
      </Field>
    </Dialog>
  );
}

function MergeDialog({ open, onClose, contact, onMerged }) {
  const { workspace } = useWorkspace();
  const [q, setQ] = useState('');
  const results = useQuery({
    queryKey: ['contacts', workspace.id, 'merge', q],
    queryFn: () => api.get(`/w/${workspace.id}/contacts?q=${encodeURIComponent(q)}&per=8`),
    enabled: q.trim().length >= 2,
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Merge into ${contact.name || 'this contact'}`}
      description="The other contact’s conversations, deals, tasks, tags and notes move here, and its missing details fill in blanks. This can’t be undone."
    >
      <Input
        autoFocus
        aria-label="Find contact"
        placeholder="Search by name, phone or email"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <ul className="mt-3 divide-y divide-border">
        {(results.data?.contacts ?? [])
          .filter((c) => c.id !== contact.id)
          .map((c) => (
            <li key={c.id} className="flex items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{c.name || 'Website visitor'}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {[c.email, c.phone].filter(Boolean).join(' · ')}
                </p>
              </div>
              <Button size="sm" variant="outline" onClick={() => onMerged(c.id)}>
                Merge
              </Button>
            </li>
          ))}
      </ul>
    </Dialog>
  );
}

export default function ContactDetail() {
  const { workspace } = useWorkspace();
  const { contactId } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const canWrite = ['owner', 'admin', 'agent'].includes(workspace.role);
  const canAdmin = ['owner', 'admin'].includes(workspace.role);
  const key = ['contact', workspace.id, contactId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/contacts/${contactId}`),
  });
  const members = useQuery({
    queryKey: ['members', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/members`),
    staleTime: 60_000,
  });
  const fields = useQuery({
    queryKey: ['contact-fields', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/contact-fields`),
  });
  const tags = useQuery({
    queryKey: ['tags', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/tags`),
  });
  const [note, setNote] = useState('');
  const [dialog, setDialog] = useState(null);
  const [task, setTask] = useState({ title: '', dueAt: '' });

  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />;
  const d = q.data;
  const c = d.contact;
  const base = `/w/${workspace.id}/contacts/${contactId}`;
  const apply = (r) => {
    qc.setQueryData(key, r);
    qc.invalidateQueries({ queryKey: ['contacts', workspace.id] });
  };
  const call = async (fn, msg) => {
    try {
      const r = await fn();
      if (r?.contact) apply(r);
      else qc.invalidateQueries({ queryKey: key });
      if (msg) toast.success(msg);
      return null;
    } catch (err) {
      if (!Object.keys(err.fields ?? {}).length) toast.error(err.message);
      return err.fields ?? {};
    }
  };
  const tagIds = c.tags.map((t) => t.id);

  return (
    <div>
      <Link
        to={wsPath(workspace, 'contacts')}
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Contacts
      </Link>
      <div className="mb-6 flex flex-wrap items-start gap-4">
        <Avatar name={c.name || c.email || '?'} className="size-14 text-base" />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-2xl font-semibold tracking-tight">
            {c.name || c.email || c.phone || 'Website visitor'}
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <ScoreBadge score={c.leadScore} reasons={c.scoreReasons} />
            {canWrite ? (
              <Select
                aria-label="Stage"
                value={c.lifecycle}
                onChange={(e) =>
                  call(() => api.patch(base, { lifecycle: e.target.value }), 'Stage updated')
                }
                className="h-7 w-auto py-0 text-xs"
              >
                <option value="visitor">Visitor</option>
                <option value="lead">Lead</option>
                <option value="customer">Customer</option>
              </Select>
            ) : (
              <span className="capitalize">{c.lifecycle}</span>
            )}
            {c.channels.map((ch) => (
              <span key={ch.type} className="inline-flex items-center gap-1">
                <ChannelIcon channel={ch.type} /> {CHANNELS[ch.type]?.label}
              </span>
            ))}
            <span>· Since {formatDate(c.createdAt)}</span>
            {c.doNotContact && <Badge variant="danger">Do not contact</Badge>}
          </div>
        </div>
        {canWrite && (
          <Menu
            label="Contact actions"
            trigger={({ toggle, ...aria }) => (
              <Button
                variant="outline"
                size="icon"
                onClick={toggle}
                {...aria}
                aria-label="Contact actions"
              >
                <MoreHorizontal />
              </Button>
            )}
          >
            <MenuItem onClick={() => setDialog('merge')}>
              <Merge /> Merge a duplicate into this
            </MenuItem>
            <MenuItem
              onClick={() =>
                call(
                  () => api.patch(base, { doNotContact: !c.doNotContact }),
                  c.doNotContact ? 'Removed from do-not-contact' : 'Added to do-not-contact',
                )
              }
            >
              {c.doNotContact ? <ShieldCheck /> : <ShieldOff />}{' '}
              {c.doNotContact ? 'Allow contact again' : 'Do not contact'}
            </MenuItem>
            <MenuItem onClick={() => call(() => api.post(`${base}/score`, {}), 'Score updated')}>
              <Sparkles /> Recalculate lead score
            </MenuItem>
            {canAdmin && (
              <>
                <MenuSeparator />
                <MenuItem as="a" href={`/api${base}/export`}>
                  <Download /> Export their data (NDPR/GDPR)
                </MenuItem>
                <MenuItem onClick={() => setDialog('delete')} className="text-danger">
                  <Trash2 /> Erase contact
                </MenuItem>
              </>
            )}
          </Menu>
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-6">
          <DetailsCard
            key={c.id + c.createdAt + JSON.stringify(c.customFields) + c.name + c.email + c.phone}
            d={d}
            canWrite={canWrite}
            members={members.data?.members ?? []}
            fields={fields.data?.fields ?? []}
            save={(body) => call(() => api.patch(base, body), 'Saved')}
          />
          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle>Tags</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex flex-wrap gap-1.5">
                {c.tags.map((t) => (
                  <TagPill
                    key={t.id}
                    tag={t}
                    onRemove={
                      canWrite
                        ? () =>
                            call(() =>
                              api.put(`${base}/tags`, { tagIds: tagIds.filter((x) => x !== t.id) }),
                            )
                        : undefined
                    }
                  />
                ))}
                {canWrite && (
                  <Menu
                    label="Add tag"
                    trigger={({ toggle, ...aria }) => (
                      <button
                        type="button"
                        onClick={toggle}
                        {...aria}
                        className="rounded-full border border-dashed border-border px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground"
                      >
                        <Plus className="inline size-3" /> Tag
                      </button>
                    )}
                  >
                    {(tags.data?.tags ?? [])
                      .filter((t) => !tagIds.includes(t.id))
                      .map((t) => (
                        <MenuItem
                          key={t.id}
                          onClick={() =>
                            call(() => api.put(`${base}/tags`, { tagIds: [...tagIds, t.id] }))
                          }
                        >
                          <TagPill tag={t} />
                        </MenuItem>
                      ))}
                    <MenuSeparator />
                    <MenuItem as={Link} to={wsPath(workspace, 'settings/crm')}>
                      Manage tags
                    </MenuItem>
                  </Menu>
                )}
                {!c.tags.length && !canWrite && (
                  <p className="text-sm text-muted-foreground">No tags.</p>
                )}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle>Consent</CardTitle>
              {canWrite && (
                <Button variant="ghost" size="sm" onClick={() => setDialog('consent')}>
                  <Plus className="size-3.5" /> Record
                </Button>
              )}
            </CardHeader>
            <CardContent>
              {d.consents.length ? (
                <ul className="space-y-2 text-sm">
                  {d.consents.map((x) => (
                    <li key={`${x.channel}${x.purpose}`} className="flex items-start gap-2">
                      {x.status === 'granted' ? (
                        <ShieldCheck className="mt-0.5 size-4 text-success" />
                      ) : (
                        <ShieldOff className="mt-0.5 size-4 text-danger" />
                      )}
                      <div className="min-w-0">
                        <p>
                          {x.status === 'granted' ? 'Agreed to' : 'Opted out of'}{' '}
                          {x.purpose === 'marketing' ? 'marketing' : 'service messages'} on{' '}
                          {x.channel === 'all' ? 'all channels' : CHANNELS[x.channel]?.label}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {x.source} · {formatDate(x.at)}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">
                  No consent recorded. Marketing messages need it.
                </p>
              )}
            </CardContent>
          </Card>
          {c.scoreReasons.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Why this score</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="space-y-1 text-sm">
                  {c.scoreReasons.map((r) => (
                    <li key={r.label} className="flex justify-between gap-2">
                      <span className="min-w-0">{r.label}</span>
                      <span className="font-medium text-success">+{r.points}</span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
        </div>

        <div className="min-w-0 space-y-6">
          <div className="grid gap-6 xl:grid-cols-2">
            <Card>
              <CardHeader className="flex-row items-center justify-between">
                <CardTitle>Deals</CardTitle>
                {canWrite && (
                  <Button variant="ghost" size="sm" onClick={() => setDialog('deal')}>
                    <Plus className="size-3.5" /> Deal
                  </Button>
                )}
              </CardHeader>
              <CardContent>
                {d.deals.length ? (
                  <ul className="space-y-2 text-sm">
                    {d.deals.map((x) => (
                      <li key={x.id} className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate">{x.title}</span>
                        <Badge
                          variant={
                            x.stage.kind === 'won'
                              ? 'success'
                              : x.stage.kind === 'lost'
                                ? 'secondary'
                                : 'default'
                          }
                        >
                          {x.stage.name}
                        </Badge>
                        <span className="text-muted-foreground">
                          {formatMoney(x.value, x.currency, { compact: true })}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted-foreground">No deals yet.</p>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Tasks</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="space-y-1.5 text-sm">
                  {d.tasks.map((t) => (
                    <li key={t.id} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        className="size-4 accent-[var(--color-primary)]"
                        checked={Boolean(t.completedAt)}
                        disabled={!canWrite}
                        aria-label={`Complete ${t.title}`}
                        onChange={(e) =>
                          call(() =>
                            api.patch(`/w/${workspace.id}/tasks/${t.id}`, {
                              completed: e.target.checked,
                            }),
                          )
                        }
                      />
                      <span
                        className={`min-w-0 flex-1 truncate ${t.completedAt ? 'text-muted-foreground line-through' : ''}`}
                      >
                        {t.title}
                      </span>
                      {t.dueAt && !t.completedAt && (
                        <span
                          className={`text-xs ${new Date(t.dueAt) < new Date() ? 'text-danger' : 'text-muted-foreground'}`}
                        >
                          {formatDate(t.dueAt)}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
                {canWrite && (
                  <form
                    className="mt-3 flex flex-wrap gap-2"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (!task.title.trim()) return;
                      const errs = await call(
                        () =>
                          api.post(`/w/${workspace.id}/tasks`, {
                            title: task.title.trim(),
                            contactId,
                            ...(task.dueAt
                              ? {
                                  dueAt: new Date(task.dueAt).toISOString(),
                                  remindAt: new Date(task.dueAt).toISOString(),
                                }
                              : {}),
                          }),
                        'Task added',
                      );
                      if (!errs) setTask({ title: '', dueAt: '' });
                    }}
                  >
                    <Input
                      aria-label="New task"
                      placeholder="Send price list…"
                      value={task.title}
                      onChange={(e) => setTask({ ...task, title: e.target.value })}
                      className="h-9 w-full"
                    />
                    <Input
                      aria-label="Due"
                      type="datetime-local"
                      value={task.dueAt}
                      onChange={(e) => setTask({ ...task, dueAt: e.target.value })}
                      className="h-9 min-w-0 flex-1"
                    />
                    <Button type="submit" size="sm" variant="outline" className="h-9">
                      Add
                    </Button>
                  </form>
                )}
              </CardContent>
            </Card>
          </div>
          <Card>
            <CardHeader>
              <CardTitle>Conversations</CardTitle>
            </CardHeader>
            <CardContent>
              {d.conversations.length ? (
                <ul className="divide-y divide-border">
                  {d.conversations.map((x) => (
                    <li key={x.id}>
                      <Link
                        to={wsPath(workspace, `inbox/${x.id}`)}
                        className="flex items-center gap-2 py-2 text-sm hover:text-primary"
                      >
                        <ChannelIcon channel={x.channel} className="text-muted-foreground" />
                        <span>{CHANNELS[x.channel]?.label}</span>
                        <Badge
                          variant={x.status === 'closed' ? 'secondary' : 'default'}
                          className="capitalize"
                        >
                          {x.status}
                        </Badge>
                        {x.rating && (
                          <span className="text-xs text-amber-600">{'★'.repeat(x.rating)}</span>
                        )}
                        <span className="ml-auto text-xs text-muted-foreground">
                          {timeAgo(x.lastMessageAt)}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">No conversations yet.</p>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Timeline</CardTitle>
            </CardHeader>
            <CardContent>
              {canWrite && (
                <form
                  className="mb-4"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (
                      note.trim() &&
                      !(await call(
                        () => api.post(`${base}/notes`, { body: note.trim() }),
                        'Note added',
                      ))
                    )
                      setNote('');
                  }}
                >
                  <Textarea
                    aria-label="Add a note"
                    rows={2}
                    placeholder="Add a note for your team…"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    className="min-h-16"
                  />
                  <Button type="submit" size="sm" className="mt-2" disabled={!note.trim()}>
                    Add note
                  </Button>
                </form>
              )}
              <ol className="relative space-y-4 border-l border-border pl-5">
                {d.timeline.map((t) => {
                  const Icon = TIMELINE_ICONS[t.type] ?? MessageSquareText;
                  return (
                    <li key={t.id} className="relative">
                      <span className="absolute -left-[1.85rem] grid size-6 place-items-center rounded-full border border-border bg-card">
                        <Icon className="size-3 text-muted-foreground" />
                      </span>
                      <p
                        className={`text-sm ${t.type === 'note' ? 'whitespace-pre-wrap rounded-lg bg-amber-50 p-2 dark:bg-amber-500/10' : ''}`}
                      >
                        {t.type === 'note' ? (t.data?.body ?? t.summary) : t.summary}
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {t.user?.name ? `${t.user.name} · ` : ''}
                        {timeAgo(t.at)}
                      </p>
                    </li>
                  );
                })}
                {!d.timeline.length && (
                  <li className="text-sm text-muted-foreground">Nothing yet.</li>
                )}
              </ol>
            </CardContent>
          </Card>
        </div>
      </div>

      {dialog === 'consent' && (
        <ConsentDialog
          open
          onClose={() => setDialog(null)}
          onSave={async (body) => {
            if (!(await call(() => api.post(`${base}/consents`, body), 'Consent recorded')))
              setDialog(null);
          }}
        />
      )}
      {dialog === 'merge' && (
        <MergeDialog
          open
          onClose={() => setDialog(null)}
          contact={c}
          onMerged={async (otherId) => {
            if (!(await call(() => api.post(`${base}/merge`, { otherId }), 'Contacts merged')))
              setDialog(null);
          }}
        />
      )}
      {dialog === 'deal' && (
        <DealDialog
          open
          onClose={() => setDialog(null)}
          initial={{ title: `${c.name || 'New'} deal`, contactId }}
          onSaved={() => qc.invalidateQueries({ queryKey: key })}
        />
      )}
      <ConfirmDialog
        open={dialog === 'delete'}
        onClose={() => setDialog(null)}
        title="Erase this contact?"
        description="This permanently deletes the contact, their conversations, messages, notes and consent records (NDPR/GDPR erasure). It can’t be undone."
        confirmLabel="Erase permanently"
        destructive
        onConfirm={async () => {
          if (!(await call(() => api.del(base), 'Contact erased')))
            navigate(wsPath(workspace, 'contacts'));
        }}
      />
    </div>
  );
}
