import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { History, Pencil, Play, Plus, Plug, Trash2, X } from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Alert, Badge, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';

const TEMPLATES = [
  {
    title: 'Check order status',
    description:
      'Use when a customer asks where their order is or when it will arrive. Ask for the order number if they haven’t given it.',
    method: 'GET',
    url: 'https://yourshop.com/api/orders/{order_number}',
    params: [{ key: 'order_number', description: 'The order number, e.g. 10234', required: true }],
    replyHint: 'Say the status and the expected delivery date in one or two sentences.',
  },
  {
    title: 'Check stock',
    description: 'Use when a customer asks if a product, size or colour is available.',
    method: 'GET',
    url: 'https://yourshop.com/api/stock?q={product}',
    params: [{ key: 'product', description: 'Product name, size or colour', required: true }],
    replyHint: 'Say if it is in stock and how many are left if fewer than 5.',
  },
  {
    title: 'Look up my account',
    description:
      'Use when a customer asks about their balance, plan or points. Their phone number is sent automatically.',
    method: 'GET',
    url: 'https://yourapp.com/api/customers?phone={contact.phone}',
    params: [],
    replyHint: 'Only share details for this customer.',
  },
];

const EMPTY = {
  title: '',
  description: '',
  method: 'GET',
  url: 'https://',
  params: [],
  headerName: '',
  headerValue: '',
  replyHint: '',
  botId: '',
  enabled: true,
};

/** Custom AI actions (D-144): the assistant calls the business's own API while answering. */
export default function BotActions() {
  const { workspace } = useWorkspace();
  const { botId } = useParams();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const qc = useQueryClient();
  const [editing, setEditing] = useState(null);
  const [testing, setTesting] = useState(null);
  const [history, setHistory] = useState(null);
  const [removing, setRemoving] = useState(null);
  const q = useQuery({
    queryKey: ['ai-actions', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/ai-actions`),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['ai-actions', workspace.id] });
  const toggle = useMutation({
    mutationFn: ({ id, enabled }) => api.patch(`/w/${workspace.id}/ai-actions/${id}`, { enabled }),
    onSuccess: refresh,
    onError: (e) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: (id) => api.del(`/w/${workspace.id}/ai-actions/${id}`),
    onSuccess: () => {
      setRemoving(null);
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data) return <Skeleton className="h-40" />;
  const actions = q.data.actions.filter((a) => !a.botId || a.botId === botId);
  return (
    <div className="space-y-4">
      <Alert variant="info" title="Let your assistant check your own systems">
        Connect your website, shop or app so the assistant can answer with live facts: where an
        order is, what’s in stock, a customer’s balance. You need an address (API) your developer or
        your shop platform gives you. The assistant only calls it when the question needs it.
      </Alert>
      {canManage && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setEditing({ ...EMPTY, botId })}>
            <Plus /> New action
          </Button>
          {TEMPLATES.map((t) => (
            <Button
              key={t.title}
              size="sm"
              variant="outline"
              onClick={() => setEditing({ ...EMPTY, ...t, botId })}
            >
              {t.title}
            </Button>
          ))}
        </div>
      )}
      {!actions.length ? (
        <EmptyState
          icon={Plug}
          title="No actions yet"
          description="Start from “Check order status” and change the address to your own."
        />
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {actions.map((a) => (
            <Card key={a.id} className="min-w-0 space-y-2 p-4" data-testid="ai-action">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{a.title}</p>
                  <p className="truncate font-mono text-xs text-muted-foreground">
                    {a.method} {a.url}
                  </p>
                </div>
                {canManage && (
                  <Switch
                    checked={a.enabled}
                    label={`Turn ${a.title} ${a.enabled ? 'off' : 'on'}`}
                    onChange={(enabled) => toggle.mutate({ id: a.id, enabled })}
                  />
                )}
              </div>
              <p className="line-clamp-2 text-sm text-muted-foreground">{a.description}</p>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <Badge variant="secondary">{a.stats.calls} calls</Badge>
                {a.stats.failures > 0 && <Badge variant="danger">{a.stats.failures} failed</Badge>}
                {!a.botId && <Badge variant="outline">All assistants</Badge>}
                {a.lastCalledAt && <span>Last {timeAgo(a.lastCalledAt)}</span>}
                <span className="ml-auto flex gap-1">
                  {canManage && (
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Test ${a.title}`}
                      onClick={() => setTesting(a)}
                    >
                      <Play />
                    </Button>
                  )}
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`History of ${a.title}`}
                    onClick={() => setHistory(a)}
                  >
                    <History />
                  </Button>
                  {canManage && (
                    <>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Edit ${a.title}`}
                        onClick={() =>
                          setEditing({
                            ...a,
                            headerName: a.headerName ?? '',
                            headerValue: '',
                            replyHint: a.replyHint ?? '',
                            botId: a.botId ?? '',
                          })
                        }
                      >
                        <Pencil />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Delete ${a.title}`}
                        onClick={() => setRemoving(a)}
                      >
                        <Trash2 />
                      </Button>
                    </>
                  )}
                </span>
              </div>
              {a.lastError && <p className="text-xs text-destructive">Last error: {a.lastError}</p>}
            </Card>
          ))}
        </div>
      )}
      {editing && (
        <ActionDialog
          value={editing}
          botId={botId}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refresh();
          }}
        />
      )}
      {testing && <TestDialog action={testing} onClose={() => (setTesting(null), refresh())} />}
      {history && <HistoryDialog action={history} onClose={() => setHistory(null)} />}
      <ConfirmDialog
        open={Boolean(removing)}
        onClose={() => setRemoving(null)}
        onConfirm={() => remove.mutate(removing.id)}
        loading={remove.isPending}
        destructive
        title="Delete this action?"
        description={removing ? `The assistant stops using “${removing.title}”.` : ''}
        confirmLabel="Delete"
      />
    </div>
  );
}

function ActionDialog({ value, botId, onClose, onSaved }) {
  const { workspace } = useWorkspace();
  const [v, setV] = useState(value);
  const set = (k) => (e) => setV((x) => ({ ...x, [k]: e?.target ? e.target.value : e }));
  const setParam = (i, k, val) =>
    setV((x) => ({ ...x, params: x.params.map((p, j) => (j === i ? { ...p, [k]: val } : p)) }));
  const save = useMutation({
    mutationFn: () => {
      const body = {
        title: v.title,
        description: v.description,
        method: v.method,
        url: v.url,
        params: v.params.filter((p) => p.key),
        headerName: v.headerName || null,
        replyHint: v.replyHint || null,
        botId: v.botId || null,
        enabled: v.enabled,
      };
      if (v.headerValue) body.headerValue = v.headerValue;
      if (!v.headerName) body.headerValue = null;
      return v.id
        ? api.patch(`/w/${workspace.id}/ai-actions/${v.id}`, body)
        : api.post(`/w/${workspace.id}/ai-actions`, body);
    },
    onSuccess: () => {
      toast.success('Action saved');
      onSaved();
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={v.id ? 'Edit action' : 'New action'}
      description="Put details the assistant should ask for in curly brackets, like {order_number}. {contact.phone}, {contact.email} and {contact.name} are filled in for you."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} loading={save.isPending}>
            Save action
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name">
          <Input value={v.title} onChange={set('title')} placeholder="Check order status" />
        </Field>
        <Field label="Used by">
          <Select value={v.botId} onChange={set('botId')}>
            <option value={botId}>This assistant</option>
            <option value="">All assistants</option>
          </Select>
        </Field>
        <Field
          label="When should the assistant use it?"
          className="sm:col-span-2"
          hint="Write it like you’d brief a new staff member."
        >
          <Textarea rows={3} value={v.description} onChange={set('description')} />
        </Field>
        <div className="grid min-w-0 grid-cols-[6rem_minmax(0,1fr)] gap-2 sm:col-span-2">
          <Field label="Method">
            <Select value={v.method} onChange={set('method')}>
              {['GET', 'POST', 'PUT', 'PATCH'].map((m) => (
                <option key={m}>{m}</option>
              ))}
            </Select>
          </Field>
          <Field label="Address (https)">
            <Input value={v.url} onChange={set('url')} className="font-mono text-xs" />
          </Field>
        </div>
        <div className="space-y-2 sm:col-span-2">
          <p className="text-sm font-medium">Details the assistant asks the customer for</p>
          {v.params.map((p, i) => (
            <div
              key={i}
              className="grid min-w-0 grid-cols-[minmax(0,10rem)_minmax(0,1fr)_auto_auto] items-center gap-2"
            >
              <Input
                aria-label="Detail key"
                value={p.key}
                placeholder="order_number"
                className="font-mono text-xs"
                onChange={(e) =>
                  setParam(i, 'key', e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'))
                }
              />
              <Input
                aria-label="What it is"
                value={p.description}
                placeholder="The order number on their receipt"
                onChange={(e) => setParam(i, 'description', e.target.value)}
              />
              <Switch
                checked={p.required !== false}
                label="Required"
                onChange={(val) => setParam(i, 'required', val)}
              />
              <Button
                size="icon"
                variant="ghost"
                aria-label="Remove detail"
                onClick={() => setV((x) => ({ ...x, params: x.params.filter((_, j) => j !== i) }))}
              >
                <X />
              </Button>
            </div>
          ))}
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              setV((x) => ({
                ...x,
                params: [...x.params, { key: '', description: '', required: true }],
              }))
            }
          >
            <Plus /> Add detail
          </Button>
        </div>
        <Field label="Secret header name" optional hint="e.g. Authorization or X-Api-Key">
          <Input value={v.headerName} onChange={set('headerName')} />
        </Field>
        <Field
          label="Secret header value"
          optional
          hint={value.headerSet ? 'Saved. Type a new one to replace it.' : 'Stored encrypted.'}
        >
          <Input
            type="password"
            value={v.headerValue}
            onChange={set('headerValue')}
            autoComplete="off"
          />
        </Field>
        <Field label="How to word the answer" optional className="sm:col-span-2">
          <Input value={v.replyHint} onChange={set('replyHint')} />
        </Field>
      </div>
    </Dialog>
  );
}

function TestDialog({ action, onClose }) {
  const { workspace } = useWorkspace();
  const [input, setInput] = useState(Object.fromEntries(action.params.map((p) => [p.key, ''])));
  const run = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/ai-actions/${action.id}/test`, { input }),
    onError: (e) => toast.error(e.message),
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Test: ${action.title}`}
      description="Runs the real request once and shows what the assistant would read."
      footer={
        <Button onClick={() => run.mutate()} loading={run.isPending}>
          <Play /> Run test
        </Button>
      }
    >
      <div className="space-y-3">
        {action.params.map((p) => (
          <Field key={p.key} label={p.key} hint={p.description}>
            <Input
              value={input[p.key]}
              onChange={(e) => setInput((x) => ({ ...x, [p.key]: e.target.value }))}
            />
          </Field>
        ))}
        {run.data && (
          <div className="space-y-1">
            <Badge variant={run.data.ok ? 'success' : 'danger'}>
              {run.data.ok ? 'Worked' : 'Failed'}
            </Badge>
            {run.data.error && <p className="text-sm text-destructive">{run.data.error}</p>}
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2 text-xs">
              {run.data.output}
            </pre>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function HistoryDialog({ action, onClose }) {
  const { workspace } = useWorkspace();
  const q = useQuery({
    queryKey: ['ai-action-runs', action.id],
    queryFn: () => api.get(`/w/${workspace.id}/ai-actions/${action.id}/runs`),
  });
  return (
    <Dialog open onClose={onClose} size="lg" title={`Calls: ${action.title}`}>
      {!q.data ? (
        <Skeleton className="h-24" />
      ) : !q.data.runs.length ? (
        <p className="text-sm text-muted-foreground">No calls yet.</p>
      ) : (
        <ul className="space-y-2">
          {q.data.runs.map((r) => (
            <li key={r.id} className="space-y-1 rounded-md border border-border p-2 text-sm">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <Badge variant={r.ok ? 'success' : 'danger'}>{r.ok ? 'OK' : 'Failed'}</Badge>
                <span>{r.channel ?? 'chat'}</span>
                {r.status && <span>HTTP {r.status}</span>}
                <span>{r.ms} ms</span>
                <span>{timeAgo(r.at)}</span>
              </div>
              <p className="break-words font-mono text-xs">{JSON.stringify(r.input)}</p>
              {(r.error || r.output) && (
                <p className="line-clamp-3 break-words text-xs text-muted-foreground">
                  {r.error || r.output}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
