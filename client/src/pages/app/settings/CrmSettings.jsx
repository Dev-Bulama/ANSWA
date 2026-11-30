import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowDown, ArrowUp, Plus, Trash2, X } from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Switch } from '@/components/ui/form';
import { Skeleton } from '@/components/ui/misc';
import { TagPill, TAG_COLORS } from '../inbox/common';

function useApi() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  return async (fn, keys, msg) => {
    try {
      const r = await fn();
      for (const k of keys) qc.invalidateQueries({ queryKey: [k, workspace.id] });
      if (msg) toast.success(msg);
      return r;
    } catch (err) {
      toast.error(Object.values(err.fields ?? {})[0] ?? err.message);
      return null;
    }
  };
}

function TagsCard({ canManage }) {
  const { workspace } = useWorkspace();
  const call = useApi();
  const tags = useQuery({
    queryKey: ['tags', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/tags`),
  });
  const [v, setV] = useState({ name: '', color: 'blue' });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Tags</CardTitle>
        <CardDescription>
          Label contacts and conversations (VIP, Wholesale, Lagos…). Filter by them in the inbox and
          contacts.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!tags.data ? (
          <Skeleton className="h-10" />
        ) : (
          <ul className="flex flex-wrap gap-2">
            {tags.data.tags.map((t) => (
              <li key={t.id} className="inline-flex items-center gap-1">
                <TagPill
                  tag={t}
                  onRemove={
                    canManage
                      ? () =>
                          call(
                            () => api.del(`/w/${workspace.id}/tags/${t.id}`),
                            ['tags'],
                            'Tag deleted',
                          )
                      : undefined
                  }
                />
                <span className="text-xs text-muted-foreground">{t.contacts}</span>
              </li>
            ))}
            {!tags.data.tags.length && (
              <li className="text-sm text-muted-foreground">No tags yet.</li>
            )}
          </ul>
        )}
        {workspace.role !== 'viewer' && (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              if (
                v.name.trim() &&
                (await call(
                  () =>
                    api.post(`/w/${workspace.id}/tags`, { name: v.name.trim(), color: v.color }),
                  ['tags'],
                  'Tag added',
                ))
              )
                setV({ ...v, name: '' });
            }}
          >
            <Field label="New tag" className="min-w-0 flex-1">
              {(a) => (
                <Input
                  {...a}
                  value={v.name}
                  onChange={(e) => setV({ ...v, name: e.target.value })}
                  placeholder="Wholesale"
                  maxLength={48}
                />
              )}
            </Field>
            <div role="radiogroup" aria-label="Colour" className="flex h-10 items-center gap-1">
              {Object.keys(TAG_COLORS).map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={v.color === c}
                  aria-label={c}
                  onClick={() => setV({ ...v, color: c })}
                  className={cn(
                    'size-6 rounded-full',
                    TAG_COLORS[c],
                    v.color === c && 'ring-2 ring-foreground ring-offset-2 ring-offset-card',
                  )}
                />
              ))}
            </div>
            <Button type="submit" disabled={!v.name.trim()}>
              Add
            </Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

function FieldsCard({ canManage }) {
  const { workspace } = useWorkspace();
  const call = useApi();
  const fields = useQuery({
    queryKey: ['contact-fields', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/contact-fields`),
  });
  const [v, setV] = useState({ label: '', type: 'text', options: '' });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Custom fields</CardTitle>
        <CardDescription>
          Extra details you track for each contact, like birthday, dress size or property budget.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!fields.data ? (
          <Skeleton className="h-10" />
        ) : (
          <ul className="divide-y divide-border">
            {fields.data.fields.map((f) => (
              <li key={f.id} className="flex items-center gap-3 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate font-medium">{f.label}</span>
                <span className="font-mono text-xs text-muted-foreground">{f.key}</span>
                <span className="w-20 text-xs capitalize text-muted-foreground">
                  {f.type}
                  {f.options.length ? ` (${f.options.length})` : ''}
                </span>
                {canManage && (
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Delete ${f.label}`}
                    onClick={() =>
                      call(
                        () => api.del(`/w/${workspace.id}/contact-fields/${f.id}`),
                        ['contact-fields'],
                        'Field deleted',
                      )
                    }
                  >
                    <Trash2 className="size-4" />
                  </Button>
                )}
              </li>
            ))}
            {!fields.data.fields.length && (
              <li className="py-2 text-sm text-muted-foreground">No custom fields yet.</li>
            )}
          </ul>
        )}
        {canManage && (
          <form
            className="grid gap-2 sm:grid-cols-[1fr_140px_1fr_auto] sm:items-end"
            onSubmit={async (e) => {
              e.preventDefault();
              const body = {
                label: v.label.trim(),
                type: v.type,
                options:
                  v.type === 'select'
                    ? v.options
                        .split(',')
                        .map((o) => o.trim())
                        .filter(Boolean)
                    : [],
              };
              if (
                body.label &&
                (await call(
                  () => api.post(`/w/${workspace.id}/contact-fields`, body),
                  ['contact-fields'],
                  'Field added',
                ))
              )
                setV({ label: '', type: 'text', options: '' });
            }}
          >
            <Field label="Label">
              {(a) => (
                <Input
                  {...a}
                  value={v.label}
                  onChange={(e) => setV({ ...v, label: e.target.value })}
                  placeholder="Birthday"
                />
              )}
            </Field>
            <Field label="Type">
              {(a) => (
                <Select
                  {...a}
                  value={v.type}
                  onChange={(e) => setV({ ...v, type: e.target.value })}
                >
                  {['text', 'number', 'date', 'select', 'boolean', 'url'].map((t) => (
                    <option key={t} value={t}>
                      {
                        {
                          text: 'Text',
                          number: 'Number',
                          date: 'Date',
                          select: 'Choice',
                          boolean: 'Yes / no',
                          url: 'Link',
                        }[t]
                      }
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Choices" optional>
              {(a) => (
                <Input
                  {...a}
                  disabled={v.type !== 'select'}
                  value={v.options}
                  onChange={(e) => setV({ ...v, options: e.target.value })}
                  placeholder="Small, Medium, Large"
                />
              )}
            </Field>
            <Button type="submit" disabled={!v.label.trim()}>
              Add
            </Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

function StagesCard({ canManage }) {
  const { workspace } = useWorkspace();
  const call = useApi();
  const pipes = useQuery({
    queryKey: ['pipelines', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/pipelines`),
  });
  const p = pipes.data?.pipelines[0];
  const [stages, setStages] = useState(null);
  const [name, setName] = useState('');
  useEffect(() => {
    if (p && !stages) {
      setStages(p.stages);
      setName(p.name);
    }
  }, [p, stages]);
  const upd = (i, patch) => setStages((s) => s.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const swap = (i, j) =>
    setStages((s) => {
      const n = [...s];
      [n[i], n[j]] = [n[j], n[i]];
      return n;
    });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Pipeline stages</CardTitle>
        <CardDescription>
          The columns on your deals board. Won and lost stages close a deal; a won deal marks the
          contact as a customer.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {!stages ? (
          <Skeleton className="h-40" />
        ) : (
          <fieldset disabled={!canManage} className="space-y-2">
            <Field label="Pipeline name">
              {(a) => (
                <Input
                  {...a}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="max-w-xs"
                />
              )}
            </Field>
            {stages.map((s, i) => (
              <div
                key={s.id ?? `new-${i}`}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-2"
              >
                <div className="flex flex-col">
                  <button
                    type="button"
                    aria-label={`Move ${s.name} up`}
                    disabled={i === 0}
                    onClick={() => swap(i, i - 1)}
                    className="text-muted-foreground disabled:opacity-30"
                  >
                    <ArrowUp className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Move ${s.name} down`}
                    disabled={i === stages.length - 1}
                    onClick={() => swap(i, i + 1)}
                    className="text-muted-foreground disabled:opacity-30"
                  >
                    <ArrowDown className="size-3.5" />
                  </button>
                </div>
                <Input
                  aria-label="Stage name"
                  value={s.name}
                  onChange={(e) => upd(i, { name: e.target.value })}
                  className="h-9 min-w-0 flex-1"
                />
                <Select
                  aria-label="Stage type"
                  value={s.kind}
                  onChange={(e) => upd(i, { kind: e.target.value })}
                  className="h-9 w-28"
                >
                  <option value="open">Open</option>
                  <option value="won">Won</option>
                  <option value="lost">Lost</option>
                </Select>
                <Select
                  aria-label="Colour"
                  value={s.color}
                  onChange={(e) => upd(i, { color: e.target.value })}
                  className="h-9 w-28"
                >
                  {Object.keys(TAG_COLORS).map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </Select>
                <Input
                  aria-label="Win probability %"
                  type="number"
                  min={0}
                  max={100}
                  value={s.probability}
                  onChange={(e) =>
                    upd(i, { probability: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })
                  }
                  className="h-9 w-20"
                />
                <Button
                  variant="ghost"
                  size="icon"
                  type="button"
                  aria-label={`Remove ${s.name}`}
                  onClick={() => setStages((x) => x.filter((_, j) => j !== i))}
                >
                  <X className="size-4" />
                </Button>
              </div>
            ))}
            <Button
              variant="outline"
              size="sm"
              type="button"
              onClick={() =>
                setStages((s) => [
                  ...s,
                  { name: 'New stage', kind: 'open', color: 'gray', probability: 50 },
                ])
              }
            >
              <Plus className="size-4" /> Add stage
            </Button>
          </fieldset>
        )}
      </CardContent>
      {canManage && stages && (
        <CardFooter>
          <Button
            onClick={async () => {
              const r = await call(
                () =>
                  api.patch(`/w/${workspace.id}/pipelines/${p.id}`, {
                    name,
                    stages: stages.map(({ id, name: n, color, probability, kind }) => ({
                      ...(id ? { id } : {}),
                      name: n,
                      color,
                      probability,
                      kind,
                    })),
                  }),
                ['pipelines', 'board'],
                'Pipeline saved',
              );
              if (r) setStages(r.pipelines[0].stages);
            }}
          >
            Save pipeline
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}

function ScoringCard({ canManage }) {
  const { workspace } = useWorkspace();
  const call = useApi();
  const q = useQuery({
    queryKey: ['crm-settings', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/crm/settings`),
  });
  const [s, setS] = useState(null);
  useEffect(() => {
    if (q.data && !s) setS(q.data.scoring);
  }, [q.data, s]);
  const num = (k, label) => (
    <Field label={label}>
      {(a) => (
        <Input
          {...a}
          type="number"
          min={0}
          max={50}
          value={s[k]}
          onChange={(e) =>
            setS({ ...s, [k]: Math.max(0, Math.min(50, Number(e.target.value) || 0)) })
          }
        />
      )}
    </Field>
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>Lead scoring</CardTitle>
        <CardDescription>
          Points add up to a score out of 100, shown on every contact with the reasons. Hot leads
          float to the top.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!s ? (
          <Skeleton className="h-40" />
        ) : (
          <fieldset disabled={!canManage} className="space-y-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {num('email', 'Shared email')}
              {num('phone', 'Shared phone')}
              {num('perMessage', 'Per message')}
              {num('maxMessages', 'Messages max')}
              {num('recent', 'Active recently')}
              {num('customer', 'Is a customer')}
              {num('highValue', 'High-value ask')}
              {num('openDeal', 'Has open deal')}
            </div>
            <div>
              <p className="mb-2 text-sm font-medium">Buying words</p>
              <div className="space-y-2">
                {s.keywords.map((k, i) => (
                  <div key={i} className="flex gap-2">
                    <Input
                      aria-label="Word"
                      value={k.word}
                      onChange={(e) =>
                        setS({
                          ...s,
                          keywords: s.keywords.map((x, j) =>
                            j === i ? { ...x, word: e.target.value } : x,
                          ),
                        })
                      }
                      className="h-9"
                    />
                    <Input
                      aria-label="Points"
                      type="number"
                      min={1}
                      max={50}
                      value={k.points}
                      onChange={(e) =>
                        setS({
                          ...s,
                          keywords: s.keywords.map((x, j) =>
                            j === i
                              ? {
                                  ...x,
                                  points: Math.max(1, Math.min(50, Number(e.target.value) || 1)),
                                }
                              : x,
                          ),
                        })
                      }
                      className="h-9 w-20"
                    />
                    <Button
                      variant="ghost"
                      size="icon"
                      type="button"
                      aria-label={`Remove ${k.word}`}
                      onClick={() => setS({ ...s, keywords: s.keywords.filter((_, j) => j !== i) })}
                    >
                      <X className="size-4" />
                    </Button>
                  </div>
                ))}
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  onClick={() => setS({ ...s, keywords: [...s.keywords, { word: '', points: 5 }] })}
                >
                  <Plus className="size-4" /> Add word
                </Button>
              </div>
            </div>
            <div className="flex items-center justify-between gap-4 rounded-lg border border-border px-4 py-3">
              <div>
                <p className="text-sm font-medium">AI buying-intent score</p>
                <p className="text-xs text-muted-foreground">
                  Adds up to 30 points from the AI’s read of their messages (needs an AI key; uses a
                  small amount of usage).
                </p>
              </div>
              <Switch
                label="AI buying-intent score"
                checked={s.ai}
                onChange={(x) => setS({ ...s, ai: x })}
              />
            </div>
          </fieldset>
        )}
      </CardContent>
      {canManage && s && (
        <CardFooter>
          <Button
            onClick={() =>
              call(
                () =>
                  api.patch(`/w/${workspace.id}/crm/settings`, {
                    scoring: {
                      ...s,
                      keywords: s.keywords.filter((k) => k.word.trim().length >= 2),
                    },
                  }),
                ['crm-settings'],
                'Scoring saved',
              )
            }
          >
            Save scoring
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}

export default function CrmSettings() {
  const { workspace } = useWorkspace();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  return (
    <>
      <TagsCard canManage={canManage} />
      <FieldsCard canManage={canManage} />
      <StagesCard canManage={canManage} />
      <ScoringCard canManage={canManage} />
    </>
  );
}
