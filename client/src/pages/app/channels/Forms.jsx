import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowDown,
  ArrowUp,
  ClipboardList,
  Eye,
  ListChecks,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Alert, Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { CopyButton } from './common';

const TYPES = [
  ['text', 'Short answer'],
  ['long', 'Long answer'],
  ['email', 'Email'],
  ['phone', 'Phone number'],
  ['number', 'Number'],
  ['choice', 'Pick one'],
  ['date', 'Date'],
];
const PURPOSES = [
  ['LEAD_GENERATION', 'Get leads / quotes'],
  ['APPOINTMENT_BOOKING', 'Appointments'],
  ['SIGN_UP', 'Sign-ups'],
  ['CONTACT_US', 'Contact us'],
  ['CUSTOMER_SUPPORT', 'Support'],
  ['SURVEY', 'Survey'],
  ['OTHER', 'Other'],
];
const keyOf = (label, taken) => {
  const base =
    String(label)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .replace(/^(\d)/, 'q_$1')
      .slice(0, 36) || 'answer';
  let k = /^[a-z]/.test(base) ? base : `q_${base}`;
  let n = 2;
  while (taken.includes(k)) k = `${base}_${n++}`;
  return k;
};

const TEMPLATES = [
  {
    title: 'Get a quote',
    purpose: 'LEAD_GENERATION',
    intro: 'Tell us a little about what you need and we’ll send a quote.',
    keywords: 'quote, price list, estimate',
    tag: 'quote',
    fields: [
      { key: 'full_name', label: 'Your name', type: 'text', required: true },
      { key: 'phone', label: 'Phone number', type: 'phone', required: true },
      { key: 'details', label: 'What do you need?', type: 'long', required: true },
    ],
  },
  {
    title: 'Book a visit',
    purpose: 'APPOINTMENT_BOOKING',
    intro: 'Pick a day that suits you and we’ll confirm the time.',
    keywords: 'appointment, visit, inspection',
    tag: 'visit',
    fields: [
      { key: 'full_name', label: 'Your name', type: 'text', required: true },
      { key: 'date', label: 'Preferred day', type: 'date', required: true },
      {
        key: 'time',
        label: 'Time of day',
        type: 'choice',
        options: ['Morning', 'Afternoon', 'Evening'],
        required: true,
      },
      { key: 'address', label: 'Address', type: 'long' },
    ],
  },
  {
    title: 'Feedback',
    purpose: 'SURVEY',
    intro: 'Two quick questions. Thank you for helping us get better!',
    keywords: 'feedback, complaint, suggestion',
    tag: 'feedback',
    fields: [
      {
        key: 'rating',
        label: 'How did we do?',
        type: 'choice',
        options: ['Great', 'Okay', 'Poor'],
        required: true,
      },
      { key: 'comments', label: 'Anything to add?', type: 'long' },
    ],
  },
];
const EMPTY = {
  title: '',
  purpose: 'LEAD_GENERATION',
  intro: '',
  button: 'Send',
  keywords: '',
  thanks: '',
  tag: '',
  notify: true,
  enabled: true,
  fields: [{ key: 'full_name', label: 'Your name', type: 'text', required: true }],
};

/** Chat forms (D-143): WhatsApp Flows on Cloud API numbers, a short hosted page everywhere else. */
export default function Forms() {
  const { workspace } = useWorkspace();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const qc = useQueryClient();
  const [editing, setEditing] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [answers, setAnswers] = useState(null);
  const q = useQuery({
    queryKey: ['forms', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/forms`),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['forms', workspace.id] });
  const toggle = useMutation({
    mutationFn: ({ id, enabled }) => api.patch(`/w/${workspace.id}/forms/${id}`, { enabled }),
    onSuccess: refresh,
    onError: (e) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: (id) => api.del(`/w/${workspace.id}/forms/${id}`),
    onSuccess: () => {
      toast.success('Form deleted');
      setRemoving(null);
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const forms = q.data?.forms ?? [];
  return (
    <div className="space-y-4">
      <PageHeader
        title="Chat forms"
        description="Short forms customers fill in without leaving the chat: quotes, bookings, sign-ups, feedback."
        actions={
          canManage && (
            <Button onClick={() => setEditing({ ...EMPTY })}>
              <Plus /> New form
            </Button>
          )
        }
      />
      <Alert variant="info" title="How it works">
        On WhatsApp numbers connected straight to Meta, the form opens inside WhatsApp. Everywhere
        else (website chat, Messenger, Instagram, SMS) the customer gets a short link. A form goes
        out when a message mentions one of its keywords, or when you send it from the inbox. Answers
        fill in the contact, appear in the chat and notify you.
      </Alert>
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : q.isLoading ? (
        <Skeleton className="h-40" />
      ) : !forms.length ? (
        <EmptyState
          icon={ClipboardList}
          title="No forms yet"
          description="Start from a template. You can change every question."
          action={
            canManage && (
              <div className="flex flex-wrap justify-center gap-2">
                {TEMPLATES.map((t) => (
                  <Button
                    key={t.title}
                    variant="outline"
                    onClick={() => setEditing({ ...EMPTY, ...t })}
                  >
                    {t.title}
                  </Button>
                ))}
              </div>
            )
          }
        />
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {forms.map((f) => (
            <Card key={f.id} className="min-w-0 space-y-3 p-4" data-testid="chat-form">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{f.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {f.fields.length} question{f.fields.length === 1 ? '' : 's'}
                    {f.keywords.length
                      ? ` · sent when someone says: ${f.keywords.join(', ')}`
                      : ' · sent from the inbox'}
                  </p>
                </div>
                {canManage && (
                  <Switch
                    checked={f.enabled}
                    label={`Turn ${f.title} ${f.enabled ? 'off' : 'on'}`}
                    onChange={(enabled) => toggle.mutate({ id: f.id, enabled })}
                  />
                )}
              </div>
              <div className="flex min-w-0 items-center gap-2 rounded-md bg-muted px-2 py-1 text-xs">
                <span className="min-w-0 flex-1 truncate">{f.url}</span>
                <CopyButton text={f.url} />
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Badge variant="secondary">{f.stats.sent} sent</Badge>
                <Badge variant="success">{f.stats.submissions} filled in</Badge>
                {f.whatsapp.some((w) => w.status === 'published') && (
                  <Badge>Opens in WhatsApp</Badge>
                )}
                {f.whatsapp.some((w) => w.status === 'error') && (
                  <Badge variant="warning" title={f.whatsapp.find((w) => w.error)?.error ?? ''}>
                    WhatsApp refused it: sent as a link
                  </Badge>
                )}
                <span className="ml-auto flex gap-1">
                  <Button variant="ghost" size="sm" onClick={() => setAnswers(f)}>
                    <ListChecks /> Answers
                  </Button>
                  <a
                    href={f.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex size-8 items-center justify-center rounded-md hover:bg-muted"
                    aria-label={`Preview ${f.title}`}
                  >
                    <Eye className="size-4" />
                  </a>
                  {canManage && (
                    <>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Edit ${f.title}`}
                        onClick={() =>
                          setEditing({
                            ...f,
                            keywords: f.keywords.join(', '),
                            intro: f.intro ?? '',
                            thanks: f.thanks ?? '',
                            tag: f.tag ?? '',
                            button: f.button ?? 'Send',
                          })
                        }
                      >
                        <Pencil />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Delete ${f.title}`}
                        onClick={() => setRemoving(f)}
                      >
                        <Trash2 />
                      </Button>
                    </>
                  )}
                </span>
              </div>
            </Card>
          ))}
        </div>
      )}
      {editing && (
        <FormDialog
          form={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refresh();
          }}
        />
      )}
      {answers && <AnswersDialog form={answers} onClose={() => setAnswers(null)} />}
      <ConfirmDialog
        open={Boolean(removing)}
        onClose={() => setRemoving(null)}
        onConfirm={() => remove.mutate(removing.id)}
        loading={remove.isPending}
        destructive
        title="Delete this form?"
        description={removing ? `“${removing.title}” and its answers are deleted.` : ''}
        confirmLabel="Delete"
      />
    </div>
  );
}

function FormDialog({ form, onClose, onSaved }) {
  const { workspace } = useWorkspace();
  const [v, setV] = useState(form);
  const set = (k) => (e) => setV((x) => ({ ...x, [k]: e?.target ? e.target.value : e }));
  const setField = (i, patch) =>
    setV((x) => ({ ...x, fields: x.fields.map((f, j) => (j === i ? { ...f, ...patch } : f)) }));
  const move = (i, d) =>
    setV((x) => {
      const fields = [...x.fields];
      [fields[i], fields[i + d]] = [fields[i + d], fields[i]];
      return { ...x, fields };
    });
  const save = useMutation({
    mutationFn: () => {
      const body = {
        title: v.title,
        purpose: v.purpose,
        intro: v.intro || null,
        button: v.button || null,
        keywords: String(v.keywords)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        thanks: v.thanks || null,
        tag: v.tag || null,
        notify: v.notify,
        enabled: v.enabled,
        fields: v.fields.map((f) => ({
          key: f.key,
          label: f.label,
          type: f.type,
          required: Boolean(f.required),
          ...(f.type === 'choice'
            ? {
                options: (Array.isArray(f.options) ? f.options : String(f.options ?? '').split(','))
                  .map((o) => o.trim())
                  .filter(Boolean),
              }
            : {}),
        })),
      };
      return v.id
        ? api.patch(`/w/${workspace.id}/forms/${v.id}`, body)
        : api.post(`/w/${workspace.id}/forms`, body);
    },
    onSuccess: () => {
      toast.success('Form saved');
      onSaved();
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={v.id ? 'Edit form' : 'New form'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} loading={save.isPending}>
            Save form
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Form title" hint="Up to 30 characters (WhatsApp’s limit).">
          <Input value={v.title} onChange={set('title')} maxLength={30} placeholder="Get a quote" />
        </Field>
        <Field label="What it’s for">
          <Select value={v.purpose} onChange={set('purpose')}>
            {PURPOSES.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Short intro" optional className="sm:col-span-2">
          <Textarea rows={2} value={v.intro} onChange={set('intro')} maxLength={500} />
        </Field>
        <fieldset className="min-w-0 space-y-2 sm:col-span-2">
          <legend className="mb-1 text-sm font-medium">Questions</legend>
          {v.fields.map((f, i) => (
            <div
              key={i}
              className="grid min-w-0 gap-2 rounded-lg border p-2 sm:grid-cols-[minmax(0,1fr)_10rem_auto]"
            >
              <Input
                aria-label={`Question ${i + 1}`}
                value={f.label}
                maxLength={30}
                placeholder="Your name"
                onChange={(e) => {
                  const label = e.target.value;
                  const others = v.fields.filter((_, j) => j !== i).map((x) => x.key);
                  setField(i, {
                    label,
                    ...(f.fresh || !f.key ? { key: keyOf(label, others), fresh: true } : {}),
                  });
                }}
              />
              <Select
                aria-label={`Answer type ${i + 1}`}
                value={f.type}
                onChange={(e) => setField(i, { type: e.target.value })}
              >
                {TYPES.map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
              <div className="flex items-center gap-1">
                <label className="flex items-center gap-1 text-xs">
                  <input
                    type="checkbox"
                    checked={Boolean(f.required)}
                    onChange={(e) => setField(i, { required: e.target.checked })}
                  />
                  Required
                </label>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Move up"
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                >
                  <ArrowUp />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Move down"
                  disabled={i === v.fields.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ArrowDown />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove question ${i + 1}`}
                  disabled={v.fields.length === 1}
                  onClick={() =>
                    setV((x) => ({ ...x, fields: x.fields.filter((_, j) => j !== i) }))
                  }
                >
                  <X />
                </Button>
              </div>
              {f.type === 'choice' && (
                <Input
                  className="sm:col-span-3"
                  aria-label={`Choices for question ${i + 1}`}
                  placeholder="Choices, separated by commas"
                  value={Array.isArray(f.options) ? f.options.join(', ') : (f.options ?? '')}
                  onChange={(e) => setField(i, { options: e.target.value })}
                />
              )}
            </div>
          ))}
          {v.fields.length < 10 && (
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                setV((x) => ({
                  ...x,
                  fields: [
                    ...x.fields,
                    { key: '', label: '', type: 'text', required: false, fresh: true },
                  ],
                }))
              }
            >
              <Plus /> Add a question
            </Button>
          )}
        </fieldset>
        <Field
          label="Send it when a customer says"
          optional
          hint="Words separated by commas. Leave empty to send it only from the inbox."
          className="sm:col-span-2"
        >
          <Input value={v.keywords} onChange={set('keywords')} placeholder="quote, price list" />
        </Field>
        <Field label="Button text">
          <Input value={v.button} onChange={set('button')} maxLength={30} />
        </Field>
        <Field label="Tag contacts with" optional>
          <Input value={v.tag} onChange={set('tag')} maxLength={48} placeholder="quote" />
        </Field>
        <Field label="Thank-you message" optional className="sm:col-span-2">
          <Input
            value={v.thanks}
            onChange={set('thanks')}
            maxLength={500}
            placeholder="Thank you! We’ll get back to you shortly."
          />
        </Field>
        <div className="flex flex-wrap gap-6 sm:col-span-2">
          <span className="flex items-center gap-2 text-sm">
            <Switch checked={v.notify} onChange={set('notify')} label="Notify the team" />
            Notify the team
          </span>
          <span className="flex items-center gap-2 text-sm">
            <Switch checked={v.enabled} onChange={set('enabled')} label="Form is on" />
            Form is on
          </span>
        </div>
      </div>
    </Dialog>
  );
}

function AnswersDialog({ form, onClose }) {
  const { workspace } = useWorkspace();
  const q = useQuery({
    queryKey: ['form-answers', form.id],
    queryFn: () => api.get(`/w/${workspace.id}/forms/${form.id}/submissions`),
  });
  const rows = q.data?.submissions ?? [];
  return (
    <Dialog open onClose={onClose} size="lg" title={`Answers: ${form.title}`}>
      {q.isLoading ? (
        <Skeleton className="h-24" />
      ) : !rows.length ? (
        <p className="text-sm text-muted-foreground">No answers yet.</p>
      ) : (
        <ul className="max-h-[60vh] space-y-2 overflow-y-auto">
          {rows.map((s) => (
            <li key={s.id} className="min-w-0 rounded-lg border p-3 text-sm">
              <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>{timeAgo(s.at)}</span>
                <Badge variant="secondary">{s.channel}</Badge>
                {s.contact && (
                  <Link className="underline" to={wsPath(workspace, `contacts/${s.contact.id}`)}>
                    {s.contact.name || 'Contact'}
                  </Link>
                )}
                {s.conversationId && (
                  <Link className="underline" to={wsPath(workspace, `inbox/${s.conversationId}`)}>
                    Open chat
                  </Link>
                )}
              </div>
              <dl className="grid gap-x-3 gap-y-1 sm:grid-cols-[10rem_minmax(0,1fr)]">
                {form.fields
                  .filter((f) => s.data[f.key])
                  .map((f) => (
                    <div key={f.key} className="contents">
                      <dt className="text-muted-foreground">{f.label}</dt>
                      <dd className="break-words">{s.data[f.key]}</dd>
                    </div>
                  ))}
              </dl>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
