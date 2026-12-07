import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ExternalLink, Pencil, Plus, Radio, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field, Input, Switch, Textarea } from '@/components/ui/form';
import { Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { CopyButton } from '@/pages/app/channels/common';
import { MonitorState, ToolkitTabs } from './common';

const slugify = (s) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

function PageDialog({ page, monitors, onClose }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [f, setF] = useState(() => ({
    title: page?.title ?? `${workspace.name} status`,
    slug: page?.slug ?? slugify(workspace.name),
    description: page?.description ?? '',
    monitorIds:
      page?.monitors.map((m) => m.id) ??
      monitors.filter((m) => m.type !== 'domain').map((m) => m.id),
    color: page?.color ?? '#16a34a',
    logoUrl: page?.logoUrl ?? '',
    enabled: page?.enabled ?? true,
  }));
  const [errors, setErrors] = useState({});
  const set = (patch) => setF((x) => ({ ...x, ...patch }));
  const save = useMutation({
    mutationFn: () => {
      const body = { ...f, description: f.description || null, logoUrl: f.logoUrl || null };
      return page
        ? api.patch(`/w/${workspace.id}/toolkit/status-pages/${page.id}`, body)
        : api.post(`/w/${workspace.id}/toolkit/status-pages`, body);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['toolkit-pages', workspace.id] });
      toast.success('Status page saved');
      onClose();
    },
    onError: (e) => setErrors({ ...e.fields, form: e.message }),
  });
  const origin = window.location.origin;
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={page ? 'Edit status page' : 'New status page'}
      description="A public page your customers can check when something seems wrong."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {errors.form && (
          <p className="text-sm text-danger" role="alert">
            {errors.form}
          </p>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Title" error={errors.title}>
            {(p) => (
              <Input {...p} value={f.title} onChange={(e) => set({ title: e.target.value })} />
            )}
          </Field>
          <Field label="Public link" error={errors.slug} hint={`${origin}/status/${f.slug || '…'}`}>
            {(p) => (
              <Input
                {...p}
                value={f.slug}
                onChange={(e) => set({ slug: slugify(e.target.value) })}
              />
            )}
          </Field>
        </div>
        <Field label="Message at the top" optional error={errors.description}>
          {(p) => (
            <Textarea
              {...p}
              rows={2}
              value={f.description}
              onChange={(e) => set({ description: e.target.value })}
              placeholder="Live status of our website and online shop."
            />
          )}
        </Field>
        <fieldset className="min-w-0 space-y-2">
          <legend className="mb-2 text-sm font-medium">Show these monitors</legend>
          {monitors.length ? (
            monitors.map((m) => (
              <label
                key={m.id}
                className="flex min-w-0 cursor-pointer items-center gap-3 rounded-md border border-border px-3 py-2"
              >
                <input
                  type="checkbox"
                  checked={f.monitorIds.includes(m.id)}
                  onChange={(e) =>
                    set({
                      monitorIds: e.target.checked
                        ? [...f.monitorIds, m.id]
                        : f.monitorIds.filter((x) => x !== m.id),
                    })
                  }
                />
                <span className="min-w-0 flex-1 truncate text-sm">
                  {m.name} <span className="text-muted-foreground">· {m.site?.domain}</span>
                </span>
              </label>
            ))
          ) : (
            <p className="text-sm text-muted-foreground">Add a monitor first.</p>
          )}
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Accent colour" error={errors.color}>
            {(p) => (
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  aria-label="Pick accent colour"
                  value={f.color}
                  onChange={(e) => set({ color: e.target.value })}
                  className="h-9 w-12 shrink-0 cursor-pointer rounded border border-input"
                />
                <Input {...p} value={f.color} onChange={(e) => set({ color: e.target.value })} />
              </div>
            )}
          </Field>
          <Field
            label="Logo image link"
            optional
            error={errors.logoUrl}
            hint="An https:// image link."
          >
            {(p) => (
              <Input
                {...p}
                type="url"
                value={f.logoUrl}
                onChange={(e) => set({ logoUrl: e.target.value })}
              />
            )}
          </Field>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-sm font-medium">Page is public</span>
          <Switch
            label="Page is public"
            checked={f.enabled}
            onChange={(v) => set({ enabled: v })}
          />
        </div>
      </div>
    </Dialog>
  );
}

export default function StatusPages() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(null);
  const [removing, setRemoving] = useState(null);
  const q = useQuery({
    queryKey: ['toolkit-pages', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/toolkit/status-pages`),
  });
  const monitors = useQuery({
    queryKey: ['toolkit-monitors', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/toolkit/monitors`),
  });
  const remove = useMutation({
    mutationFn: (id) => api.del(`/w/${workspace.id}/toolkit/status-pages/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['toolkit-pages', workspace.id] });
      setRemoving(null);
    },
  });
  const ms = monitors.data?.monitors ?? [];
  const origin = window.location.origin;
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Website Toolkit"
        description="Find and fix SEO problems, know the moment your website goes down, and check it’s safe."
        actions={
          <Button onClick={() => setEditing('new')} disabled={!ms.length}>
            <Plus className="size-4" /> New status page
          </Button>
        }
      />
      <ToolkitTabs />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !q.data ? (
        <Skeleton className="h-48" />
      ) : !q.data.pages.length ? (
        <EmptyState
          icon={Radio}
          title="Show customers you’re up"
          description={
            ms.length
              ? 'A public status page with live uptime for the monitors you choose.'
              : 'Add a monitor first, then publish a status page for it.'
          }
          action={
            ms.length ? (
              <Button onClick={() => setEditing('new')}>
                <Plus className="size-4" /> New status page
              </Button>
            ) : null
          }
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {q.data.pages.map((p) => {
            const url = `${origin}/status/${p.slug}`;
            return (
              <Card key={p.id} className="min-w-0 space-y-3 p-5">
                <div className="flex min-w-0 items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{p.title}</p>
                    <a
                      href={url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex max-w-full items-center gap-1 text-sm text-primary hover:underline"
                    >
                      <span className="truncate">{url.replace(/^https?:\/\//, '')}</span>
                      <ExternalLink className="size-3.5 shrink-0" aria-hidden />
                    </a>
                  </div>
                  {!p.enabled && <Badge variant="secondary">Hidden</Badge>}
                </div>
                <ul className="space-y-1">
                  {p.monitors.map((m) => (
                    <li key={m.id} className="flex min-w-0 items-center gap-2 text-sm">
                      <span className="min-w-0 flex-1 truncate">{m.name}</span>
                      <MonitorState state={m.state} />
                    </li>
                  ))}
                  {!p.monitors.length && (
                    <li className="text-sm text-muted-foreground">No monitors chosen.</li>
                  )}
                </ul>
                <div className="flex flex-wrap gap-2">
                  <CopyButton text={url} label="Copy link" />
                  <Button variant="outline" size="sm" onClick={() => setEditing(p)}>
                    <Pencil className="size-4" /> Edit
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Delete ${p.title}`}
                    onClick={() => setRemoving(p)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}
      {editing && (
        <PageDialog
          page={editing === 'new' ? null : editing}
          monitors={ms}
          onClose={() => setEditing(null)}
        />
      )}
      <ConfirmDialog
        open={Boolean(removing)}
        onClose={() => setRemoving(null)}
        title={`Delete ${removing?.title}?`}
        description="The public link stops working."
        confirmLabel="Delete page"
        destructive
        loading={remove.isPending}
        onConfirm={() => remove.mutate(removing.id)}
      />
    </div>
  );
}
