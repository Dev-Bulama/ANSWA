import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FileCheck2, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Badge, EmptyState, Skeleton } from '@/components/ui/misc';

const STATUS = {
  draft: ['secondary', 'Draft'],
  pending: ['warning', 'In review'],
  approved: ['success', 'Approved'],
  rejected: ['danger', 'Rejected'],
  paused: ['warning', 'Paused'],
  disabled: ['secondary', 'Disabled'],
};
const CATEGORY_HELP = {
  UTILITY: 'Order updates, bookings, receipts: things the customer asked for.',
  MARKETING: 'Offers, news and anything promotional. Higher fee, needs opt-in.',
  AUTHENTICATION: 'One-time passcodes only.',
};

export default function Templates({ channel, canManage }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const key = ['templates', workspace.id, channel.id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/channels/${channel.id}/templates`),
    refetchInterval: (query) =>
      query.state.data?.templates.some((t) => t.status === 'pending') ? 5000 : false,
  });
  const [editing, setEditing] = useState(null);
  const [syncing, setSyncing] = useState(false);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: key });
    qc.invalidateQueries({ queryKey: ['channel', workspace.id, channel.id] });
  };
  const sync = async () => {
    setSyncing(true);
    try {
      const r = await api.post(`/w/${workspace.id}/channels/${channel.id}/templates/sync`);
      toast.success(
        r.updated
          ? `${r.updated} template${r.updated === 1 ? '' : 's'} updated`
          : 'Everything is up to date',
      );
      refresh();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSyncing(false);
    }
  };
  const act = async (fn, msg) => {
    try {
      await fn();
      toast.success(msg);
      refresh();
    } catch (err) {
      toast.error(err.message);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-2xl text-sm text-muted-foreground">
          Templates are pre-approved messages for reaching customers outside the 24-hour window:
          order updates, reminders, offers. WhatsApp reviews each one, usually within minutes.
        </p>
        {canManage && (
          <div className="flex gap-2">
            <Button variant="outline" onClick={sync} loading={syncing}>
              <RefreshCw className="size-4" /> Sync
            </Button>
            <Button onClick={() => setEditing({})}>
              <Plus className="size-4" /> New template
            </Button>
          </div>
        )}
      </div>
      {q.isLoading ? (
        <Skeleton className="h-40" />
      ) : !q.data.templates.length ? (
        <EmptyState
          icon={FileCheck2}
          title="No templates yet"
          description="Start with an order update or appointment reminder. Utility templates are cheaper and approved faster."
          action={canManage && <Button onClick={() => setEditing({})}>Create a template</Button>}
        />
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {q.data.templates.map((t) => {
            const [v, l] = STATUS[t.status] ?? STATUS.draft;
            return (
              <Card key={t.id} className="flex min-w-0 flex-col">
                <CardHeader className="flex-row items-start justify-between gap-2 space-y-0">
                  <div className="min-w-0">
                    <CardTitle className="truncate font-mono text-sm">{t.name}</CardTitle>
                    <CardDescription>
                      {t.category.toLowerCase()} · {t.language} · updated {timeAgo(t.updatedAt)}
                    </CardDescription>
                  </div>
                  <Badge variant={v}>{l}</Badge>
                </CardHeader>
                <CardContent className="mt-auto space-y-3">
                  <p className="line-clamp-4 whitespace-pre-wrap break-words rounded-lg bg-muted px-3 py-2 text-sm">
                    {t.body}
                  </p>
                  {t.rejectionReason && (
                    <Alert variant="danger" title="Why it was rejected">
                      <span className="break-words">{t.rejectionReason}</span>
                    </Alert>
                  )}
                  {canManage && ['draft', 'rejected'].includes(t.status) && (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        onClick={() =>
                          act(
                            () => api.post(`/w/${workspace.id}/templates/${t.id}/submit`),
                            'Sent for review',
                          )
                        }
                      >
                        Submit for review
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setEditing(t)}>
                        Edit
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Delete ${t.name}`}
                        onClick={() =>
                          act(
                            () => api.del(`/w/${workspace.id}/templates/${t.id}`),
                            'Template deleted',
                          )
                        }
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
      <FeeEstimator />
      {editing && (
        <TemplateEditor
          channel={channel}
          template={editing.id ? editing : null}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refresh();
          }}
        />
      )}
    </div>
  );
}

const vars = (body) => [...new Set([...body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => m[1]))].length;

function TemplateEditor({ channel, template, onClose, onSaved }) {
  const { workspace } = useWorkspace();
  const [v, setV] = useState({
    name: template?.name ?? '',
    language: template?.language ?? 'en',
    category: template?.category ?? 'UTILITY',
    header: template?.header ?? '',
    body:
      template?.body ??
      'Hi {{1}}, your order {{2}} is ready for pickup. Reply here if you have any questions.',
    footer: template?.footer ?? '',
    buttons: template?.buttons ?? [],
    examples: template?.examples ?? ['Ada', '#1042'],
  });
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(null);
  const n = vars(v.body);
  const set = (k) => (e) => setV((s) => ({ ...s, [k]: e.target.value }));

  const save = async (submit) => {
    setSaving(submit ? 'submit' : 'draft');
    setErrors({});
    const body = {
      ...v,
      header: v.header || null,
      footer: v.footer || null,
      examples: v.examples.slice(0, n),
    };
    try {
      if (template) {
        await api.patch(`/w/${workspace.id}/templates/${template.id}`, body);
        if (submit) await api.post(`/w/${workspace.id}/templates/${template.id}/submit`);
      } else
        await api.post(`/w/${workspace.id}/channels/${channel.id}/templates`, { ...body, submit });
      toast.success(submit ? 'Sent to WhatsApp for review' : 'Draft saved');
      onSaved();
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) toast.error(err.message);
    } finally {
      setSaving(null);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      size="xl"
      title={template ? `Edit ${template.name}` : 'New WhatsApp template'}
      footer={
        <>
          <Button variant="outline" onClick={() => save(false)} loading={saving === 'draft'}>
            Save draft
          </Button>
          <Button onClick={() => save(true)} loading={saving === 'submit'}>
            Submit for review
          </Button>
        </>
      }
    >
      <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]">
        <div className="min-w-0 space-y-4">
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_8rem]">
            <Field
              label="Name"
              hint="Lowercase letters, numbers and underscores"
              error={errors.name}
            >
              {(a) => (
                <Input
                  {...a}
                  value={v.name}
                  onChange={(e) =>
                    setV((s) => ({
                      ...s,
                      name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'),
                    }))
                  }
                  placeholder="order_ready"
                />
              )}
            </Field>
            <Field label="Language" error={errors.language}>
              {(a) => (
                <Select {...a} value={v.language} onChange={set('language')}>
                  {['en', 'en_US', 'en_GB', 'fr', 'pt_BR', 'ha', 'yo', 'ig', 'sw', 'ar'].map(
                    (l) => (
                      <option key={l}>{l}</option>
                    ),
                  )}
                </Select>
              )}
            </Field>
          </div>
          <Field label="Category" hint={CATEGORY_HELP[v.category]}>
            {(a) => (
              <Select {...a} value={v.category} onChange={set('category')}>
                <option value="UTILITY">Utility</option>
                <option value="MARKETING">Marketing</option>
                <option value="AUTHENTICATION">Authentication</option>
              </Select>
            )}
          </Field>
          <Field label="Header" optional error={errors.header}>
            {(a) => <Input {...a} maxLength={60} value={v.header} onChange={set('header')} />}
          </Field>
          <Field
            label="Message"
            hint="Use {{1}}, {{2}}… for details that change per customer."
            error={errors.body}
          >
            {(a) => (
              <Textarea {...a} rows={5} maxLength={1024} value={v.body} onChange={set('body')} />
            )}
          </Field>
          {n > 0 && (
            <fieldset className="min-w-0 space-y-2">
              <legend className="text-sm font-medium">
                Example values (WhatsApp reviewers see these)
              </legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {Array.from({ length: n }, (_, i) => (
                  <Input
                    key={i}
                    aria-label={`Example for {{${i + 1}}}`}
                    placeholder={`{{${i + 1}}}`}
                    value={v.examples[i] ?? ''}
                    onChange={(e) =>
                      setV((s) => {
                        const ex = [...s.examples];
                        ex[i] = e.target.value;
                        return { ...s, examples: ex };
                      })
                    }
                  />
                ))}
              </div>
            </fieldset>
          )}
          <Field
            label="Footer"
            optional
            hint="Marketing templates: add “Reply STOP to opt out”."
            error={errors.footer}
          >
            {(a) => <Input {...a} maxLength={60} value={v.footer} onChange={set('footer')} />}
          </Field>
          <fieldset className="min-w-0 space-y-2">
            <legend className="text-sm font-medium">
              Quick-reply buttons{' '}
              <span className="font-normal text-muted-foreground">(optional, up to 3)</span>
            </legend>
            {v.buttons.map((b, i) => (
              <div key={i} className="flex gap-2">
                <Input
                  aria-label={`Button ${i + 1} text`}
                  maxLength={25}
                  value={b.text}
                  onChange={(e) =>
                    setV((s) => ({
                      ...s,
                      buttons: s.buttons.map((x, j) =>
                        j === i ? { ...x, text: e.target.value } : x,
                      ),
                    }))
                  }
                />
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove button ${i + 1}`}
                  onClick={() =>
                    setV((s) => ({ ...s, buttons: s.buttons.filter((_, j) => j !== i) }))
                  }
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            ))}
            {v.buttons.length < 3 && (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  setV((s) => ({
                    ...s,
                    buttons: [...s.buttons, { type: 'QUICK_REPLY', text: '' }],
                  }))
                }
              >
                <Plus className="size-4" /> Add button
              </Button>
            )}
          </fieldset>
        </div>
        <div className="min-w-0">
          <p className="mb-2 text-sm font-medium">Preview</p>
          <div className="rounded-2xl bg-[#efeae2] p-3 dark:bg-neutral-800">
            <div className="rounded-xl bg-white p-3 text-sm text-neutral-900 shadow-sm dark:bg-emerald-950 dark:text-emerald-50">
              {v.header && <p className="mb-1 font-semibold">{v.header}</p>}
              <p className="whitespace-pre-wrap break-words">
                {v.body.replace(/\{\{(\d+)\}\}/g, (m, i) => v.examples[Number(i) - 1] || m)}
              </p>
              {v.footer && <p className="mt-1 text-xs opacity-60">{v.footer}</p>}
            </div>
            {v.buttons
              .filter((b) => b.text)
              .map((b, i) => (
                <div
                  key={i}
                  className="mt-1 rounded-xl bg-white py-2 text-center text-sm text-sky-600 shadow-sm dark:bg-emerald-950 dark:text-sky-300"
                >
                  {b.text}
                </div>
              ))}
          </div>
        </div>
      </div>
    </Dialog>
  );
}

const COUNTRIES = {
  NG: 'Nigeria',
  US: 'United States',
  GH: 'Ghana',
  KE: 'Kenya',
  ZA: 'South Africa',
  GB: 'United Kingdom',
};

function FeeEstimator() {
  const { workspace } = useWorkspace();
  const [country, setCountry] = useState(
    workspace.country && COUNTRIES[workspace.country] ? workspace.country : 'NG',
  );
  const [category, setCategory] = useState('MARKETING');
  const [count, setCount] = useState(1000);
  const q = useQuery({
    queryKey: ['fees', workspace.id, country, category, count],
    queryFn: () =>
      api.get(
        `/w/${workspace.id}/messaging/fees?country=${country}&category=${category}&count=${Math.max(1, Number(count) || 1)}`,
      ),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>What will it cost?</CardTitle>
        <CardDescription>
          WhatsApp charges per delivered message. Replies within 24 hours of a customer’s message
          are free in most countries (Nigeria charges them since October 2026).
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-4 sm:items-end">
        <Field label="Customers in">
          {(a) => (
            <Select {...a} value={country} onChange={(e) => setCountry(e.target.value)}>
              {Object.entries(COUNTRIES).map(([c, n]) => (
                <option key={c} value={c}>
                  {n}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Template type">
          {(a) => (
            <Select {...a} value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="MARKETING">Marketing</option>
              <option value="UTILITY">Utility</option>
              <option value="AUTHENTICATION">Authentication</option>
              <option value="SERVICE">Service replies (24-hour window)</option>
            </Select>
          )}
        </Field>
        <Field label="Messages">
          {(a) => (
            <Input
              {...a}
              type="number"
              min={1}
              value={count}
              onChange={(e) => setCount(e.target.value)}
            />
          )}
        </Field>
        <div className="rounded-xl bg-muted px-4 py-3" aria-live="polite">
          <p className="text-2xl font-semibold tabular-nums">
            {q.data?.supported
              ? `$${q.data.totalUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
              : '—'}
          </p>
          <p className="text-xs text-muted-foreground">
            {q.data?.supported
              ? `$${q.data.perMessageUsd} each · rates from ${q.data.updatedAt}`
              : 'Estimate'}
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
