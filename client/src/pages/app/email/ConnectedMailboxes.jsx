import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Inbox, Plug, RefreshCw, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/misc';
import { timeAgo } from '@/lib/utils';

/**
 * D-104: use the mailboxes of a mailbox-provider domain (Hostinger, Zoho, Titan…) here too.
 * We log in to the mailbox: sending goes through its SMTP server, new mail is picked up over IMAP.
 */
export function ConnectedMailboxes({
  d,
  addresses,
  provider,
  title = 'Send and receive here too',
}) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(null); // null | {} (new) | address
  const [removing, setRemoving] = useState(null);
  const name = provider?.label ?? 'your mailbox provider';
  const connected = addresses.filter((a) => a.mailbox);
  const check = useMutation({
    mutationFn: (a) => api.post(`/w/${workspace.id}/email/addresses/${a.id}/mailbox/check`),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['email', workspace.id] });
      if (r.error) toast.error(r.error, { duration: 12000 });
      else
        toast.success(
          r.received
            ? `${r.received} new email${r.received === 1 ? '' : 's'} brought in. See Business Email and the Inbox.`
            : 'Connected. No new mail since the last check.',
        );
    },
    onError: (e) => toast.error(e.message),
  });
  const del = useMutation({
    mutationFn: (a) => api.del(`/w/${workspace.id}/email/addresses/${a.id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['email', workspace.id] });
      toast.success('Disconnected. The mailbox itself is untouched.');
      setRemoving(null);
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <Card className="space-y-3 border-primary/40 p-4">
      <div className="flex flex-wrap items-start gap-3">
        <Inbox className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold">{title}</h3>
          <p className="text-sm text-muted-foreground">
            Connect a {d.domain} mailbox with its password. Its new emails arrive in this inbox
            (with AI replies and the Growth Agent), and what you send here goes out through {name},
            so it also shows in its Sent folder. Nothing changes in your DNS.
          </p>
        </div>
      </div>
      {connected.length > 0 && (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {connected.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2 p-3 text-sm">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{a.address}</p>
                <p className="text-xs text-muted-foreground">
                  {a.mailbox.status === 'error'
                    ? a.mailbox.lastError
                    : a.mailbox.lastPolledAt
                      ? `Checked for new mail ${timeAgo(a.mailbox.lastPolledAt)}`
                      : 'Checks for new mail every minute'}
                </p>
              </div>
              {a.aiMode !== 'off' && (
                <Badge variant="secondary">AI {a.aiMode === 'auto' ? 'replies' : 'drafts'}</Badge>
              )}
              <Badge variant={a.mailbox.status === 'error' ? 'danger' : 'success'}>
                {a.mailbox.status === 'error' ? 'Needs attention' : 'Connected'}
              </Badge>
              <Button
                size="sm"
                variant="outline"
                disabled={check.isPending}
                onClick={() => check.mutate(a)}
              >
                <RefreshCw
                  className={`size-4 ${check.isPending && check.variables?.id === a.id ? 'animate-spin' : ''}`}
                  aria-hidden
                />{' '}
                Check now
              </Button>
              <Button size="sm" variant="outline" onClick={() => setEditing(a)}>
                {a.mailbox.status === 'error' ? 'Fix' : 'Edit'}
              </Button>
              <Button
                size="icon"
                variant="ghost"
                aria-label={`Disconnect ${a.address}`}
                onClick={() => setRemoving(a)}
              >
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Button size="sm" onClick={() => setEditing({})}>
        <Plug /> {connected.length ? 'Connect another mailbox' : 'Connect a mailbox'}
      </Button>
      {editing && (
        <ConnectDialog
          d={d}
          provider={provider}
          address={editing.id ? editing : null}
          onClose={() => setEditing(null)}
        />
      )}
      <ConfirmDialog
        open={Boolean(removing)}
        onClose={() => setRemoving(null)}
        title={`Disconnect ${removing?.address}?`}
        description={`We stop reading and sending from it here. The mailbox and its emails stay at ${name}.`}
        confirmLabel="Disconnect"
        destructive
        loading={del.isPending}
        onConfirm={() => del.mutate(removing)}
      />
    </Card>
  );
}

function ConnectDialog({ d, provider, address, onClose }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  // Some presets depend on the domain (cPanel: mail.<domain>), so the domain's own come first.
  const preset = d.mailboxServers ?? provider?.servers ?? {};
  const m = address?.mailbox;
  const [v, setV] = useState({
    localPart: address?.localPart ?? '',
    password: '',
    displayName: address?.displayName ?? '',
    username: m?.username ?? '',
    smtpHost: m?.smtpHost ?? preset.smtpHost ?? '',
    smtpPort: m?.smtpPort ?? preset.smtpPort ?? 465,
    imapHost: m?.imapHost ?? preset.imapHost ?? '',
    imapPort: m?.imapPort ?? preset.imapPort ?? 993,
    aiMode: address?.aiMode ?? 'off',
  });
  const set = (k) => (e) => setV((x) => ({ ...x, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/email/domains/${d.id}/mailboxes`, {
        ...v,
        username: v.username || undefined,
        displayName: v.displayName || undefined,
      }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['email', workspace.id] });
      toast.success(`${r.address.address} is connected`);
      onClose();
    },
  });
  const fields = save.error?.fields ?? {};
  return (
    <Dialog
      open
      onClose={onClose}
      title={address ? `Update ${address.address}` : `Connect a ${d.domain} mailbox`}
      description="We log in to check it works, then store the password encrypted. Nothing changes in the mailbox."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} loading={save.isPending}>
            {address ? 'Save' : 'Connect'}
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
        {save.error && (
          <Alert variant="danger" title="Couldn’t connect">
            {save.error.message}
          </Alert>
        )}
        <Field label="Email address" error={fields.localPart}>
          {(f) => (
            <div className="flex min-w-0 items-center gap-2">
              <Input
                {...f}
                className="min-w-0 flex-1"
                value={v.localPart}
                onChange={set('localPart')}
                placeholder="info"
                disabled={Boolean(address)}
                autoComplete="off"
              />
              <span className="shrink-0 text-sm text-muted-foreground">@{d.domain}</span>
            </div>
          )}
        </Field>
        <Field
          label="Mailbox password"
          error={fields.password}
          hint={
            address
              ? 'Leave empty to keep the saved password.'
              : (preset.passwordHelp ?? 'The password you use to sign in to this mailbox.')
          }
        >
          {(f) => (
            <Input
              {...f}
              type="password"
              value={v.password}
              onChange={set('password')}
              autoComplete="new-password"
            />
          )}
        </Field>
        <Field label="Name people see" optional hint="E.g. “Support team”.">
          {(f) => <Input {...f} value={v.displayName} onChange={set('displayName')} />}
        </Field>
        <Field
          label="AI replies"
          hint="AI answers from your knowledge base (Bots & Training). When it isn’t sure, the reply waits under Needs approval in your mail. It never answers newsletters or no-reply senders."
        >
          {(f) => (
            <Select {...f} value={v.aiMode} onChange={set('aiMode')}>
              <option value="off">Off</option>
              <option value="approve">Draft a reply for me to approve</option>
              <option value="auto">
                Reply automatically when the knowledge base has the answer
              </option>
            </Select>
          )}
        </Field>
        <details className="rounded-lg border border-border p-3 text-sm" open={!preset.smtpHost}>
          <summary className="cursor-pointer font-medium">Server settings</summary>
          <p className="mt-2 text-xs text-muted-foreground">
            {preset.smtpHost
              ? `Filled in for ${provider?.label ?? 'your provider'}. Change them only if your provider tells you to.`
              : 'Find these in your mail provider’s help pages (“IMAP and SMTP settings”).'}
          </p>
          <div className="mt-3 grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_6rem]">
            <Field label="Sending server (SMTP)" error={fields.smtpHost}>
              {(f) => <Input {...f} value={v.smtpHost} onChange={set('smtpHost')} />}
            </Field>
            <Field label="Port">
              {(f) => (
                <Input {...f} inputMode="numeric" value={v.smtpPort} onChange={set('smtpPort')} />
              )}
            </Field>
            <Field label="Receiving server (IMAP)" error={fields.imapHost}>
              {(f) => <Input {...f} value={v.imapHost} onChange={set('imapHost')} />}
            </Field>
            <Field label="Port">
              {(f) => (
                <Input {...f} inputMode="numeric" value={v.imapPort} onChange={set('imapPort')} />
              )}
            </Field>
          </div>
          <Field
            className="mt-3"
            label="Username"
            optional
            hint="Usually the full email address (the default)."
          >
            {(f) => <Input {...f} value={v.username} onChange={set('username')} />}
          </Field>
        </details>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
