import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AlertTriangle, Building2, Mail, Skull, UserPlus, Users, TrendingUp } from 'lucide-react';
import { api } from '@/lib/api';
import { formatNumber, formatMoney } from '@/lib/utils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, ErrorState, PageHeader, Skeleton, Stat } from '@/components/ui/misc';

function SignupChart({ data }) {
  return (
    <div className="h-64 w-full">
      <ResponsiveContainer>
        <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -16 }}>
          <defs>
            <linearGradient id="sg" x1="0" y1="0" x2="0" y2="1">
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
            interval={6}
          />
          <YAxis
            allowDecimals={false}
            tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip
            contentStyle={{
              background: 'var(--card)',
              border: '1px solid var(--border)',
              borderRadius: 8,
              fontSize: 12,
            }}
            labelStyle={{ color: 'var(--foreground)' }}
          />
          <Area
            isAnimationActive={false}
            type="monotone"
            dataKey="signups"
            name="Sign-ups"
            stroke="var(--primary)"
            strokeWidth={2}
            fill="url(#sg)"
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export default function AdminDashboard() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['admin-stats'],
    queryFn: () => api.get('/admin/stats'),
  });
  if (error) return <ErrorState error={error} onRetry={refetch} />;
  const maxPlan = Math.max(1, ...(data?.planDistribution ?? []).map((p) => p.count));
  return (
    <div className="space-y-6">
      <PageHeader
        title="Platform overview"
        description="Sign-ups, workspaces and system health at a glance."
      />
      {data?.demo?.active && (
        <Alert variant="warning" title="Demo Mode is on">
          Mock providers are answering for: {data.demo.mocks.join(', ')}. Add real credentials in{' '}
          <Link to="/app/admin/settings" className="underline">
            Settings
          </Link>{' '}
          to go live.
        </Alert>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
        {isLoading ? (
          Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-24 rounded-xl" />)
        ) : (
          <>
            <Stat label="Users" value={formatNumber(data.users)} icon={Users} />
            <Stat
              label="Active workspaces"
              value={formatNumber(data.workspaces.active ?? 0)}
              hint={`${data.workspaces.suspended ?? 0} suspended`}
              icon={Building2}
            />
            <Stat label="Sign-ups (30d)" value={formatNumber(data.signups30d)} icon={UserPlus} />
            <Stat
              label="MRR"
              value={
                data.mrr.length
                  ? data.mrr
                      .map((m) => formatMoney(m.amount, m.currency, { compact: true }))
                      .join(' + ')
                  : '—'
              }
              hint="Monthly recurring revenue"
              icon={TrendingUp}
            />
            <Stat
              label="Emails sent (24h)"
              value={formatNumber(data.emails24h.sent ?? 0)}
              hint={`${data.emails24h.failed ?? 0} failed`}
              icon={Mail}
            />
            <Stat label="Errors (24h)" value={formatNumber(data.errors24h)} icon={AlertTriangle} />
            <Stat
              label="Dead jobs"
              value={formatNumber(data.jobs.dead ?? 0)}
              hint={`${data.jobs.pending ?? 0} pending`}
              icon={Skull}
            />
          </>
        )}
      </div>
      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <Card>
          <CardHeader>
            <CardTitle>Sign-ups</CardTitle>
            <CardDescription>New accounts per day, last 30 days</CardDescription>
          </CardHeader>
          <CardContent>
            {isLoading ? <Skeleton className="h-64" /> : <SignupChart data={data.signupSeries} />}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Workspaces by plan</CardTitle>
            <CardDescription>Revenue, churn and invoices are under Billing.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {isLoading
              ? [1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-8" />)
              : data.planDistribution.map((p) => (
                  <div key={p.code}>
                    <div className="mb-1 flex justify-between text-sm">
                      <span className="font-medium">{p.name}</span>
                      <span className="text-muted-foreground">{p.count}</span>
                    </div>
                    <div className="h-2 rounded-full bg-muted">
                      <div
                        className="h-2 rounded-full bg-primary"
                        style={{ width: `${(p.count / maxPlan) * 100}%` }}
                      />
                    </div>
                  </div>
                ))}
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Sign-ins (24h)</CardTitle>
        </CardHeader>
        <CardContent className="flex gap-8 text-sm">
          <p>
            <span className="text-2xl font-semibold">{data?.logins24h?.success ?? 0}</span>{' '}
            <span className="text-muted-foreground">successful</span>
          </p>
          <p>
            <span className="text-2xl font-semibold text-danger">
              {data?.logins24h?.failed ?? 0}
            </span>{' '}
            <span className="text-muted-foreground">failed</span>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
