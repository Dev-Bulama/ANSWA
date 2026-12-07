import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, Pause, Pencil, Play, RefreshCw, Trash2 } from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api } from '@/lib/api';
import { cn, formatDate, timeAgo } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Alert, ErrorState, Skeleton } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { MonitorState, TYPE_LABEL, pct } from './common';
import { MonitorDialog } from './Monitors';

const BAR = { up: 'bg-success', partial: 'bg-warning', down: 'bg-danger' };

export function UptimeBars({ bars }) {
  return (
    <div
      className="flex h-8 items-stretch gap-px"
      role="img"
      aria-label="Uptime for the last 90 days"
    >
      {bars.map((b) => (
        <span
          key={b.day}
          title={`${b.day}: ${b.uptime == null ? 'no data' : `${b.uptime}% up`}`}
          className={cn('min-w-0 flex-1 rounded-[1px]', b.state ? BAR[b.state] : 'bg-muted')}
        />
      ))}
    </div>
  );
}

export function durationLabel(min) {
  if (min < 1) return 'under a minute';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h ${min % 60} min`;
  return `${Math.floor(h / 24)} days`;
}

export default function MonitorDetail() {
  const { workspace } = useWorkspace();
  const { monitorId } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [days, setDays] = useState('7');
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const key = ['toolkit-monitor', workspace.id, monitorId, days];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/toolkit/monitors/${monitorId}?days=${days}`),
    refetchInterval: 60_000,
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['toolkit-monitor', workspace.id, monitorId] });
    qc.invalidateQueries({ queryKey: ['toolkit-monitors', workspace.id] });
  };
  const check = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/toolkit/monitors/${monitorId}/check`),
    onSuccess: (r) => {
      refresh();
      toast[r.monitor.state === 'down' ? 'error' : 'success'](
        r.monitor.lastError
          ? `Check failed: ${r.monitor.lastError}`
          : `Checked: ${r.monitor.lastMs ?? '–'} ms`,
      );
    },
    onError: (e) => toast.error(e.message),
  });
  const pause = useMutation({
    mutationFn: (paused) =>
      api.patch(`/w/${workspace.id}/toolkit/monitors/${monitorId}`, { paused }),
    onSuccess: refresh,
    onError: (e) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/w/${workspace.id}/toolkit/monitors/${monitorId}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['toolkit-monitors', workspace.id] });
      qc.invalidateQueries({ queryKey: ['toolkit', workspace.id] });
      nav(wsPath(workspace, 'toolkit/monitors'));
    },
  });
  if (q.isError) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data) return <Skeleton className="mx-auto h-64 max-w-5xl" />;
  const { monitor: m, series, bars, incidents, checks } = q.data;
  const paused = m.state === 'paused';
  const expiry = m.type === 'ssl' || m.type === 'domain';
  const chart = series.map((s) => ({
    at: new Date(s.at).toLocaleString(
      undefined,
      days === '1'
        ? { hour: '2-digit', minute: '2-digit' }
        : { day: 'numeric', month: 'short', hour: '2-digit' },
    ),
    ms: s.avgMs,
  }));
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <Link
        to={wsPath(workspace, 'toolkit/monitors')}
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Monitors
      </Link>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-2xl font-semibold tracking-tight">{m.name}</h1>
          <p className="truncate text-sm text-muted-foreground">
            {TYPE_LABEL[m.type]} · {m.url}
          </p>
        </div>
        <MonitorState state={m.state} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          onClick={() => check.mutate()}
          loading={check.isPending}
          disabled={paused}
        >
          <RefreshCw className="size-4" /> Check now
        </Button>
        <Button variant="outline" onClick={() => pause.mutate(!paused)} loading={pause.isPending}>
          {paused ? <Play className="size-4" /> : <Pause className="size-4" />}{' '}
          {paused ? 'Resume' : 'Pause'}
        </Button>
        <Button variant="outline" onClick={() => setEditing(true)}>
          <Pencil className="size-4" /> Edit
        </Button>
        <Button variant="ghost" onClick={() => setRemoving(true)}>
          <Trash2 className="size-4" /> Delete
        </Button>
      </div>
      {m.state === 'down' && m.lastError && (
        <Alert variant="danger" title="Down right now">
          {m.lastError}
        </Alert>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ['Last 24 hours', m.stats?.uptime.d1],
          ['Last 7 days', m.stats?.uptime.d7],
          ['Last 30 days', m.stats?.uptime.d30],
          ['Last 90 days', m.stats?.uptime.d90],
        ].map(([l, v]) => (
          <Card key={l} className="p-4">
            <p className="text-xs text-muted-foreground">{l}</p>
            <p className="text-xl font-semibold tabular-nums">{pct(v)}</p>
          </Card>
        ))}
      </div>

      {expiry && (
        <Card className="p-5">
          <p className="text-sm text-muted-foreground">
            {m.type === 'ssl' ? 'Certificate expires' : 'Domain registration expires'}
          </p>
          <p className="text-xl font-semibold">
            {m.expiresAt
              ? `${formatDate(m.expiresAt)} (${Math.max(0, Math.round((new Date(m.expiresAt) - Date.now()) / 86_400_000))} days)`
              : 'Not known yet'}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            We’ll warn you 30, 14, 7 and 1 days before.
          </p>
        </Card>
      )}

      {!expiry && (
        <Card>
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>Response time</CardTitle>
              <CardDescription>
                Hourly average
                {m.stats?.avgMs24h != null ? ` · ${m.stats.avgMs24h} ms over the last day` : ''}
              </CardDescription>
            </div>
            <Tabs
              value={days}
              onChange={setDays}
              tabs={[
                { value: '1', label: '24h' },
                { value: '7', label: '7d' },
                { value: '30', label: '30d' },
              ]}
            />
          </CardHeader>
          <CardContent>
            {chart.length ? (
              <div className="h-56">
                <ResponsiveContainer>
                  <AreaChart data={chart} margin={{ top: 4, right: 8, left: -12, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                    <XAxis
                      dataKey="at"
                      tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                      tickLine={false}
                      axisLine={false}
                      minTickGap={40}
                    />
                    <YAxis
                      unit=" ms"
                      tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                      tickLine={false}
                      axisLine={false}
                      width={64}
                    />
                    <Tooltip
                      contentStyle={{
                        background: 'var(--card)',
                        border: '1px solid var(--border)',
                        borderRadius: 8,
                        fontSize: 12,
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="ms"
                      name="Response (ms)"
                      stroke="var(--primary)"
                      fill="var(--primary)"
                      fillOpacity={0.12}
                      isAnimationActive={false}
                      strokeWidth={2}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No checks yet in this period.</p>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Last 90 days</CardTitle>
        </CardHeader>
        <CardContent>
          <UptimeBars bars={bars} />
          <div className="mt-1 flex justify-between text-xs text-muted-foreground">
            <span>90 days ago</span>
            <span>Today</span>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Incidents</CardTitle>
          </CardHeader>
          <CardContent>
            {incidents.length ? (
              <ul className="divide-y divide-border text-sm">
                {incidents.map((i) => (
                  <li key={i.id} className="py-2">
                    <p className="font-medium">
                      {i.resolvedAt
                        ? `Down for ${durationLabel(i.durationMin)}`
                        : `Down for ${durationLabel(i.durationMin)} so far`}
                    </p>
                    <p className="break-words text-muted-foreground">
                      {formatDate(i.startedAt, { time: true })} · {i.cause}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">No incidents. 🎉</p>
            )}
          </CardContent>
        </Card>
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Latest checks</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y divide-border text-sm">
              {checks.slice(0, 12).map((c, n) => (
                <li key={n} className="flex min-w-0 items-center gap-2 py-1.5">
                  <span
                    className={cn(
                      'size-2 shrink-0 rounded-full',
                      c.ok ? 'bg-success' : 'bg-danger',
                    )}
                    aria-hidden
                  />
                  <span className="shrink-0 text-muted-foreground">{timeAgo(c.at)}</span>
                  <span className="min-w-0 flex-1 truncate">
                    {c.ok ? 'OK' : c.error || 'Failed'}
                  </span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {c.status ?? ''} {c.ms != null ? `${c.ms} ms` : ''}
                  </span>
                </li>
              ))}
              {!checks.length && (
                <li className="py-1.5 text-muted-foreground">Waiting for the first check…</li>
              )}
            </ul>
          </CardContent>
        </Card>
      </div>

      {editing && <MonitorDialog monitor={m} onClose={() => setEditing(false)} />}
      <ConfirmDialog
        open={removing}
        onClose={() => setRemoving(false)}
        title={`Delete ${m.name}?`}
        description="Its history and incidents are deleted, and it disappears from your status pages."
        confirmLabel="Delete monitor"
        destructive
        loading={remove.isPending}
        onConfirm={() => remove.mutate()}
      />
    </div>
  );
}
