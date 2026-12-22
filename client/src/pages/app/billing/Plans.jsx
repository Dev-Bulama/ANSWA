import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, ShieldCheck, Sparkles } from 'lucide-react';
import { api } from '@/lib/api';
import { cn, formatMoney } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/form';
import { Alert, Badge, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { BillingTabs, LIMIT_LABELS, date } from './common';
import { handlePay } from './Billing';

const SHOW = {
  ai_messages: ['AI message', 'AI messages'],
  channels: ['messaging channel', 'messaging channels'],
  seats: ['team seat', 'team seats'],
  bots: ['AI assistant', 'AI assistants'],
  phone_numbers: ['phone line', 'phone lines'],
  voice_minutes: ['voice minute', 'voice minutes'],
  voice_minutes_ng: ['minute on Nigerian lines', 'minutes on Nigerian lines'],
  image_credits: ['image credit', 'image credits'],
  client_workspaces: ['client workspace', 'client workspaces'],
};
const MONTHLY = ['ai_messages', 'voice_minutes', 'voice_minutes_ng', 'image_credits'];
const feature = (k, n) =>
  `${Number(n).toLocaleString()} ${n === 1 ? SHOW[k][0] : SHOW[k][1]}${MONTHLY.includes(k) ? ' a month' : ''}`;

/** Google review replies (D-185): no key = unlimited, 0 = not included. */
const reviewLine = (l) => {
  const n = l.google_review_replies;
  if (n === 0) return null;
  if (n == null) return 'Unlimited AI replies to Google reviews';
  return `${Number(n).toLocaleString()} AI ${n === 1 ? 'reply' : 'replies'} to Google reviews a month`;
};

/** "Growth Agent: …" for a plan card; yearly subscribers can get more (D-123). */
const growthLine = (l, interval) => {
  const pick = (k) => (interval === 'yearly' && l[`${k}_yearly`] != null ? l[`${k}_yearly`] : l[k]);
  const prospects = pick('growth_prospects');
  const daily = pick('growth_daily_emails');
  if (prospects === undefined || prospects === 0 || daily === 0) return null;
  const n = prospects == null ? 'Unlimited' : Number(prospects).toLocaleString();
  return `Growth Agent: ${n} new prospects a month${daily != null ? `, ${Number(daily).toLocaleString()} emails a day` : ''}`;
};

function Checkout({ workspace, plan, interval, current, onClose }) {
  const qc = useQueryClient();
  const [coupon, setCoupon] = useState('');
  const [applied, setApplied] = useState(null);
  const [couponError, setCouponError] = useState(null);
  const billing = useQuery({
    queryKey: ['billing', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/billing`),
  });
  const q = useQuery({
    queryKey: ['billing-quote', workspace.id, plan.code, interval, applied],
    queryFn: () =>
      api.post(`/w/${workspace.id}/billing/quote`, {
        planCode: plan.code,
        interval,
        coupon: applied,
      }),
    retry: false,
  });
  const go = useMutation({
    mutationFn: (useSavedCard) =>
      api.post(`/w/${workspace.id}/billing/change`, {
        planCode: plan.code,
        interval,
        coupon: applied,
        useSavedCard,
      }),
    onSuccess: (r) => {
      handlePay(r, qc, workspace);
      if (!r.url) onClose();
    },
    onError: (e) => toast.error(e.message),
  });
  const quote = q.data?.quote;
  const card = billing.data?.paymentMethods?.find((m) => m.isDefault);
  const apply = async () => {
    setCouponError(null);
    try {
      await api.post(`/w/${workspace.id}/billing/quote`, { planCode: plan.code, interval, coupon });
      setApplied(coupon);
    } catch (e) {
      setCouponError(e.fields?.coupon ?? e.message);
    }
  };
  const later = quote?.effective === 'period_end';
  return (
    <Dialog
      open
      onClose={onClose}
      title={`${current ? 'Switch to' : 'Get'} ${plan.name}`}
      description={interval === 'yearly' ? 'Billed yearly' : 'Billed monthly'}
      footer={
        quote && (
          <>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            {!later && card && quote.total > 0 && (
              <Button
                variant="outline"
                onClick={() => go.mutate(true)}
                loading={go.isPending && go.variables === true}
              >
                Pay with {card.label}
              </Button>
            )}
            <Button
              onClick={() => go.mutate(false)}
              loading={go.isPending && go.variables === false}
            >
              {later
                ? `Switch on ${date(quote.effectiveAt)}`
                : quote.total > 0
                  ? `Pay ${quote.totalLabel}`
                  : 'Confirm'}
            </Button>
          </>
        )
      }
    >
      {q.error ? (
        <Alert variant="danger" title={q.error.message} />
      ) : !quote ? (
        <Skeleton className="h-40" />
      ) : (
        <div className="space-y-4">
          {later ? (
            <Alert
              variant="info"
              title={`You keep your current plan until ${date(quote.effectiveAt)}`}
            >
              Then you move to {plan.name}. Nothing to pay today.
            </Alert>
          ) : (
            <dl className="space-y-1.5 text-sm">
              {quote.lines.map((l, i) => (
                <div key={i} className="flex justify-between gap-3">
                  <dt className="min-w-0 text-muted-foreground">{l.description}</dt>
                  <dd className="shrink-0 tabular-nums">{formatMoney(l.amount, quote.currency)}</dd>
                </div>
              ))}
              {quote.discount > 0 && (
                <div className="flex justify-between gap-3 text-success">
                  <dt>Discount {quote.coupon?.code}</dt>
                  <dd className="tabular-nums">-{formatMoney(quote.discount, quote.currency)}</dd>
                </div>
              )}
              {quote.tax > 0 && (
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">{quote.taxName}</dt>
                  <dd className="tabular-nums">{formatMoney(quote.tax, quote.currency)}</dd>
                </div>
              )}
              <div className="flex justify-between gap-3 border-t border-border pt-2 text-base font-semibold">
                <dt>Due today</dt>
                <dd className="tabular-nums">{quote.totalLabel}</dd>
              </div>
              {quote.extendDays > 0 && (
                <p className="text-xs text-muted-foreground">
                  Includes the {quote.extendDays} trial days you have left: your plan runs until{' '}
                  {date(quote.periodEnd)}.
                </p>
              )}
              {quote.coupon && <p className="text-xs text-success">{quote.coupon.label}</p>}
            </dl>
          )}
          {!later && quote.total > 0 && !quote.coupon && (
            <div className="flex items-end gap-2">
              <Field label="Discount code" optional error={couponError} className="min-w-0 flex-1">
                {(p) => (
                  <Input
                    {...p}
                    value={coupon}
                    onChange={(e) => setCoupon(e.target.value.toUpperCase())}
                  />
                )}
              </Field>
              <Button
                variant="outline"
                onClick={apply}
                disabled={!coupon}
                className={couponError ? 'mb-6' : ''}
              >
                Apply
              </Button>
            </div>
          )}
          {quote.warnings?.map((w) => (
            <Alert key={w} variant="warning" title={w} />
          ))}
          {!later && quote.total > 0 && (
            <p className="flex items-start gap-2 text-xs text-muted-foreground">
              <ShieldCheck className="mt-0.5 size-4 shrink-0" />
              You’ll pay on our payment partner’s secure page. Your card is saved for automatic
              renewals; you can remove it any time.
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}

export default function Plans() {
  const { workspace } = useWorkspace();
  const [params] = useSearchParams();
  const need = params.get('need');
  const [interval, setInterval] = useState('monthly');
  const [chosen, setChosen] = useState(null);
  const q = useQuery({
    queryKey: ['billing-plans', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/billing/plans`),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const d = q.data;
  const isAgency = d?.current.code === 'agency';
  const visible =
    d?.plans.filter((p) => !p.isAgency || isAgency || need === 'client_workspaces') ?? [];
  const agencyPlan = d?.plans.find((p) => p.isAgency);
  return (
    <div>
      <PageHeader
        title="Billing"
        description="Plans in your currency. Switch any time: upgrades start now with credit for unused time, downgrades at the end of your billing period."
      />
      <BillingTabs agency={isAgency} />
      {need && (
        <Alert
          className="mb-4"
          variant="info"
          title={`You need more ${(LIMIT_LABELS[need] ?? need).toLowerCase()}`}
        >
          Plans that include more are highlighted.
        </Alert>
      )}
      <div
        className="mb-4 inline-flex rounded-lg border border-border p-1"
        role="radiogroup"
        aria-label="Billing period"
      >
        {['monthly', 'yearly'].map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={interval === k}
            onClick={() => setInterval(k)}
            className={cn(
              'rounded-md px-3 py-1.5 text-sm font-medium',
              interval === k ? 'bg-primary text-primary-foreground' : 'text-muted-foreground',
            )}
          >
            {k === 'monthly' ? 'Monthly' : 'Yearly (2 months free)'}
          </button>
        ))}
      </div>
      {!d ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {visible
              .filter((p) => !p.isAgency)
              .map((p) => {
                const isCurrent =
                  d.current.code === p.code &&
                  (d.current.interval === interval || p.prices.monthly === 0) &&
                  ['active', 'past_due', 'free'].includes(d.current.status);
                const better =
                  need &&
                  d.plans.find((x) => x.code === d.current.code)?.limits?.[need] <
                    (p.limits[need] ?? Infinity);
                const price = interval === 'yearly' ? p.prices.yearlyLabel : p.prices.monthlyLabel;
                return (
                  <Card
                    key={p.code}
                    className={cn(
                      'flex min-w-0 flex-col',
                      p.code === 'growth' && 'border-primary',
                      better && 'ring-2 ring-primary/30',
                    )}
                  >
                    <CardHeader>
                      <div className="flex items-center justify-between gap-2">
                        <CardTitle>{p.name}</CardTitle>
                        {p.code === 'growth' && <Badge>Most popular</Badge>}
                      </div>
                      <CardDescription>{p.tagline}</CardDescription>
                      <p className="pt-2">
                        <span className="text-3xl font-semibold tracking-tight">
                          {p.prices.monthly === 0 ? 'Free' : price}
                        </span>
                        {p.prices.monthly > 0 && (
                          <span className="text-sm text-muted-foreground">
                            {' '}
                            / {interval === 'yearly' ? 'year' : 'month'}
                          </span>
                        )}
                      </p>
                    </CardHeader>
                    <CardContent className="flex flex-1 flex-col gap-4">
                      <ul className="space-y-1.5 text-sm">
                        {[
                          ...p.highlights,
                          ...[growthLine(p.limits, interval), reviewLine(p.limits)].filter(Boolean),
                          ...Object.keys(SHOW)
                            .filter((k) => p.limits[k])
                            .slice(0, 5)
                            .map((k) => feature(k, p.limits[k])),
                        ].map((h) => (
                          <li key={h} className="flex gap-2">
                            <Check className="mt-0.5 size-4 shrink-0 text-success" />
                            <span className="min-w-0">{h}</span>
                          </li>
                        ))}
                      </ul>
                      <div className="mt-auto">
                        {isCurrent ? (
                          <Button variant="outline" className="w-full" disabled>
                            Your plan
                          </Button>
                        ) : (
                          <Button
                            className="w-full"
                            variant={p.code === 'growth' ? 'default' : 'outline'}
                            onClick={() => setChosen(p)}
                          >
                            {p.prices.monthly === 0
                              ? 'Switch to Free'
                              : d.current.status === 'trialing' && d.current.code === p.code
                                ? `Keep ${p.name}`
                                : `Choose ${p.name}`}
                          </Button>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
          </div>
          {agencyPlan && (
            <Card className="mt-4">
              <CardContent className="flex flex-col items-start gap-4 pt-5 sm:flex-row sm:items-center">
                <Sparkles className="size-6 text-primary" />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">
                    {agencyPlan.name}: {agencyPlan.tagline}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {agencyPlan.highlights.join(' · ')} ·{' '}
                    {interval === 'yearly'
                      ? agencyPlan.prices.yearlyLabel
                      : agencyPlan.prices.monthlyLabel}{' '}
                    / {interval === 'yearly' ? 'year' : 'month'}
                  </p>
                </div>
                <Button variant="outline" disabled={isAgency} onClick={() => setChosen(agencyPlan)}>
                  {isAgency ? 'Your plan' : 'Choose Agency'}
                </Button>
              </CardContent>
            </Card>
          )}
          <p className="mt-4 text-xs text-muted-foreground">
            Prices in {d.currency}. Taxes are added where required. Paystack, Flutterwave and Stripe
            process payments; we never see your card number.
          </p>
        </>
      )}
      {chosen && (
        <Checkout
          workspace={workspace}
          plan={chosen}
          interval={chosen.prices.monthly === 0 ? 'monthly' : interval}
          current={d.current.status !== 'free'}
          onClose={() => setChosen(null)}
        />
      )}
    </div>
  );
}
