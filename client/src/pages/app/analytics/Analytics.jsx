import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ArrowDownRight,
  ArrowUpRight,
  Bot,
  CalendarCheck,
  Download,
  FileText,
  MessageSquare,
  Phone,
  Reply,
  UserPlus,
} from 'lucide-react';
import { api } from '@/lib/api';
import { cn, formatMoney, formatNumber } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { buttonVariants } from '@/components/ui/button';
import { Switch } from '@/components/ui/form';
import { Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import HelpTip from '@/components/HelpTip';
import EarningsCard from './EarningsCard';
import SatisfactionCard from './SatisfactionCard';

const RANGES = [
  ['7d', '7 days'],
  ['30d', '30 days'],
  ['90d', '90 days'],
];
const CHANNEL_LABEL = {
  web: 'Website chat',
  whatsapp: 'WhatsApp',
  sms: 'SMS',
  telegram: 'Telegram',
  line: 'LINE',
  viber: 'Viber',
  messenger: 'Messenger',
  instagram: 'Instagram',
  voice: 'Phone',
  email: 'Email',
  shop: 'Shop page',
  dashboard: 'Added by team',
  widget: 'Website chat',
};

function Change({ value }) {
  if (!value) return <span className="text-xs text-muted-foreground">same as before</span>;
  const up = value > 0;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-0.5 text-xs font-medium',
        up ? 'text-success' : 'text-danger',
      )}
    >
      <Icon className="size-3.5" aria-hidden />
      {Math.abs(value)}% vs previous period
    </span>
  );
}

function Kpi({ icon: Icon, label, value, change, hint }) {
  return (
    <Card className="min-w-0 p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{label}</p>
        <Icon className="size-4 text-muted-foreground" aria-hidden />
      </div>
      <p className="mt-2 text-2xl font-semibold tracking-tight">{value}</p>
      <div className="mt-1">
        {change !== undefined ? (
          <Change value={change} />
        ) : (
          hint && <span className="text-xs text-muted-foreground">{hint}</span>
        )}
      </div>
    </Card>
  );
}

export default function Analytics() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [range, setRange] = useState('30d');
  const key = ['analytics', workspace.id, range];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/analytics?range=${range}`),
  });
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const base = `/api/w/${workspace.id}/analytics`;

  const toggleDigest = async (on) => {
    try {
      const r = await api.put(`/w/${workspace.id}/analytics/digest`, { weeklyDigest: on });
      qc.setQueryData(key, (old) => ({ ...old, digest: r.digest }));
      toast.success(on ? 'Weekly email turned on' : 'Weekly email turned off');
    } catch (err) {
      toast.error(err.message);
    }
  };

  const header = (
    <PageHeader
      title="Analytics"
      description="What your AI front desk brought in: revenue first, then conversations, leads and what customers ask."
      actions={
        <>
          <div
            className="inline-flex rounded-lg border border-border p-0.5"
            role="group"
            aria-label="Period"
          >
            {RANGES.map(([k, label]) => (
              <button
                key={k}
                type="button"
                aria-pressed={range === k}
                onClick={() => setRange(k)}
                className={cn(
                  'rounded-md px-3 py-1.5 text-sm',
                  range === k
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <a
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
            href={`${base}/export.csv?range=${range}`}
          >
            <Download /> CSV
          </a>
          <a
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
            href={`${base}/report.pdf?range=${range}`}
          >
            <FileText /> PDF report
          </a>
        </>
      }
    />
  );

  if (q.error)
    return (
      <div>
        {header}
        <ErrorState error={q.error} onRetry={q.refetch} />
      </div>
    );
  if (!q.data)
    return (
      <div className="space-y-4">
        {header}
        <Skeleton className="h-40 rounded-xl" />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-28 rounded-xl" />
          ))}
        </div>
      </div>
    );

  const { overview: o, questions: qs, digest } = q.data;
  const cur = o.currency;
  const k = o.kpis;
  const chartData = o.series.map((s) => ({ ...s, revenueMajor: s.revenue / 100 }));
  const channels = Object.entries(o.revenue.byChannel).sort((a, b) => b[1] - a[1]);
  const viaChatPct = o.revenue.total ? Math.round((o.revenue.viaChat / o.revenue.total) * 100) : 0;

  return (
    <div className="space-y-6">
      {header}

      <EarningsCard />

      <Card>
        <CardHeader className="flex-row flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <CardDescription className="flex items-center gap-1">
              Revenue{' '}
              <HelpTip text="Paid orders and booking deposits in this period, in your main currency." />
            </CardDescription>
            <p className="mt-1 text-3xl font-semibold tracking-tight">
              {formatMoney(o.revenue.total, cur)}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-3">
              <Change value={o.revenue.change} />
              <span className="text-xs text-muted-foreground">
                {formatMoney(o.revenue.viaChat, cur)} ({viaChatPct}%) came through chat ·{' '}
                {o.revenue.orders} order
                {o.revenue.orders === 1 ? '' : 's'}
              </span>
            </div>
          </div>
          {channels.length > 0 && (
            <ul className="min-w-0 space-y-1 text-sm" aria-label="Revenue by channel">
              {channels.slice(0, 4).map(([ch, amount]) => (
                <li key={ch} className="flex justify-between gap-6">
                  <span className="text-muted-foreground">{CHANNEL_LABEL[ch] ?? ch}</span>
                  <span className="font-medium">{formatMoney(amount, cur, { compact: true })}</span>
                </li>
              ))}
            </ul>
          )}
        </CardHeader>
        <CardContent>
          <div className="h-56" aria-label="Revenue per day chart" role="img">
            <ResponsiveContainer>
              <AreaChart data={chartData} margin={{ top: 8, right: 8, bottom: 0, left: -8 }}>
                <defs>
                  <linearGradient id="rev" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--primary)" stopOpacity={0.35} />
                    <stop offset="100%" stopColor="var(--primary)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                <XAxis
                  dataKey="date"
                  tickFormatter={(d) => d.slice(5)}
                  tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                  tickLine={false}
                  axisLine={false}
                  minTickGap={24}
                />
                <YAxis
                  tickFormatter={(v) => formatMoney(v * 100, cur, { compact: true })}
                  tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                  tickLine={false}
                  axisLine={false}
                  width={64}
                />
                <Tooltip
                  formatter={(v, name) =>
                    name === 'revenueMajor' ? [formatMoney(v * 100, cur), 'Revenue'] : [v, name]
                  }
                  contentStyle={{
                    background: 'var(--card)',
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="revenueMajor"
                  stroke="var(--primary)"
                  fill="url(#rev)"
                  strokeWidth={2}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi
          icon={MessageSquare}
          label="Conversations"
          value={formatNumber(k.conversations.value)}
          change={k.conversations.change}
        />
        <Kpi
          icon={Bot}
          label="Handled fully by AI"
          value={`${k.aiResolved.rate}%`}
          hint={`${formatNumber(k.aiResolved.value)} chats with no handover · ${formatNumber(k.aiReplies)} AI replies`}
        />
        <Kpi
          icon={UserPlus}
          label="New contacts"
          value={formatNumber(k.leads.value)}
          change={k.leads.change}
        />
        <Kpi
          icon={CalendarCheck}
          label="Bookings"
          value={formatNumber(k.bookings.value)}
          change={k.bookings.change}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>What customers ask about</CardTitle>
            <CardDescription>{formatNumber(qs.asked)} questions, grouped by topic.</CardDescription>
          </CardHeader>
          <CardContent>
            {!qs.topics.length ? (
              <p className="text-sm text-muted-foreground">No questions in this period yet.</p>
            ) : (
              <ul className="space-y-3">
                {qs.topics.map((t) => (
                  <li key={t.label} className="min-w-0">
                    <div className="flex justify-between gap-3 text-sm">
                      <span className="min-w-0 truncate font-medium">{t.label}</span>
                      <span className="shrink-0 text-muted-foreground">
                        {t.count} · {t.share}%
                      </span>
                    </div>
                    <div className="mt-1 h-2 rounded-full bg-muted">
                      <div
                        className="h-2 rounded-full bg-primary"
                        style={{ width: `${Math.max(3, t.share)}%` }}
                      />
                    </div>
                    {t.examples[0] && (
                      <p className="mt-1 truncate text-xs text-muted-foreground">
                        “{t.examples[0]}”
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              Questions your assistant couldn’t answer
              {qs.unanswered.length > 0 && <Badge variant="warning">{qs.unanswered.length}</Badge>}
            </CardTitle>
            <CardDescription>
              Answer each once and your assistant knows it next time.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {!qs.unanswered.length ? (
              <EmptyState
                icon={Bot}
                title="Nothing to teach"
                description="Your assistant answered everything in this period."
              />
            ) : (
              <ul className="divide-y divide-border">
                {qs.unanswered.slice(0, 8).map((u) => (
                  <li key={u.id} className="flex min-w-0 items-center gap-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm">{u.question}</p>
                      <p className="text-xs text-muted-foreground">Asked {u.count}×</p>
                    </div>
                    <Link
                      to={wsPath(workspace, `bots/${u.botId}/unanswered`)}
                      className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'shrink-0')}
                    >
                      <Reply /> Add answer
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Most asked questions</CardTitle>
          </CardHeader>
          <CardContent>
            {!qs.top.length ? (
              <p className="text-sm text-muted-foreground">No questions yet.</p>
            ) : (
              <ol className="space-y-1.5">
                {qs.top.slice(0, 10).map((t, i) => (
                  <li key={i} className="flex min-w-0 gap-3 text-sm">
                    <span className="w-5 shrink-0 text-right text-muted-foreground">{i + 1}.</span>
                    <span className="min-w-0 flex-1 truncate">{t.question}</span>
                    <span className="shrink-0 text-muted-foreground">{t.count}×</span>
                  </li>
                ))}
              </ol>
            )}
          </CardContent>
        </Card>
        {o.satisfaction && <SatisfactionCard s={o.satisfaction} workspace={workspace} />}
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Where conversations come from</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {!o.channels.length ? (
              <p className="text-sm text-muted-foreground">No conversations yet.</p>
            ) : (
              <ul className="space-y-1.5 text-sm">
                {o.channels
                  .sort((a, b) => b.count - a.count)
                  .map((c) => (
                    <li key={c.type} className="flex justify-between gap-3">
                      <span>{CHANNEL_LABEL[c.type] ?? c.type}</span>
                      <span className="font-medium">{formatNumber(c.count)}</span>
                    </li>
                  ))}
              </ul>
            )}
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Phone className="size-4" /> {formatNumber(k.calls)} phone calls answered
            </p>
            {canManage && (
              <div className="flex items-center justify-between gap-3 rounded-lg bg-muted/60 p-3">
                <span className="min-w-0 text-sm">
                  <span className="font-medium">Weekly email</span>
                  <span className="block text-xs text-muted-foreground">
                    A short summary every Monday morning to owners and admins.
                  </span>
                </span>
                <Switch
                  label="Weekly email"
                  checked={digest.weeklyDigest}
                  onChange={toggleDigest}
                />
              </div>
            )}
          </CardContent>
        </Card>
      </div>
      {canManage && (
        <p className="text-xs text-muted-foreground">
          Want this data in another tool? Use the{' '}
          <Link className="underline" to={wsPath(workspace, 'integrations')}>
            developer API
          </Link>{' '}
          or{' '}
          <a className="underline" href={`${base}/export.csv?range=90d`}>
            download 90 days as CSV
          </a>
          .
        </p>
      )}
    </div>
  );
}
