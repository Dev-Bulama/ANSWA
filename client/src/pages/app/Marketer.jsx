/**
 * Marketer dashboard (D-213): the marketer's ID and sign-up link, the people they brought in, earnings and
 * withdrawals. Lives outside any business workspace (marketers don't need one).
 */
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Banknote, Copy, LogOut, Megaphone, Users, Wallet } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { useMe } from '@/hooks/useSession';
import { useForm } from '@/hooks/useForm';
import { BrandMark } from '@/components/layout/Brand';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/form';
import { Alert, Badge, EmptyState, ErrorState, Skeleton, Stat } from '@/components/ui/misc';
import { Dialog } from '@/components/ui/dialog';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';

const PAYOUT = {
  pending: ['Pending', 'secondary'],
  in_progress: ['In progress', 'warning'],
  paid: ['Paid', 'success'],
  rejected: ['Not approved', 'danger'],
};

const copy = (text) => navigator.clipboard.writeText(text).then(() => toast.success('Copied'));

export default function Marketer() {
  const { data: me } = useMe();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['marketer'], queryFn: () => api.get('/marketer') });
  const [withdraw, setWithdraw] = useState(false);
  const join = useMutation({
    mutationFn: () => api.post('/marketer/join', {}),
    onSuccess: (r) => {
      qc.setQueryData(['marketer'], r);
      qc.invalidateQueries({ queryKey: ['me'] });
    },
    onError: (e) => toast.error(e.message),
  });
  const logout = async () => {
    await api.post('/auth/logout');
    qc.clear();
    navigate('/app/login');
  };
  const business = me?.workspaces?.[0];

  return (
    <div className="min-h-screen bg-muted/30">
      <header className="border-b border-border bg-background">
        <div className="mx-auto flex max-w-5xl items-center gap-3 px-4 py-3">
          <BrandMark />
          <span className="text-sm text-muted-foreground">Marketers</span>
          <div className="ml-auto flex items-center gap-2">
            {business && (
              <Link to={`/app/w/${business.id}`} className="text-sm underline">
                My business
              </Link>
            )}
            <Button variant="ghost" size="sm" onClick={logout}>
              <LogOut /> Sign out
            </Button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl space-y-6 px-4 py-6">
        {q.error ? (
          <ErrorState error={q.error} onRetry={q.refetch} />
        ) : !q.data ? (
          <Skeleton className="h-96 rounded-xl" />
        ) : !q.data.marketer ? (
          <Card>
            <CardHeader>
              <CardTitle>Become a marketer</CardTitle>
              <CardDescription>
                Get a marketer ID, share it, and earn for every person you bring in who subscribes
                to a paid plan.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Button onClick={() => join.mutate()} loading={join.isPending}>
                <Megaphone /> Get my marketer ID
              </Button>
            </CardContent>
          </Card>
        ) : (
          <Dashboard d={q.data} me={me} onWithdraw={() => setWithdraw(true)} />
        )}
      </main>
      {q.data?.marketer && (
        <WithdrawDialog
          open={withdraw}
          d={q.data}
          onClose={() => setWithdraw(false)}
          onDone={() => {
            setWithdraw(false);
            qc.invalidateQueries({ queryKey: ['marketer'] });
          }}
        />
      )}
    </div>
  );
}

function Dashboard({ d, me, onWithdraw }) {
  const { marketer, rules, stats, balances, people, payouts, canWithdraw } = d;
  const rates = Object.values(rules.perPlan ?? {});
  const sameRate = rates.length && rates.every((r) => r === rates[0]);
  return (
    <>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">
          Welcome, {me?.user?.name?.split(' ')[0]}
        </h1>
        <p className="text-sm text-muted-foreground">
          Share your marketer ID. When someone you bring in subscribes to a paid plan, you earn
          {sameRate ? ` ${rates[0]} for them` : ' an amount that depends on their plan'}. You can
          withdraw from {rules.minWithdrawal.label}.
        </p>
      </div>
      {marketer.status !== 'active' && (
        <Alert variant="warning" title="Your marketer account is on hold">
          Contact support to find out why.
        </Alert>
      )}
      <Card>
        <CardContent className="flex flex-wrap items-center gap-4 p-4">
          <div className="min-w-0">
            <p className="text-sm text-muted-foreground">Your marketer ID</p>
            <p className="font-mono text-3xl font-semibold tracking-wider">{marketer.code}</p>
          </div>
          <div className="flex flex-wrap gap-2 sm:ml-auto">
            <Button variant="outline" onClick={() => copy(marketer.code)}>
              <Copy /> Copy ID
            </Button>
            <Button variant="outline" onClick={() => copy(marketer.link)}>
              <Copy /> Copy sign-up link
            </Button>
          </div>
          <p className="w-full break-all text-xs text-muted-foreground">
            People can type your ID in the “Marketer ID” box when they sign up, or use your link:{' '}
            {marketer.link}
          </p>
        </CardContent>
      </Card>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="People you brought in" value={stats.signups} icon={Users} />
        <Stat
          label="Subscribed"
          value={stats.subscribed}
          hint={`${stats.qualified} earned you money`}
          icon={Megaphone}
        />
        <Stat
          label="Available to withdraw"
          value={balances.available.label}
          hint={`Minimum ${rules.minWithdrawal.label}`}
          icon={Wallet}
        />
        <Stat
          label="Paid to you"
          value={balances.paid.label}
          hint={balances.requested.amount ? `${balances.requested.label} on the way` : undefined}
          icon={Banknote}
        />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={onWithdraw} disabled={!canWithdraw}>
          <Wallet /> Withdraw {balances.available.label}
        </Button>
        {!canWithdraw && marketer.status === 'active' && (
          <p className="text-sm text-muted-foreground">
            {stats.qualified
              ? `You can withdraw once you have ${rules.minWithdrawal.label} available.`
              : 'You can withdraw after someone you brought in subscribes to a paid plan.'}
          </p>
        )}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>People you brought in</CardTitle>
        </CardHeader>
        <CardContent>
          {people.length ? (
            <Table>
              <THead>
                <TR>
                  <TH>Name</TH>
                  <TH>Joined</TH>
                  <TH>Plan</TH>
                  <TH>You earned</TH>
                </TR>
              </THead>
              <TBody>
                {people.map((p, i) => (
                  <TR key={i}>
                    <TD>{p.name}</TD>
                    <TD>{formatDate(p.joinedAt)}</TD>
                    <TD>
                      {p.subscribed ? (
                        <Badge variant="success">{p.plan}</Badge>
                      ) : (
                        <Badge variant="secondary">Not subscribed yet</Badge>
                      )}
                    </TD>
                    <TD>{p.earned ?? '—'}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          ) : (
            <EmptyState
              icon={Users}
              title="No one yet"
              description="Share your marketer ID. People you bring in appear here."
            />
          )}
        </CardContent>
      </Card>

      {payouts.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Withdrawals</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <THead>
                <TR>
                  <TH>Requested</TH>
                  <TH>Amount</TH>
                  <TH>Status</TH>
                  <TH>Note</TH>
                </TR>
              </THead>
              <TBody>
                {payouts.map((p) => {
                  const [label, variant] = PAYOUT[p.status] ?? [p.status, 'secondary'];
                  return (
                    <TR key={p.id}>
                      <TD>{formatDate(p.createdAt)}</TD>
                      <TD>{p.label}</TD>
                      <TD>
                        <Badge variant={variant}>{label}</Badge>
                      </TD>
                      <TD className="text-muted-foreground">{p.note || '—'}</TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </>
  );
}

function WithdrawDialog({ open, d, onClose, onDone }) {
  const form = useForm(
    { bankName: '', accountNumber: '', accountName: '' },
    (v) => api.post('/marketer/payouts', v),
    {
      onSuccess: () => {
        toast.success('Withdrawal requested. We’ll let you know when it’s paid.');
        onDone();
      },
    },
  );
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Withdraw ${d.balances.available.label}`}
      description="We send it to your bank account and email you at each step."
    >
      <form onSubmit={form.onSubmit} className="space-y-4" noValidate>
        {form.formError && <Alert variant="danger" title={form.formError.message} />}
        <Field label="Bank" error={form.errors.bankName}>
          {(a) => <Input {...a} {...form.bind('bankName')} placeholder="e.g. GTBank" />}
        </Field>
        <Field label="Account number" error={form.errors.accountNumber}>
          {(a) => <Input {...a} {...form.bind('accountNumber')} inputMode="numeric" />}
        </Field>
        <Field label="Account name" error={form.errors.accountName}>
          {(a) => <Input {...a} {...form.bind('accountName')} />}
        </Field>
        <Button type="submit" className="w-full" loading={form.submitting}>
          Request withdrawal
        </Button>
      </form>
    </Dialog>
  );
}
