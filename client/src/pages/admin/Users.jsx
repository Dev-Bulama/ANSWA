import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AlertTriangle,
  Ban,
  Eye,
  MailCheck,
  Search,
  ShieldCheck,
  Trash2,
  Users as UsersIcon,
} from 'lucide-react';
import { api } from '@/lib/api';
import { describeUserAgent, formatDate, timeAgo } from '@/lib/utils';
import { useAdminList } from '@/hooks/useAdminList';
import { Card } from '@/components/ui/card';
import { Field, Input, Textarea } from '@/components/ui/form';
import { Button } from '@/components/ui/button';
import { Avatar, Badge, EmptyState, ErrorState, PageHeader } from '@/components/ui/misc';
import { Pagination, Table, TableSkeleton, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Tabs } from '@/components/ui/tabs';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';

const STATUS_VARIANT = { active: 'success', suspended: 'warning', banned: 'danger' };

function UserDetail({ id, onClose }) {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ['admin-user', id],
    queryFn: () => api.get(`/admin/users/${id}`),
    enabled: Boolean(id),
  });
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const setStatus = async (status) => {
    setBusy(true);
    try {
      await api.patch(`/admin/users/${id}`, {
        status,
        ...(status === 'active' ? {} : { reason: reason.trim() || null }),
      });
      setReason('');
      toast.success(`User ${status === 'active' ? 'reactivated' : status}`);
      qc.invalidateQueries({ queryKey: ['admin-user', id] });
      qc.invalidateQueries({ queryKey: ['/admin/users'] });
      setConfirm(null);
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  const verifyEmail = async () => {
    setBusy(true);
    try {
      await api.post(`/admin/users/${id}/verify-email`);
      toast.success('Email marked as confirmed');
      qc.invalidateQueries({ queryKey: ['admin-user', id] });
      qc.invalidateQueries({ queryKey: ['/admin/users'] });
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  const [blocking, setBlocking] = useState(false);
  const block = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/admin/users/${id}/block`, { reason: reason.trim() || null });
      toast.success(
        r.added.length
          ? `Blocked. Added to the sign-up blocklist: ${r.added.map((l) => l.split('#')[0].trim()).join(', ')}`
          : 'Blocked',
      );
      setReason('');
      setBlocking(false);
      qc.invalidateQueries({ queryKey: ['admin-user', id] });
      qc.invalidateQueries({ queryKey: ['/admin/users'] });
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  // D-224: delete completely.
  const [erasing, setErasing] = useState(false);
  const [typed, setTyped] = useState('');
  const preview = useQuery({
    queryKey: ['admin-user-erase', id],
    queryFn: () => api.get(`/admin/users/${id}/erase`),
    enabled: erasing,
  });
  const erase = async () => {
    setBusy(true);
    try {
      const r = await api.delete(`/admin/users/${id}`, { confirm: typed });
      toast.success(
        r.workspaces
          ? `Deleted, with ${r.workspaces} business${r.workspaces === 1 ? '' : 'es'}`
          : 'Deleted',
      );
      setErasing(false);
      setTyped('');
      qc.invalidateQueries({ queryKey: ['/admin/users'] });
      onClose();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  const impersonate = async () => {
    setBusy(true);
    try {
      await api.post(`/admin/users/${id}/impersonate`);
      // Identity changed: reload so no admin data or queries survive in memory.
      qc.clear();
      window.location.assign('/app');
    } catch (e) {
      toast.error(e.message);
      setBusy(false);
    }
  };
  const u = data?.user;
  return (
    <Dialog
      open={Boolean(id)}
      onClose={onClose}
      title={u?.name ?? 'User'}
      description={u?.email}
      size="lg"
    >
      {isLoading || !u ? (
        <TableSkeleton rows={4} cols={2} />
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap gap-2">
            <Badge variant={STATUS_VARIANT[u.status]} className="capitalize">
              {u.status}
            </Badge>
            {u.status !== 'active' && u.suspensionReason && (
              <span className="text-sm text-muted-foreground">Reason: {u.suspensionReason}</span>
            )}
            {u.platformRole && <Badge className="capitalize">Staff: {u.platformRole}</Badge>}
            <Badge variant={u.emailVerified ? 'success' : 'secondary'}>
              {u.emailVerified ? 'Email verified' : 'Email unverified'}
            </Badge>
            <Badge variant={u.twoFactorEnabled ? 'success' : 'secondary'}>
              {u.twoFactorEnabled ? '2FA on' : '2FA off'}
            </Badge>
          </div>
          {u.risk?.length > 0 && (
            <div className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
              <p className="mb-1 flex items-center gap-1.5 font-medium">
                <AlertTriangle className="size-4 text-warning" aria-hidden /> Warning signs
              </p>
              <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
                {u.risk.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
              {u.signupIp && (
                <p className="mt-1 text-xs text-muted-foreground">Signed up from {u.signupIp}</p>
              )}
            </div>
          )}
          {u.deletion && (
            <p className="rounded-lg border border-border bg-muted/40 p-3 text-sm">
              Not set up yet: reminders are being sent, and the account is deleted automatically on{' '}
              <b>{formatDate(u.deletion.deleteOn)}</b> unless they set it up.
            </p>
          )}
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div>
              <dt className="text-muted-foreground">Joined</dt>
              <dd>{formatDate(u.createdAt)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Last sign-in</dt>
              <dd>{timeAgo(u.lastLoginAt)}</dd>
            </div>
          </dl>
          <div>
            <h3 className="mb-2 text-sm font-semibold">Workspaces</h3>
            {data.memberships.length === 0 ? (
              <p className="text-sm text-muted-foreground">No workspaces.</p>
            ) : (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {data.memberships.map((m) => (
                  <li
                    key={m.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-sm"
                  >
                    <span className="truncate">{m.name}</span>
                    <Badge variant="secondary" className="capitalize">
                      {m.role}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h3 className="mb-2 text-sm font-semibold">Recent sign-ins</h3>
            <ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-lg border border-border text-sm">
              {data.logins.map((l, i) => (
                <li key={i} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span className="truncate">
                    {describeUserAgent(l.userAgent)} · {l.ip}
                  </span>
                  <span className={l.success ? 'text-muted-foreground' : 'text-danger'}>
                    {l.success ? timeAgo(l.at) : `Failed ${timeAgo(l.at)}`}
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <div className="flex flex-wrap gap-2 border-t border-border pt-4">
            {!u.platformRole && u.status === 'active' && (
              <Button variant="outline" onClick={impersonate} loading={busy}>
                <Eye /> Impersonate
              </Button>
            )}
            {u.status === 'active' ? (
              <Button variant="destructive" onClick={() => setConfirm('suspended')}>
                Suspend
              </Button>
            ) : (
              <Button onClick={() => setStatus('active')} loading={busy}>
                Reactivate
              </Button>
            )}
            {!u.emailVerified && (
              <Button variant="outline" onClick={verifyEmail} loading={busy}>
                <MailCheck /> Mark email confirmed
              </Button>
            )}
            {!u.platformRole && u.status !== 'banned' && (
              <Button variant="destructive" onClick={() => setBlocking(true)}>
                <Ban /> Block fraud
              </Button>
            )}
            {!u.platformRole && (
              <Button variant="destructive" onClick={() => setErasing(true)}>
                <Trash2 /> Delete completely
              </Button>
            )}
          </div>
        </div>
      )}
      <ConfirmDialog
        open={confirm === 'suspended'}
        onClose={() => setConfirm(null)}
        onConfirm={() => setStatus('suspended')}
        loading={busy}
        destructive
        title={`Suspend ${u?.name}?`}
        description="They’ll be signed out everywhere and can’t sign in until reactivated. This is logged."
        confirmLabel="Suspend"
      >
        <Field
          label="Reason shown to them"
          optional
          hint="They see this when they try to sign in, with your support email."
        >
          <Textarea
            rows={3}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Unpaid invoice, or messages reported as spam"
          />
        </Field>
      </ConfirmDialog>
      <ConfirmDialog
        open={blocking}
        onClose={() => setBlocking(false)}
        onConfirm={block}
        loading={busy}
        destructive
        title={`Block ${u?.name}?`}
        description="Bans the account, pauses their business, signs them out, and adds their email (with numbered variants), sign-up IP and business phone to the sign-up blocklist so they can’t come back."
        confirmLabel="Block"
      >
        <Field label="Reason shown to them" optional>
          <Textarea
            rows={2}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Fraud reports"
          />
        </Field>
      </ConfirmDialog>
      <ConfirmDialog
        open={erasing}
        onClose={() => {
          setErasing(false);
          setTyped('');
        }}
        onConfirm={erase}
        loading={busy}
        destructive
        confirmDisabled={typed.trim().toLowerCase() !== String(u?.email).toLowerCase()}
        title={`Delete ${u?.name} completely?`}
        description="This can’t be undone. The account, and every business they alone own with its chats, contacts, products, orders, files and connections, are deleted for good. They can sign up again with the same email."
        confirmLabel="Delete for good"
      >
        <div className="space-y-3 text-sm">
          {preview.data?.remove?.length > 0 && (
            <div>
              <p className="font-medium">Businesses deleted with them</p>
              <ul className="list-disc pl-5 text-muted-foreground">
                {preview.data.remove.map((w) => (
                  <li key={w.id}>{w.name}</li>
                ))}
              </ul>
            </div>
          )}
          {preview.data?.leave?.length > 0 && (
            <div>
              <p className="font-medium">Kept (someone else also owns or runs them)</p>
              <ul className="list-disc pl-5 text-muted-foreground">
                {preview.data.leave.map((w) => (
                  <li key={w.id}>{w.name}</li>
                ))}
              </ul>
            </div>
          )}
          <Field label={`Type ${u?.email} to confirm`}>
            {(a) => (
              <Input
                {...a}
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                autoComplete="off"
              />
            )}
          </Field>
        </div>
      </ConfirmDialog>
    </Dialog>
  );
}

export default function AdminUsers() {
  const list = useAdminList('/admin/users');
  const { id } = useParams();
  const navigate = useNavigate();
  return (
    <div>
      <PageHeader title="Users" description="Everyone with an account, including platform staff." />
      <Card>
        <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
          <Tabs
            className="border-0"
            value={list.status}
            onChange={list.setStatus}
            tabs={[
              { value: '', label: 'All' },
              { value: 'active', label: 'Active' },
              { value: 'suspended', label: 'Suspended' },
              { value: 'staff', label: 'Staff' },
            ]}
          />
          <div className="relative sm:w-72">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              value={list.q}
              onChange={(e) => list.setQ(e.target.value)}
              placeholder="Search name or email"
              className="pl-9"
              aria-label="Search users"
            />
          </div>
        </div>
        {list.error ? (
          <div className="p-4">
            <ErrorState error={list.error} onRetry={list.refetch} />
          </div>
        ) : list.isLoading ? (
          <TableSkeleton />
        ) : list.data.rows.length === 0 ? (
          <div className="p-4">
            <EmptyState
              icon={UsersIcon}
              title="No users found"
              description="Try a different search."
            />
          </div>
        ) : (
          <>
            <Table>
              <THead>
                <tr>
                  <TH>User</TH>
                  <TH className="hidden md:table-cell">Status</TH>
                  <TH className="hidden lg:table-cell">Workspaces</TH>
                  <TH className="hidden sm:table-cell">Last sign-in</TH>
                  <TH className="hidden lg:table-cell">Joined</TH>
                </tr>
              </THead>
              <TBody>
                {list.data.rows.map((u) => (
                  <TR
                    key={u.id}
                    className="cursor-pointer"
                    onClick={() => navigate(`/app/admin/users/${u.id}`)}
                  >
                    <TD>
                      <div className="flex items-center gap-3">
                        <Avatar name={u.name} src={u.avatarUrl} />
                        <div className="min-w-0">
                          <p className="flex items-center gap-1.5 truncate font-medium">
                            {u.name}{' '}
                            {u.platformRole && (
                              <ShieldCheck
                                className="size-3.5 text-primary"
                                aria-label={`Staff: ${u.platformRole}`}
                              />
                            )}
                          </p>
                          <p className="truncate text-xs text-muted-foreground">{u.email}</p>
                          {u.risk?.length > 0 && (
                            <p
                              className="mt-0.5 flex items-center gap-1 truncate text-xs text-warning"
                              title={u.risk.join(' · ')}
                            >
                              <AlertTriangle className="size-3 shrink-0" aria-hidden />
                              <span className="truncate">{u.risk.join(' · ')}</span>
                            </p>
                          )}
                        </div>
                      </div>
                    </TD>
                    <TD className="hidden md:table-cell">
                      <Badge variant={STATUS_VARIANT[u.status]} className="capitalize">
                        {u.status}
                      </Badge>
                    </TD>
                    <TD className="hidden lg:table-cell">{u.workspaceCount}</TD>
                    <TD className="hidden text-muted-foreground sm:table-cell">
                      {timeAgo(u.lastLoginAt)}
                    </TD>
                    <TD className="hidden text-muted-foreground lg:table-cell">
                      {formatDate(u.createdAt)}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
            <Pagination
              page={list.page}
              per={list.data.per}
              total={list.data.total}
              onPage={list.setPage}
            />
          </>
        )}
      </Card>
      <UserDetail id={id} onClose={() => navigate('/app/admin/users')} />
    </div>
  );
}
