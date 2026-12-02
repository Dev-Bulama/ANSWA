import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Gift, Users } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/form';
import { Alert, Badge, ErrorState, PageHeader, Skeleton, Stat } from '@/components/ui/misc';
import { CopyButton } from '@/pages/app/channels/common';
import { BillingTabs, date } from './common';

const PAYOUT = {
  requested: ['warning', 'Requested'],
  approved: ['default', 'Approved'],
  paid: ['success', 'Paid'],
  rejected: ['danger', 'Rejected'],
};

function PayoutDialog({ currency, amount, onClose }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ bankName: '', accountNumber: '', accountName: '' });
  const [errors, setErrors] = useState({});
  const go = useMutation({
    mutationFn: () => api.post('/referrals/payouts', { currency, ...f }),
    onSuccess: () => {
      toast.success('Payout requested. We’ll let you know when it’s sent.');
      qc.invalidateQueries({ queryKey: ['referrals'] });
      onClose();
    },
    onError: (e) => {
      setErrors(e.fields ?? {});
      if (!e.fields) toast.error(e.message);
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Request ${amount}`}
      description="Paid to your bank account after a quick review."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => go.mutate()} loading={go.isPending}>
            Request payout
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Bank" error={errors.bankName}>
          {(p) => (
            <Input
              {...p}
              value={f.bankName}
              onChange={(e) => setF({ ...f, bankName: e.target.value })}
              placeholder="GTBank"
            />
          )}
        </Field>
        <Field label="Account number" error={errors.accountNumber}>
          {(p) => (
            <Input
              {...p}
              inputMode="numeric"
              value={f.accountNumber}
              onChange={(e) => setF({ ...f, accountNumber: e.target.value })}
            />
          )}
        </Field>
        <Field label="Account name" error={errors.accountName}>
          {(p) => (
            <Input
              {...p}
              value={f.accountName}
              onChange={(e) => setF({ ...f, accountName: e.target.value })}
            />
          )}
        </Field>
      </div>
    </Dialog>
  );
}

export default function Referrals() {
  const { workspace } = useWorkspace();
  const [payout, setPayout] = useState(null);
  const q = useQuery({ queryKey: ['referrals'], queryFn: () => api.get('/referrals') });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const d = q.data;
  return (
    <div>
      <PageHeader
        title="Billing"
        description="Recommend us to other businesses and earn a share of what they pay."
      />
      <BillingTabs agency={workspace.plan?.code === 'agency'} />
      {!d ? (
        <Skeleton className="h-80 rounded-xl" />
      ) : (
        <div className="space-y-4">
          {!d.enabled && (
            <Alert variant="warning" title="The referral programme is paused right now." />
          )}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Gift className="size-5" /> Earn {d.commissionPercent}% for {d.months} months
              </CardTitle>
              <CardDescription>
                When a business signs up with your link and pays, you earn {d.commissionPercent}% of
                every payment for their first {d.months} months. Earnings are held {d.holdDays}{' '}
                days, then you can request a payout.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm">
                {d.link}
              </code>
              <CopyButton text={d.link} label="Copy link" />
            </CardContent>
          </Card>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Sign-ups" value={d.signups} icon={Users} />
            <Stat label="Paying customers" value={d.conversions} />
            {(d.balances.length
              ? d.balances
              : [
                  {
                    currency: 'NGN',
                    available: { label: '₦0', amount: 0 },
                    pending: { label: '₦0' },
                    paid: { label: '₦0' },
                  },
                ]
            )
              .slice(0, 1)
              .map((b) => (
                <Stat
                  key={b.currency}
                  label="Available"
                  value={b.available.label}
                  hint={`${b.pending.label} pending · ${b.paid.label} paid`}
                />
              ))}
            <Card className="min-w-0">
              <CardContent className="flex h-full flex-col justify-center gap-2 pt-5">
                {d.balances
                  .filter((b) => b.available.amount > 0)
                  .map((b) => (
                    <Button
                      key={b.currency}
                      size="sm"
                      disabled={b.available.amount < (d.minPayout[b.currency]?.amount ?? 0)}
                      onClick={() => setPayout(b)}
                    >
                      Withdraw {b.available.label}
                    </Button>
                  ))}
                <p className="text-xs text-muted-foreground">
                  Minimum payout{' '}
                  {Object.values(d.minPayout)
                    .map((m) => m.label)
                    .join(' / ')}
                </p>
              </CardContent>
            </Card>
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card className="min-w-0">
              <CardHeader>
                <CardTitle className="text-base">Your referrals</CardTitle>
              </CardHeader>
              <CardContent>
                {!d.referrals.length ? (
                  <p className="py-4 text-center text-sm text-muted-foreground">
                    Share your link to get started.
                  </p>
                ) : (
                  <ul className="divide-y divide-border text-sm">
                    {d.referrals.map((r, i) => (
                      <li key={i} className="flex items-center justify-between gap-2 py-2">
                        <span className="min-w-0 truncate">{r.name}</span>
                        <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                          {date(r.createdAt)}{' '}
                          <Badge variant={r.status === 'converted' ? 'success' : 'secondary'}>
                            {r.status === 'converted' ? 'Paying' : 'Signed up'}
                          </Badge>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
            <Card className="min-w-0">
              <CardHeader>
                <CardTitle className="text-base">Payouts</CardTitle>
              </CardHeader>
              <CardContent>
                {!d.payouts.length ? (
                  <p className="py-4 text-center text-sm text-muted-foreground">No payouts yet.</p>
                ) : (
                  <ul className="divide-y divide-border text-sm">
                    {d.payouts.map((p) => (
                      <li key={p.id} className="flex items-center justify-between gap-2 py-2">
                        <span className="tabular-nums">{p.label}</span>
                        <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                          {date(p.createdAt)}{' '}
                          <Badge variant={PAYOUT[p.status][0]}>{PAYOUT[p.status][1]}</Badge>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}
      {payout && (
        <PayoutDialog
          currency={payout.currency}
          amount={payout.available.label}
          onClose={() => setPayout(null)}
        />
      )}
    </div>
  );
}
