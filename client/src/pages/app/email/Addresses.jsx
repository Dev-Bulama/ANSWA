import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AtSign, Pencil, Plus, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Badge, EmptyState } from '@/components/ui/misc';
import { textToHtml } from './common';

const KINDS = {
  shared: [
    'Shared inbox',
    'Everyone on the team can read and reply, like info@ or support@. Also appears in your unified inbox.',
  ],
  personal: ['Personal', 'Only one team member sees it, like ada@.'],
  alias: ['Alias', 'Another name that delivers into an existing address, like hello@ → info@.'],
};

function useMembers() {
  const { workspace } = useWorkspace();
  return useQuery({
    queryKey: ['members', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/members`),
  });
}

function htmlToPlain(html) {
  const div = document.createElement('div');
  div.innerHTML = html ?? '';
  for (const br of div.querySelectorAll('br')) br.replaceWith('\n');
  for (const p of div.querySelectorAll('p')) p.append('\n\n');
  return (div.textContent ?? '').trim();
}

/** Create or edit an address. */
export function AddressDialog({ domain, address, addresses, onClose, forwardOnly = false }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const members = useMembers();
  const editing = Boolean(address);
  const [f, setF] = useState(() => ({
    localPart: address?.localPart ?? '',
    kind: address?.kind ?? 'shared',
    displayName: address?.displayName ?? '',
    userId: address?.user?.id ?? '',
    aliasOf: address?.aliasOf?.id ?? '',
    forwardTo: address?.forwardTo ?? '',
    forwardCopyTo: address?.forwardCopyTo ?? '',
    signature: htmlToPlain(address?.signatureHtml),
    aiMode: address?.aiMode ?? 'off',
    autoReply: address?.autoReply ?? { enabled: false, subject: '', body: '', until: null },
  }));
  const [errors, setErrors] = useState({});
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e?.target ? e.target.value : e }));
  const save = useMutation({
    mutationFn: () => {
      const body = {
        displayName: f.displayName,
        signatureHtml: f.signature.trim() ? textToHtml(f.signature) : '',
        aiMode: f.aiMode,
        forwardCopyTo: f.forwardCopyTo,
        autoReply: { ...f.autoReply, until: f.autoReply.until || null },
        ...(forwardOnly ? { forwardTo: f.forwardTo } : {}),
        ...(f.kind === 'personal' ? { userId: f.userId } : {}),
        ...(f.kind === 'alias' ? { aliasOf: f.aliasOf } : {}),
      };
      return editing
        ? api.patch(`/w/${workspace.id}/email/addresses/${address.id}`, body)
        : api.post(`/w/${workspace.id}/email/domains/${domain.id}/addresses`, {
            ...body,
            localPart: f.localPart,
            kind: f.kind,
          });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['email', workspace.id] });
      toast.success(editing ? 'Address saved' : 'Address created');
      onClose();
    },
    onError: (e) => {
      setErrors(e.fields ?? {});
      if (!Object.keys(e.fields ?? {}).length) toast.error(e.message);
    },
  });
  const targets = (addresses ?? []).filter((a) => a.kind !== 'alias' && a.id !== address?.id);
  return (
    <Dialog
      open
      size="lg"
      onClose={onClose}
      title={editing ? address.address : `New address on ${domain.domain}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} loading={save.isPending}>
            {editing ? 'Save' : 'Create address'}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {!editing && (
          <>
            <Field
              label="Address"
              error={errors.localPart}
              hint="Letters, numbers, dots and dashes"
            >
              {(p) => (
                <div className="flex min-w-0 items-center gap-2">
                  <Input
                    {...p}
                    autoFocus
                    value={f.localPart}
                    onChange={set('localPart')}
                    placeholder="info"
                    className="min-w-0 flex-1"
                  />
                  <span className="shrink-0 text-sm text-muted-foreground">@{domain.domain}</span>
                </div>
              )}
            </Field>
            {!forwardOnly && (
              <fieldset className="min-w-0 space-y-2">
                <legend className="mb-1 text-sm font-medium">Type</legend>
                {Object.entries(KINDS).map(([k, [label, hint]]) => (
                  <label
                    key={k}
                    className="flex cursor-pointer gap-3 rounded-lg border border-border p-3 has-[:checked]:border-primary has-[:checked]:bg-primary/5"
                  >
                    <input
                      type="radio"
                      name="kind"
                      value={k}
                      checked={f.kind === k}
                      onChange={set('kind')}
                      className="mt-1"
                    />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium">{label}</span>
                      <span className="block text-xs text-muted-foreground">{hint}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
          </>
        )}
        {f.kind === 'personal' && (
          <Field label="Belongs to" error={errors.userId}>
            {(p) => (
              <Select
                {...p}
                value={f.userId}
                onChange={set('userId')}
                disabled={editing && !members.data}
              >
                <option value="">Choose a team member</option>
                {(members.data?.members ?? []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.email})
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        {f.kind === 'alias' && (
          <Field label="Delivers to" error={errors.aliasOf}>
            {(p) => (
              <Select {...p} value={f.aliasOf} onChange={set('aliasOf')}>
                <option value="">Choose an address</option>
                {targets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.address}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        {forwardOnly && (
          <Field
            label="Forward to"
            error={errors.forwardTo}
            hint="Your existing inbox, like you@gmail.com"
          >
            {(p) => (
              <Input
                {...p}
                type="email"
                value={f.forwardTo}
                onChange={set('forwardTo')}
                placeholder="you@gmail.com"
              />
            )}
          </Field>
        )}
        {f.kind !== 'alias' && !forwardOnly && (
          <>
            <Field
              label="Sender name"
              optional
              hint="Shown to people you email, like “Iya Bisi’s Kitchen”"
            >
              {(p) => (
                <Input {...p} value={f.displayName} onChange={set('displayName')} maxLength={120} />
              )}
            </Field>
            <Field label="Signature" optional>
              {(p) => (
                <Textarea
                  {...p}
                  rows={3}
                  value={f.signature}
                  onChange={set('signature')}
                  placeholder={'Ada Obi\nSales, 0803 555 0123'}
                />
              )}
            </Field>
            {f.kind === 'shared' && (
              <Field
                label="AI replies"
                hint="Uses your knowledge base. “Send when sure” only sends answers it can back up; others wait for you."
              >
                {(p) => (
                  <Select {...p} value={f.aiMode} onChange={set('aiMode')}>
                    <option value="off">Off</option>
                    <option value="approve">Draft replies for me to approve</option>
                    <option value="auto">Send when sure, otherwise draft</option>
                  </Select>
                )}
              </Field>
            )}
            <div className="space-y-3 rounded-lg border border-border p-3">
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm font-medium" id="ar-label">
                  Auto-reply (out of office)
                </span>
                <Switch
                  label="Auto-reply"
                  checked={f.autoReply.enabled}
                  onChange={(v) =>
                    setF((x) => ({ ...x, autoReply: { ...x.autoReply, enabled: v } }))
                  }
                />
              </div>
              {f.autoReply.enabled && (
                <>
                  <Field label="Subject" optional>
                    {(p) => (
                      <Input
                        {...p}
                        value={f.autoReply.subject}
                        placeholder="Thanks for your email"
                        onChange={(e) =>
                          setF((x) => ({
                            ...x,
                            autoReply: { ...x.autoReply, subject: e.target.value },
                          }))
                        }
                      />
                    )}
                  </Field>
                  <Field label="Message">
                    {(p) => (
                      <Textarea
                        {...p}
                        rows={3}
                        value={f.autoReply.body}
                        onChange={(e) =>
                          setF((x) => ({
                            ...x,
                            autoReply: { ...x.autoReply, body: e.target.value },
                          }))
                        }
                      />
                    )}
                  </Field>
                  <Field label="Until" optional hint="Leave empty to keep it on">
                    {(p) => (
                      <Input
                        {...p}
                        type="date"
                        value={f.autoReply.until ? String(f.autoReply.until).slice(0, 10) : ''}
                        onChange={(e) =>
                          setF((x) => ({
                            ...x,
                            autoReply: {
                              ...x.autoReply,
                              until: e.target.value
                                ? new Date(`${e.target.value}T23:59:00`).toISOString()
                                : null,
                            },
                          }))
                        }
                      />
                    )}
                  </Field>
                  <p className="text-xs text-muted-foreground">
                    Each sender gets it at most once every few days. Mailing lists and no-reply
                    senders never get it.
                  </p>
                </>
              )}
            </div>
            <Field
              label="Also send a copy to"
              optional
              error={errors.forwardCopyTo}
              hint="Every email to this address is also forwarded there"
            >
              {(p) => (
                <Input
                  {...p}
                  type="email"
                  value={f.forwardCopyTo}
                  onChange={set('forwardCopyTo')}
                  placeholder="you@gmail.com"
                />
              )}
            </Field>
          </>
        )}
      </form>
    </Dialog>
  );
}

/** The address list for one domain, with add / edit / delete. */
export function AddressList({ domain, addresses, canManage }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(null);
  const [removing, setRemoving] = useState(null);
  const mine = addresses.filter((a) => a.domainId === domain.id);
  const del = useMutation({
    mutationFn: (a) => api.del(`/w/${workspace.id}/email/addresses/${a.id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['email', workspace.id] });
      toast.success('Address deleted');
      setRemoving(null);
    },
    onError: (e) => toast.error(e.message),
  });
  const forwardOnly = domain.option === 'forward';
  return (
    <div className="space-y-3">
      {!mine.length ? (
        <EmptyState
          icon={AtSign}
          title="No addresses yet"
          description={
            forwardOnly
              ? 'Add an address and where it should forward to.'
              : 'Start with info@ or hello@. You can add personal addresses for your team too.'
          }
          action={
            canManage && (
              <Button onClick={() => setEditing('new')}>
                <Plus /> Add address
              </Button>
            )
          }
        />
      ) : (
        <>
          <ul className="divide-y divide-border rounded-xl border border-border">
            {mine.map((a) => (
              <li key={a.id} className="flex min-w-0 flex-wrap items-center gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{a.address}</p>
                  <p className="flex flex-wrap gap-1 text-xs text-muted-foreground">
                    <Badge variant="secondary">{KINDS[a.kind][0]}</Badge>
                    {a.isDefault && <Badge variant="default">Catch-all & default</Badge>}
                    {a.user && <span>{a.user.name}</span>}
                    {a.aliasOf && <span>→ {a.aliasOf.address}</span>}
                    {a.forwardTo && <span>→ {a.forwardTo}</span>}
                    {a.aiMode !== 'off' && (
                      <Badge variant="default">
                        AI {a.aiMode === 'auto' ? 'replies' : 'drafts'}
                      </Badge>
                    )}
                    {a.autoReply?.enabled && <Badge variant="warning">Auto-reply on</Badge>}
                  </p>
                </div>
                {canManage && (
                  <div className="flex shrink-0 gap-1">
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Edit ${a.address}`}
                      onClick={() => setEditing(a)}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Delete ${a.address}`}
                      onClick={() => setRemoving(a)}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
          {canManage && (
            <Button variant="outline" onClick={() => setEditing('new')}>
              <Plus /> Add address
            </Button>
          )}
        </>
      )}
      {editing && (
        <AddressDialog
          domain={domain}
          address={editing === 'new' ? null : editing}
          addresses={mine}
          forwardOnly={forwardOnly}
          onClose={() => setEditing(null)}
        />
      )}
      {removing && (
        <ConfirmDialog
          open
          title={`Delete ${removing.address}?`}
          description="Email sent to it will bounce. Past emails stay readable. Aliases pointing to it are deleted too."
          confirmLabel="Delete address"
          destructive
          loading={del.isPending}
          onConfirm={() => del.mutate(removing)}
          onClose={() => setRemoving(null)}
        />
      )}
    </div>
  );
}
