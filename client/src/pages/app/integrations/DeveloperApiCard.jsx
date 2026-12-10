import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Code2, Copy, ExternalLink, KeyRound, Plus, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Badge, Skeleton } from '@/components/ui/misc';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { copyText } from '../channels/common';

/** Integrations → Developer API (Phase 11): scoped keys for /api/v1, shown once. */
export default function DeveloperApiCard({ workspace }) {
  const qc = useQueryClient();
  const key = ['developer-keys', workspace.id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/developer/keys`),
  });
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: '', scopes: ['contacts:read', 'contacts:write'] });
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState(null);
  const [revoke, setRevoke] = useState(null);

  const create = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      const r = await api.post(`/w/${workspace.id}/developer/keys`, form);
      setSecret(r.secret);
      setCreating(false);
      setForm({ name: '', scopes: ['contacts:read', 'contacts:write'] });
      qc.invalidateQueries({ queryKey: key });
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader className="flex-row items-start gap-4">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
          <Code2 className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <CardTitle>Developer API</CardTitle>
          <CardDescription>
            Let your developer read contacts, conversations, orders and bookings, or push leads in
            from any form. Each key only does what you allow.{' '}
            <a
              className="inline-flex items-center gap-1 underline"
              href="/developers"
              target="_blank"
              rel="noreferrer"
            >
              API docs <ExternalLink className="size-3" />
            </a>
          </CardDescription>
        </div>
        <Button size="sm" onClick={() => setCreating(true)} className="shrink-0">
          <Plus /> Create key
        </Button>
      </CardHeader>
      <CardContent>
        {!q.data ? (
          <Skeleton className="h-16" />
        ) : !q.data.keys.length ? (
          <p className="text-sm text-muted-foreground">No keys yet.</p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {q.data.keys.map((k) => (
              <li key={k.id} className="flex min-w-0 flex-wrap items-center gap-3 p-3">
                <KeyRound className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{k.name}</p>
                  <p className="truncate font-mono text-xs text-muted-foreground">
                    {k.prefix}… · {k.requests} requests
                    {k.lastUsedAt ? ` · used ${timeAgo(k.lastUsedAt)}` : ' · never used'}
                  </p>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {k.scopes.map((s) => (
                      <Badge key={s} variant="secondary">
                        {s}
                      </Badge>
                    ))}
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="shrink-0 text-danger"
                  onClick={() => setRevoke(k)}
                >
                  <Trash2 /> Revoke
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      <Dialog
        open={creating}
        onClose={() => setCreating(false)}
        title="Create an API key"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreating(false)}>
              Cancel
            </Button>
            <Button type="submit" form="api-key-form" loading={busy}>
              Create key
            </Button>
          </>
        }
      >
        <form id="api-key-form" className="space-y-4" onSubmit={create} noValidate>
          <Field
            label="Name"
            hint="Where it’s used, e.g. “Website form” or “Zapier”"
            error={errors.name}
          >
            {(a) => (
              <Input
                {...a}
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              />
            )}
          </Field>
          <fieldset className="min-w-0">
            <legend className="mb-2 text-sm font-medium">What may it do?</legend>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {(q.data?.scopes ?? []).map((s) => (
                <label key={s.key} className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4"
                    checked={form.scopes.includes(s.key)}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        scopes: e.target.checked
                          ? [...f.scopes, s.key]
                          : f.scopes.filter((x) => x !== s.key),
                      }))
                    }
                  />
                  <span className="min-w-0">
                    {s.label}{' '}
                    <span className="block font-mono text-[11px] text-muted-foreground">
                      {s.key}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            {errors.scopes && <p className="mt-1 text-xs text-danger">{errors.scopes}</p>}
          </fieldset>
        </form>
      </Dialog>
      <Dialog
        open={Boolean(secret)}
        onClose={() => setSecret(null)}
        title="Your new API key"
        description="Copy it now and keep it safe: we won’t show it again. Anyone with this key can use the permissions you chose."
        footer={<Button onClick={() => setSecret(null)}>Done</Button>}
      >
        <div className="flex items-center gap-2 rounded-lg bg-muted p-3">
          <code className="min-w-0 flex-1 break-all text-sm">{secret}</code>
          <Button size="sm" variant="outline" onClick={() => copyText(secret)}>
            <Copy className="size-4" /> Copy
          </Button>
        </div>
      </Dialog>
      <ConfirmDialog
        open={Boolean(revoke)}
        onClose={() => setRevoke(null)}
        title={`Revoke “${revoke?.name}”?`}
        description="Apps using this key stop working immediately."
        confirmLabel="Revoke"
        destructive
        onConfirm={async () => {
          await api.del(`/w/${workspace.id}/developer/keys/${revoke.id}`);
          qc.invalidateQueries({ queryKey: key });
          setRevoke(null);
          toast.success('Key revoked');
        }}
      />
    </Card>
  );
}
