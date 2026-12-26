import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Building2, Search } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate, timeAgo, titleCase } from '@/lib/utils';
import { useAdminList } from '@/hooks/useAdminList';
import { Card } from '@/components/ui/card';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Button } from '@/components/ui/button';
import { Badge, EmptyState, ErrorState, PageHeader } from '@/components/ui/misc';
import { Pagination, Table, TableSkeleton, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Tabs } from '@/components/ui/tabs';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';

/** Gift AI messages, voice minutes or image credits for this month (support goodwill). */
function GrantCredits({ id }) {
  const [metric, setMetric] = useState('ai_messages');
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const grant = async () => {
    setBusy(true);
    try {
      await api.post(`/admin/workspaces/${id}/credits`, { metric, amount: Number(amount) });
      toast.success(
        metric === 'sms_credits'
          ? 'SMS credits added (they don’t expire)'
          : 'Credits added for this month',
      );
      setAmount('');
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Field label="Grant credits (this month)">
      {(a) => (
        <div className="flex gap-2">
          <Select
            aria-label="Credit type"
            value={metric}
            onChange={(e) => setMetric(e.target.value)}
            className="w-40"
          >
            <option value="ai_messages">AI messages</option>
            <option value="voice_minutes">Voice minutes</option>
            <option value="image_credits">Image credits</option>
            <option value="sms_credits">SMS credits</option>
          </Select>
          <Input
            {...a}
            type="number"
            min={1}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="w-28"
          />
          <Button variant="outline" disabled={!amount} loading={busy} onClick={grant}>
            Grant
          </Button>
        </div>
      )}
    </Field>
  );
}

function WorkspaceDetail({ id, onClose }) {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ['admin-ws', id],
    queryFn: () => api.get(`/admin/workspaces/${id}`),
    enabled: Boolean(id),
  });
  const plans = useQuery({ queryKey: ['admin-plans'], queryFn: () => api.get('/admin/plans') });
  const [plan, setPlan] = useState('');
  const [trial, setTrial] = useState('');
  const [cap, setCap] = useState(null);
  const [waCap, setWaCap] = useState('');
  const [busy, setBusy] = useState(false);
  const w = data?.workspace;
  const [suspending, setSuspending] = useState(false);
  const [reason, setReason] = useState('');
  const save = async (body, msg) => {
    setBusy(true);
    try {
      await api.patch(`/admin/workspaces/${id}`, body);
      toast.success(msg);
      setSuspending(false);
      setReason('');
      qc.invalidateQueries({ queryKey: ['admin-ws', id] });
      qc.invalidateQueries({ queryKey: ['/admin/workspaces'] });
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={Boolean(id)}
      onClose={onClose}
      title={w?.name ?? 'Workspace'}
      description={w ? `${w.slug} · ${w.country} · ${w.currency}` : ''}
      size="lg"
    >
      {isLoading || !w ? (
        <TableSkeleton rows={4} cols={2} />
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap gap-2">
            <Badge variant={w.status === 'active' ? 'success' : 'warning'} className="capitalize">
              {w.status}
            </Badge>
            {w.status !== 'active' && w.suspensionReason && (
              <span className="text-sm text-muted-foreground">Reason: {w.suspensionReason}</span>
            )}
            <Badge>{w.plan.name}</Badge>
            {w.agency && <Badge variant="outline">Agency: {w.agency}</Badge>}
            {w.industry && <Badge variant="secondary">{titleCase(w.industry)}</Badge>}
          </div>
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div>
              <dt className="text-muted-foreground">Created</dt>
              <dd>{formatDate(w.createdAt)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Trial ends</dt>
              <dd>{w.trialEndsAt ? formatDate(w.trialEndsAt) : '—'}</dd>
            </div>
            <div className="col-span-2">
              <dt className="text-muted-foreground">Website</dt>
              <dd className="truncate">{w.websiteUrl ?? '—'}</dd>
            </div>
          </dl>
          <div>
            <h3 className="mb-2 text-sm font-semibold">Members</h3>
            <ul className="divide-y divide-border rounded-lg border border-border text-sm">
              {data.members.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span className="min-w-0 truncate">
                    {m.name} <span className="text-muted-foreground">· {m.email}</span>
                  </span>
                  <Badge variant="secondary" className="capitalize">
                    {m.role}
                  </Badge>
                </li>
              ))}
            </ul>
          </div>
          <div className="grid gap-3 border-t border-border pt-4 sm:grid-cols-2">
            <Field label="Change plan">
              {(a) => (
                <div className="flex gap-2">
                  <Select
                    {...a}
                    value={plan || w.plan.code}
                    onChange={(e) => setPlan(e.target.value)}
                  >
                    {(plans.data?.plans ?? []).map((p) => (
                      <option key={p.code} value={p.code}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                  <Button
                    variant="outline"
                    disabled={!plan || plan === w.plan.code}
                    loading={busy}
                    onClick={() => save({ planCode: plan }, 'Plan changed')}
                  >
                    Apply
                  </Button>
                </div>
              )}
            </Field>
            <Field label="Extend trial to">
              {(a) => (
                <div className="flex gap-2">
                  <Input
                    {...a}
                    type="date"
                    value={trial}
                    onChange={(e) => setTrial(e.target.value)}
                  />
                  <Button
                    variant="outline"
                    disabled={!trial}
                    loading={busy}
                    onClick={() => save({ trialEndsAt: trial }, 'Trial updated')}
                  >
                    Save
                  </Button>
                </div>
              )}
            </Field>
            <GrantCredits id={id} />
          </div>
          {data.keyTrial && (
            <div className="space-y-3 border-t border-border pt-4">
              <h3 className="flex items-center gap-2 text-sm font-semibold">
                Platform-key trial
                <Badge variant={data.keyTrial.ended ? 'danger' : 'success'}>
                  {data.keyTrial.ended ? 'Ended' : `${data.keyTrial.daysLeft} days left`}
                </Badge>
              </h3>
              <p className="text-sm text-muted-foreground">
                {data.keyTrial.ended ? 'Ended' : 'Ends'} {formatDate(data.keyTrial.endsAt)}
                {data.keyTrial.custom ? ' (set for this business)' : ' (platform default)'}.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  loading={busy}
                  onClick={() => save({ platformKeysAddDays: 7 }, 'Trial extended by 7 days')}
                >
                  Add 7 days
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  loading={busy}
                  onClick={() => save({ platformKeysAddDays: 30 }, 'Trial extended by 30 days')}
                >
                  Add 30 days
                </Button>
                {!data.keyTrial.ended && (
                  <Button
                    variant="outline"
                    size="sm"
                    loading={busy}
                    onClick={() => save({ platformKeysEndNow: true }, 'Trial ended')}
                  >
                    End now
                  </Button>
                )}
                {data.keyTrial.custom && (
                  <Button
                    variant="ghost"
                    size="sm"
                    loading={busy}
                    onClick={() =>
                      save({ platformKeysUntil: null }, 'Back to the platform default')
                    }
                  >
                    Use platform default
                  </Button>
                )}
              </div>
            </div>
          )}
          {data.whatsappPartner && (
            <div className="space-y-3 border-t border-border pt-4">
              <h3 className="text-sm font-semibold">WhatsApp through your Gupshup account</h3>
              <p className="text-sm text-muted-foreground">
                {data.whatsappPartner.sent.toLocaleString()} sent this month of{' '}
                {data.whatsappPartner.limit
                  ? data.whatsappPartner.limit.toLocaleString()
                  : 'no limit'}
                {data.whatsappPartner.custom ? ' (set for this business)' : ' (platform default)'}.
              </p>
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (waCap === '') return;
                  save({ whatsappCap: Number(waCap) }, 'WhatsApp limit saved').then(() =>
                    setWaCap(''),
                  );
                }}
              >
                <Field label="Messages per month" hint="0 = no limit">
                  {(a) => (
                    <Input
                      {...a}
                      type="number"
                      min={0}
                      className="w-40"
                      value={waCap}
                      onChange={(e) => setWaCap(e.target.value)}
                    />
                  )}
                </Field>
                <Button type="submit" variant="outline" size="sm" loading={busy}>
                  Set limit
                </Button>
                {data.whatsappPartner.custom && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    loading={busy}
                    onClick={() => save({ whatsappCap: null }, 'Back to the platform default')}
                  >
                    Use platform default
                  </Button>
                )}
              </form>
            </div>
          )}
          {data.ai && (
            <div className="space-y-3 border-t border-border pt-4">
              <h3 className="text-sm font-semibold">AI</h3>
              <p className="text-sm text-muted-foreground">
                Platform key {data.ai.globalAllowed ? 'available' : 'not available'}
                {data.ai.reason ? ` (${data.ai.reason})` : ''} ·{' '}
                {data.ai.messages.used.toLocaleString()} of{' '}
                {data.ai.messages.limit.toLocaleString()} messages this month · $
                {(data.ai.monthCostMicros / 1e6).toFixed(2)} AI cost (30 days)
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Platform key override">
                  {(a) => (
                    <Select
                      {...a}
                      value={
                        data.overrides.find((o) => o.key === 'ai_global_key')?.mode ?? 'inherit'
                      }
                      onChange={(e) =>
                        save({ overrides: { ai_global_key: e.target.value } }, 'AI access updated')
                      }
                    >
                      <option value="inherit">Follow plan rules</option>
                      <option value="force_on">Always allow</option>
                      <option value="force_off">Never allow</option>
                    </Select>
                  )}
                </Field>
                <Field label="Monthly spend cap override (USD)" hint="Empty = plan default">
                  {(a) => (
                    <div className="flex gap-2">
                      <Input
                        {...a}
                        type="number"
                        min={0}
                        value={cap ?? data.ai.spendCapUsd ?? ''}
                        onChange={(e) => setCap(e.target.value)}
                      />
                      <Button
                        variant="outline"
                        loading={busy}
                        onClick={() =>
                          save(
                            { aiSpendCapUsd: (cap ?? '') === '' ? null : Number(cap) },
                            'Spend cap updated',
                          )
                        }
                      >
                        Save
                      </Button>
                    </div>
                  )}
                </Field>
              </div>
            </div>
          )}
          <div>
            <h3 className="mb-2 text-sm font-semibold">Recent activity</h3>
            <ul className="space-y-1.5 text-sm">
              {data.audit.length === 0 && (
                <li className="text-muted-foreground">No activity yet.</li>
              )}
              {data.audit.map((a2, i) => (
                <li key={i} className="flex justify-between gap-2">
                  <span className="truncate">
                    <code className="text-xs">{a2.action}</code> by {a2.actor ?? 'system'}
                  </span>
                  <span className="shrink-0 text-muted-foreground">{timeAgo(a2.at)}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="flex gap-2 border-t border-border pt-4">
            {w.status === 'active' ? (
              <Button variant="destructive" onClick={() => setSuspending(true)}>
                Suspend workspace
              </Button>
            ) : (
              <Button
                loading={busy}
                onClick={() => save({ status: 'active' }, 'Workspace reactivated')}
              >
                Reactivate
              </Button>
            )}
          </div>
        </div>
      )}
      <ConfirmDialog
        open={suspending}
        onClose={() => setSuspending(false)}
        onConfirm={() =>
          save({ status: 'suspended', reason: reason.trim() || null }, 'Workspace suspended')
        }
        loading={busy}
        destructive
        title={`Suspend ${w?.name}?`}
        description="The team can still sign in and look, but can’t change anything. Their chat assistant, store and other public pages stop. This is logged."
        confirmLabel="Suspend"
      >
        <Field
          label="Reason shown to the team"
          optional
          hint="Shown inside their dashboard with your support email."
        >
          <Textarea
            rows={3}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Payment overdue, or reported for spam"
          />
        </Field>
      </ConfirmDialog>
    </Dialog>
  );
}

export default function AdminWorkspaces() {
  const list = useAdminList('/admin/workspaces');
  const { id } = useParams();
  const navigate = useNavigate();
  return (
    <div>
      <PageHeader title="Workspaces" description="Every business on the platform." />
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
              placeholder="Search workspaces"
              className="pl-9"
              aria-label="Search workspaces"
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
            <EmptyState icon={Building2} title="No workspaces found" />
          </div>
        ) : (
          <>
            <Table>
              <THead>
                <tr>
                  <TH>Workspace</TH>
                  <TH>Plan</TH>
                  <TH className="hidden md:table-cell">Country</TH>
                  <TH className="hidden lg:table-cell">Members</TH>
                  <TH className="hidden md:table-cell">Status</TH>
                  <TH className="hidden lg:table-cell">Created</TH>
                </tr>
              </THead>
              <TBody>
                {list.data.rows.map((w) => (
                  <TR
                    key={w.id}
                    className="cursor-pointer"
                    onClick={() => navigate(`/app/admin/workspaces/${w.id}`)}
                  >
                    <TD>
                      <p className="font-medium">{w.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {w.industry ? titleCase(w.industry) : '—'}
                        {w.agency ? ` · ${w.agency}` : ''}
                      </p>
                    </TD>
                    <TD>
                      <Badge variant={w.plan.code === 'free' ? 'secondary' : 'default'}>
                        {w.plan.name}
                      </Badge>
                    </TD>
                    <TD className="hidden md:table-cell">{w.country}</TD>
                    <TD className="hidden lg:table-cell">{w.members}</TD>
                    <TD className="hidden md:table-cell">
                      <Badge
                        variant={w.status === 'active' ? 'success' : 'warning'}
                        className="capitalize"
                      >
                        {w.status}
                      </Badge>
                    </TD>
                    <TD className="hidden text-muted-foreground lg:table-cell">
                      {formatDate(w.createdAt)}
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
      <WorkspaceDetail id={id} onClose={() => navigate('/app/admin/workspaces')} />
    </div>
  );
}
