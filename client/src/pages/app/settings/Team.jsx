import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Camera, MailPlus, Trash2, UserPlus, Users } from 'lucide-react';
import { api, uploadRaw } from '@/lib/api';
import { formatDate, timeAgo } from '@/lib/utils';
import { useForm } from '@/hooks/useForm';
import { useMe } from '@/hooks/useSession';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Avatar, Badge, EmptyState, ErrorState } from '@/components/ui/misc';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { TableSkeleton } from '@/components/ui/table';

const ROLE_HELP = {
  owner: 'Full access, billing and can delete the workspace',
  admin: 'Manage settings, channels and the team',
  agent: 'Reply in the inbox and manage contacts',
  viewer: 'Read-only access',
};

/**
 * A teammate's photo. Owners and admins can upload or change it; it shows to customers in the
 * website chat when that person replies.
 */
function MemberPhoto({ member, workspace, canEdit }) {
  const qc = useQueryClient();
  const ref = useRef(null);
  const [busy, setBusy] = useState(false);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['members', workspace.id] });
    qc.invalidateQueries({ queryKey: ['me'] });
    qc.invalidateQueries({ queryKey: ['bootstrap'] });
  };
  const upload = async (file) => {
    setBusy(true);
    try {
      await uploadRaw(`/w/${workspace.id}/members/${member.id}/avatar`, file);
      refresh();
      toast.success(`Photo updated for ${member.name}`);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  if (!canEdit) return <Avatar name={member.name} src={member.avatarUrl} />;
  return (
    <>
      <button
        type="button"
        onClick={() => ref.current?.click()}
        disabled={busy}
        className="relative shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={`${member.avatarUrl ? 'Change' : 'Add'} photo for ${member.name}`}
        title="Shown to customers when this person replies in the chat"
      >
        <Avatar name={member.name} src={member.avatarUrl} className={busy ? 'opacity-50' : ''} />
        <span className="absolute -bottom-1 -right-1 grid size-5 place-items-center rounded-full border-2 border-card bg-primary text-primary-foreground">
          <Camera className="size-2.5" />
        </span>
      </button>
      <input
        ref={ref}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="sr-only"
        aria-label={`Photo file for ${member.name}`}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) upload(f);
        }}
      />
    </>
  );
}

function InviteDialog({ open, onClose, workspace }) {
  const qc = useQueryClient();
  const form = useForm(
    { email: '', role: 'agent' },
    (v) => api.post(`/w/${workspace.id}/invitations`, v),
    {
      successMessage: 'Invitation sent',
      onSuccess: () => {
        qc.invalidateQueries({ queryKey: ['invitations', workspace.id] });
        form.setValues({ email: '', role: 'agent' });
        onClose();
      },
    },
  );
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Invite a teammate"
      description="They’ll get an email with a link to join. Invitations expire after 7 days."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="invite-form" loading={form.submitting}>
            Send invitation
          </Button>
        </>
      }
    >
      <form id="invite-form" onSubmit={form.onSubmit} className="space-y-4" noValidate>
        {form.formError && (
          <Alert
            variant={form.formError.code === 'PLAN_LIMIT' ? 'warning' : 'danger'}
            title={form.formError.message}
          />
        )}
        <Field label="Email address" error={form.errors.email}>
          {(a) => (
            <Input
              {...a}
              {...form.bind('email')}
              type="email"
              placeholder="teammate@yourbusiness.com"
              autoFocus
            />
          )}
        </Field>
        <Field label="Role" error={form.errors.role} hint={ROLE_HELP[form.values.role]}>
          {(a) => (
            <Select {...a} {...form.bind('role')}>
              {workspace.role === 'owner' || workspace.role === 'admin' ? (
                <option value="admin">Admin</option>
              ) : null}
              <option value="agent">Agent</option>
              <option value="viewer">Viewer</option>
            </Select>
          )}
        </Field>
      </form>
    </Dialog>
  );
}

export default function Team() {
  const { workspace } = useWorkspace();
  const { data: me } = useMe();
  const qc = useQueryClient();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const members = useQuery({
    queryKey: ['members', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/members`),
  });
  const invites = useQuery({
    queryKey: ['invitations', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/invitations`),
    enabled: canManage,
  });
  const [inviteOpen, setInviteOpen] = useState(false);
  const [removing, setRemoving] = useState(null);
  const [busy, setBusy] = useState(false);

  const changeRole = async (m, role) => {
    try {
      await api.patch(`/w/${workspace.id}/members/${m.id}`, { role });
      toast.success(`${m.name} is now ${role === 'admin' ? 'an' : 'a'} ${role}`);
      qc.invalidateQueries({ queryKey: ['members', workspace.id] });
    } catch (e) {
      toast.error(e.message);
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      await api.del(`/w/${workspace.id}/members/${removing.id}`);
      toast.success(`${removing.name} was removed`);
      qc.invalidateQueries({ queryKey: ['members', workspace.id] });
      setRemoving(null);
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  const revoke = async (inv) => {
    try {
      await api.del(`/w/${workspace.id}/invitations/${inv.id}`);
      toast.success('Invitation revoked');
      qc.invalidateQueries({ queryKey: ['invitations', workspace.id] });
    } catch (e) {
      toast.error(e.message);
    }
  };

  return (
    <>
      <Card>
        <CardHeader className="flex-row items-start justify-between gap-3 sm:flex-row">
          <div>
            <CardTitle>Team members</CardTitle>
            <CardDescription>
              People who can sign in to {workspace.name}.
              {canManage &&
                ' Tap a photo to change it: customers see it when that person replies in the chat.'}
            </CardDescription>
          </div>
          {canManage && (
            <Button onClick={() => setInviteOpen(true)} aria-label="Invite teammate">
              <UserPlus /> <span className="hidden sm:inline">Invite</span>
            </Button>
          )}
        </CardHeader>
        <CardContent className="p-0">
          {members.isLoading ? (
            <TableSkeleton rows={3} cols={3} />
          ) : members.error ? (
            <div className="p-5">
              <ErrorState error={members.error} onRetry={members.refetch} />
            </div>
          ) : (
            <ul className="divide-y divide-border">
              {members.data.members.map((m) => {
                const self = m.id === me?.user?.id;
                const editable =
                  canManage &&
                  !self &&
                  (workspace.role === 'owner' || !['owner', 'admin'].includes(m.role));
                return (
                  <li key={m.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
                    <MemberPhoto
                      member={m}
                      workspace={workspace}
                      canEdit={
                        canManage &&
                        (self || workspace.role === 'owner' || !['owner', 'admin'].includes(m.role))
                      }
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">
                        {m.name} {self && <span className="text-muted-foreground">(you)</span>}
                        {Boolean(m.viaAgency) && (
                          <Badge variant="outline" className="ml-2">
                            Agency
                          </Badge>
                        )}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {m.email} · last active {timeAgo(m.lastLoginAt)}
                      </p>
                    </div>
                    {editable ? (
                      <Select
                        value={m.role}
                        onChange={(e) => changeRole(m, e.target.value)}
                        className="h-8 w-28"
                        aria-label={`Role for ${m.name}`}
                      >
                        {workspace.role === 'owner' && <option value="owner">Owner</option>}
                        {workspace.role === 'owner' && <option value="admin">Admin</option>}
                        <option value="agent">Agent</option>
                        <option value="viewer">Viewer</option>
                      </Select>
                    ) : (
                      <Badge
                        variant={m.role === 'owner' ? 'default' : 'secondary'}
                        className="capitalize"
                      >
                        {m.role}
                      </Badge>
                    )}
                    {(editable || (self && m.role !== 'owner')) && (
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => setRemoving(m)}
                        aria-label={self ? 'Leave workspace' : `Remove ${m.name}`}
                      >
                        <Trash2 />
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      {canManage && (
        <Card>
          <CardHeader>
            <CardTitle>Pending invitations</CardTitle>
          </CardHeader>
          <CardContent>
            {invites.isLoading ? (
              <TableSkeleton rows={2} cols={3} />
            ) : (invites.data?.invitations ?? []).length === 0 ? (
              <EmptyState
                icon={MailPlus}
                title="No pending invitations"
                description="Invite agents to reply to customers, or an admin to help you run things."
                action={
                  <Button variant="outline" onClick={() => setInviteOpen(true)}>
                    Invite a teammate
                  </Button>
                }
              />
            ) : (
              <ul className="divide-y divide-border">
                {invites.data.invitations.map((inv) => (
                  <li key={inv.id} className="flex flex-wrap items-center gap-3 py-3">
                    <span className="grid h-8 w-8 place-items-center rounded-full bg-muted">
                      <Users className="size-4 text-muted-foreground" aria-hidden />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{inv.email}</p>
                      <p className="text-xs text-muted-foreground">
                        Invited by {inv.invitedBy ?? 'a teammate'} · expires{' '}
                        {formatDate(inv.expiresAt)}
                      </p>
                    </div>
                    <Badge variant="secondary" className="capitalize">
                      {inv.role}
                    </Badge>
                    <Button variant="ghost" size="sm" onClick={() => revoke(inv)}>
                      Revoke
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Roles</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-3 sm:grid-cols-2">
            {Object.entries(ROLE_HELP).map(([role, help]) => (
              <div key={role} className="rounded-lg border border-border p-3">
                <dt className="text-sm font-semibold capitalize">{role}</dt>
                <dd className="text-sm text-muted-foreground">{help}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>

      <InviteDialog open={inviteOpen} onClose={() => setInviteOpen(false)} workspace={workspace} />
      <ConfirmDialog
        open={Boolean(removing)}
        onClose={() => setRemoving(null)}
        onConfirm={remove}
        loading={busy}
        destructive
        title={
          removing?.id === me?.user?.id ? 'Leave this workspace?' : `Remove ${removing?.name}?`
        }
        description={
          removing?.id === me?.user?.id
            ? 'You’ll lose access until someone invites you again.'
            : 'They’ll lose access immediately. Their past replies stay in the inbox.'
        }
        confirmLabel={removing?.id === me?.user?.id ? 'Leave' : 'Remove'}
      />
    </>
  );
}
