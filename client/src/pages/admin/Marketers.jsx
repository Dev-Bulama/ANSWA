/**
 * Admin → Marketers (D-213): every marketer, the people they brought in and whether each subscribed,
 * payout requests (pending → in progress → paid / rejected), and the programme's amounts.
 */
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Copy, Search } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Switch } from '@/components/ui/form';
import { Badge, EmptyState, ErrorState, PageHeader, Skeleton, Stat } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { Dialog } from '@/components/ui/dialog';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';

const PAYOUT = {
  pending: ['Pending', 'secondary'],
  in_progress: ['In progress', 'warning'],
  paid: ['Paid', 'success'],
  rejected: ['Rejected', 'danger'],
};

const copy = (t) => navigator.clipboard.writeText(t).then(() => toast.success('Copied'));

export default function Marketers() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'marketers';
  return (
    <div className="space-y-4">
      <PageHeader
        title="Marketers"
        description="People who bring in businesses with their marketer ID, what they’ve earned, and their payouts."
      />
      <Tabs
        tabs={[
          { value: 'marketers', label: 'Marketers' },
          { value: 'payouts', label: 'Payouts' },
          { value: 'settings', label: 'Amounts' },
        ]}
        value={tab}
        onChange={(v) => setParams({ tab: v })}
      />
      {tab === 'marketers' && <MarketerList />}
      {tab === 'payouts' && <Payouts />}
      {tab === 'settings' && <Settings />}
    </div>
  );
}

function MarketerList() {
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(null);
  const list = useQuery({
    queryKey: ['admin-marketers', search],
    queryFn: () => api.get(`/admin/marketers${search ? `?q=${encodeURIComponent(search)}` : ''}`),
  });
  if (list.error) return <ErrorState error={list.error} onRetry={list.refetch} />;
  const ms = list.data?.marketers ?? [];
  return (
    <Card>
      <CardHeader>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(q.trim());
          }}
        >
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Name, email or marketer ID"
            aria-label="Search marketers"
            className="w-72 max-w-full"
          />
          <Button type="submit" variant="outline">
            <Search /> Search
          </Button>
        </form>
      </CardHeader>
      <CardContent>
        {!list.data ? (
          <Skeleton className="h-40" />
        ) : !ms.length ? (
          <EmptyState
            title="No marketers yet"
            description="People sign up at /app/register?as=marketer, or from “Become a marketer” on the sign-up page."
          />
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>Marketer</TH>
                <TH>ID</TH>
                <TH>Brought in</TH>
                <TH>Subscribed</TH>
                <TH className="hidden md:table-cell">Unpaid</TH>
                <TH className="hidden md:table-cell">Paid out</TH>
                <TH>
                  <span className="sr-only">Open</span>
                </TH>
              </TR>
            </THead>
            <TBody>
              {ms.map((m) => (
                <TR key={m.id}>
                  <TD className="max-w-48">
                    <span className="block truncate font-medium">{m.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{m.email}</span>
                    {m.status !== 'active' && <Badge variant="danger">Suspended</Badge>}
                  </TD>
                  <TD className="font-mono">{m.code}</TD>
                  <TD className="tabular-nums">{m.signups}</TD>
                  <TD className="tabular-nums">{m.subscribed}</TD>
                  <TD className="hidden tabular-nums md:table-cell">
                    {m.balances.available.label}
                    {m.balances.requested.amount > 0 && (
                      <span className="block text-xs text-muted-foreground">
                        + {m.balances.requested.label} requested
                      </span>
                    )}
                  </TD>
                  <TD className="hidden tabular-nums md:table-cell">{m.balances.paid.label}</TD>
                  <TD className="text-right">
                    <Button size="sm" variant="outline" onClick={() => setOpen(m.id)}>
                      View
                    </Button>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </CardContent>
      {open && <MarketerDialog id={open} onClose={() => setOpen(null)} />}
    </Card>
  );
}

function MarketerDialog({ id, onClose }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['admin-marketer', id],
    queryFn: () => api.get(`/admin/marketers/${id}`),
  });
  const update = useMutation({
    mutationFn: (patch) => api.patch(`/admin/marketers/${id}`, patch),
    onSuccess: (r) => {
      qc.setQueryData(['admin-marketer', id], r);
      qc.invalidateQueries({ queryKey: ['admin-marketers'] });
      toast.success('Saved');
    },
    onError: (e) => toast.error(e.message),
  });
  const m = q.data?.marketer;
  return (
    <Dialog open onClose={onClose} size="lg" title={m ? `${m.name} · ${m.code}` : 'Marketer'}>
      {!q.data ? (
        <Skeleton className="h-60" />
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">{m.email}</span>
            {m.phone && <span className="text-muted-foreground">· {m.phone}</span>}
            <span className="text-muted-foreground">· joined {formatDate(m.joinedAt)}</span>
            <Button size="sm" variant="ghost" onClick={() => copy(m.code)}>
              <Copy /> Copy ID
            </Button>
            <Button
              size="sm"
              variant={m.status === 'active' ? 'outline' : 'default'}
              className="ml-auto"
              loading={update.isPending}
              onClick={() =>
                update.mutate({ status: m.status === 'active' ? 'suspended' : 'active' })
              }
            >
              {m.status === 'active' ? 'Suspend' : 'Reactivate'}
            </Button>
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            <Stat label="Unpaid" value={m.balances.available.label} />
            <Stat label="Requested" value={m.balances.requested.label} />
            <Stat label="Paid out" value={m.balances.paid.label} />
          </div>
          <h3 className="font-medium">People they brought in ({q.data.people.length})</h3>
          {q.data.people.length ? (
            <Table>
              <THead>
                <TR>
                  <TH>Person</TH>
                  <TH>Plan</TH>
                  <TH>Earned</TH>
                </TR>
              </THead>
              <TBody>
                {q.data.people.map((p, i) => (
                  <TR key={i}>
                    <TD className="max-w-56">
                      <span className="block truncate font-medium">{p.name ?? '—'}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {p.email} {p.business ? `· ${p.business}` : ''}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        Joined {formatDate(p.joinedAt)}
                      </span>
                    </TD>
                    <TD>
                      {p.subscribed ? (
                        <Badge variant="success">Subscribed · {p.plan}</Badge>
                      ) : (
                        <Badge variant="secondary">
                          Not subscribed{p.subscriptionStatus ? ` (${p.subscriptionStatus})` : ''}
                        </Badge>
                      )}
                    </TD>
                    <TD className="tabular-nums">
                      {p.earned ?? '—'}
                      {p.paidOut && <span className="block text-xs text-success">Paid out</span>}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          ) : (
            <p className="text-sm text-muted-foreground">No one yet.</p>
          )}
          {q.data.payouts.length > 0 && (
            <>
              <h3 className="font-medium">Payouts</h3>
              <PayoutTable
                payouts={q.data.payouts}
                onChanged={() => qc.invalidateQueries({ queryKey: ['admin-marketer', id] })}
              />
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}

function Payouts() {
  const [status, setStatus] = useState('');
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['admin-marketer-payouts', status],
    queryFn: () => api.get(`/admin/marketers/payouts${status ? `?status=${status}` : ''}`),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const counts = q.data?.counts ?? {};
  return (
    <Card>
      <CardHeader>
        <CardTitle>Payout requests</CardTitle>
        <CardDescription>
          Send the money by bank transfer, then mark it In progress or Paid. The marketer gets an
          email each time. Rejecting gives the amount back to their balance.
        </CardDescription>
        <Select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          aria-label="Show payouts"
          className="w-auto"
        >
          <option value="">All</option>
          {Object.entries(PAYOUT).map(([v, [l]]) => (
            <option key={v} value={v}>
              {l}
              {counts[v] ? ` (${counts[v]})` : ''}
            </option>
          ))}
        </Select>
      </CardHeader>
      <CardContent>
        {!q.data ? (
          <Skeleton className="h-40" />
        ) : !q.data.payouts.length ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No payout requests.</p>
        ) : (
          <PayoutTable
            payouts={q.data.payouts}
            showMarketer
            onChanged={() => qc.invalidateQueries({ queryKey: ['admin-marketer-payouts'] })}
          />
        )}
      </CardContent>
    </Card>
  );
}

function PayoutTable({ payouts, showMarketer = false, onChanged }) {
  const qc = useQueryClient();
  const set = useMutation({
    mutationFn: ({ id, status, note }) =>
      api.post(`/admin/marketers/payouts/${id}`, { status, note: note || undefined }),
    onSuccess: () => {
      toast.success('Updated');
      onChanged();
      qc.invalidateQueries({ queryKey: ['admin-marketers'] });
    },
    onError: (e) => toast.error(e.message),
  });
  const choose = (p, status) => {
    if (status === p.status) return;
    let note;
    if (status === 'rejected') {
      note = window.prompt('Why? (the marketer sees this)') ?? undefined;
      if (note === undefined) return;
    }
    set.mutate({ id: p.id, status, note });
  };
  return (
    <Table>
      <THead>
        <TR>
          {showMarketer && <TH>Marketer</TH>}
          <TH>Amount</TH>
          <TH className="hidden md:table-cell">Bank details</TH>
          <TH>Status</TH>
        </TR>
      </THead>
      <TBody>
        {payouts.map((p) => {
          const final = p.status === 'paid' || p.status === 'rejected';
          const [label, variant] = PAYOUT[p.status] ?? [p.status, 'secondary'];
          return (
            <TR key={p.id}>
              {showMarketer && (
                <TD className="max-w-44">
                  <span className="block truncate font-medium">{p.marketer.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {p.marketer.code} · {p.marketer.email}
                  </span>
                </TD>
              )}
              <TD className="tabular-nums">
                {p.label}
                <span className="block text-xs text-muted-foreground">
                  {formatDate(p.createdAt)}
                </span>
              </TD>
              <TD className="hidden text-xs md:table-cell">
                {p.details
                  ? `${p.details.bankName} · ${p.details.accountNumber} · ${p.details.accountName}`
                  : '—'}
                {p.details && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => copy(p.details.accountNumber)}
                    aria-label="Copy account number"
                  >
                    <Copy />
                  </Button>
                )}
              </TD>
              <TD>
                {final ? (
                  <>
                    <Badge variant={variant}>{label}</Badge>
                    {p.note && (
                      <span className="block text-xs text-muted-foreground">{p.note}</span>
                    )}
                  </>
                ) : (
                  <Select
                    value={p.status}
                    onChange={(e) => choose(p, e.target.value)}
                    aria-label={`Status of payout ${p.label}`}
                    className="h-8 w-auto text-sm"
                    disabled={set.isPending}
                  >
                    {Object.entries(PAYOUT).map(([v, [l]]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </Select>
                )}
              </TD>
            </TR>
          );
        })}
      </TBody>
    </Table>
  );
}

const toMajor = (v) => (v == null ? '' : String(Number(v) / 100));
const toMinor = (v) => Math.round(Number(v || 0) * 100);

function Settings() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['admin-marketers', ''],
    queryFn: () => api.get('/admin/marketers'),
  });
  const [v, setV] = useState(null);
  useEffect(() => {
    if (q.data && !v) {
      const s = q.data.settings;
      setV({
        enabled: s.enabled,
        currency: s.currency,
        defaultAmount: toMajor(s.defaultAmount),
        minWithdrawal: toMajor(s.minWithdrawal),
        perPlan: Object.fromEntries(
          q.data.plans.map((p) => [p.code, toMajor(s.perPlan?.[p.code] ?? s.defaultAmount)]),
        ),
      });
    }
  }, [q.data, v]);
  const save = useMutation({
    mutationFn: () =>
      api.put('/admin/marketers/settings', {
        enabled: v.enabled,
        currency: v.currency,
        defaultAmount: toMinor(v.defaultAmount),
        minWithdrawal: toMinor(v.minWithdrawal),
        perPlan: Object.fromEntries(Object.entries(v.perPlan).map(([k, x]) => [k, toMinor(x)])),
      }),
    onSuccess: () => {
      toast.success('Saved');
      qc.invalidateQueries({ queryKey: ['admin-marketers'] });
    },
    onError: (e) => toast.error(e.message),
  });
  if (!q.data || !v) return <Skeleton className="h-60" />;
  return (
    <Card>
      <CardHeader>
        <CardTitle>What marketers earn</CardTitle>
        <CardDescription>
          A marketer earns once per person they bring in, when that person first pays for a plan.
          The amount depends on the plan they chose. Changes apply to new earnings only.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center gap-3">
          <Switch
            id="mk-enabled"
            checked={v.enabled}
            onChange={(x) => setV({ ...v, enabled: x })}
            label="Marketer programme open"
          />
          <label htmlFor="mk-enabled" className="text-sm font-medium">
            Programme open (new marketers can join and earn)
          </label>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Currency">
            {(a) => (
              <Select
                {...a}
                value={v.currency}
                onChange={(e) => setV({ ...v, currency: e.target.value })}
              >
                <option value="NGN">NGN (₦)</option>
                <option value="USD">USD ($)</option>
              </Select>
            )}
          </Field>
          <Field label="Minimum withdrawal">
            {(a) => (
              <Input
                {...a}
                type="number"
                min="0"
                value={v.minWithdrawal}
                onChange={(e) => setV({ ...v, minWithdrawal: e.target.value })}
              />
            )}
          </Field>
          <Field label="Any other plan">
            {(a) => (
              <Input
                {...a}
                type="number"
                min="0"
                value={v.defaultAmount}
                onChange={(e) => setV({ ...v, defaultAmount: e.target.value })}
              />
            )}
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-4">
          {q.data.plans.map((p) => (
            <Field key={p.code} label={`Per person on ${p.name}`}>
              {(a) => (
                <Input
                  {...a}
                  type="number"
                  min="0"
                  value={v.perPlan[p.code] ?? ''}
                  onChange={(e) =>
                    setV({ ...v, perPlan: { ...v.perPlan, [p.code]: e.target.value } })
                  }
                />
              )}
            </Field>
          ))}
        </div>
        <Button onClick={() => save.mutate()} loading={save.isPending}>
          Save
        </Button>
      </CardContent>
    </Card>
  );
}
