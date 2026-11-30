import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select } from '@/components/ui/form';
import { ErrorState, PageHeader, Skeleton, Stat } from '@/components/ui/misc';
import { ReceptionistTabs, duration, msLabel } from './common';

const HOURS = [0, 3, 6, 9, 12, 15, 18, 21];

function Heatmap({ data }) {
  const max = Math.max(1, ...data.hours.flat());
  return (
    <div className="overflow-x-auto">
      <table
        className="w-full min-w-[34rem] table-fixed border-separate border-spacing-0.5 text-xs"
        aria-label="Calls by day and hour"
      >
        <thead>
          <tr>
            <th className="w-10">
              <span className="sr-only">Day</span>
            </th>
            {Array.from({ length: 24 }, (_, h) => (
              <th key={h} scope="col" className="font-normal text-muted-foreground">
                {HOURS.includes(h) ? <span>{h}</span> : <span className="sr-only">{h}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.days.map((d, i) => (
            <tr key={d}>
              <th scope="row" className="pr-1 text-left font-normal text-muted-foreground">
                {d}
              </th>
              {data.hours[i].map((n, h) => (
                <td
                  key={h}
                  title={`${d} ${h}:00 · ${n} call${n === 1 ? '' : 's'}`}
                  className="h-6 rounded-sm bg-primary"
                  data-n={n}
                  // Opacity via CSS variable keeps the colour token (light + dark).
                  ref={(el) =>
                    el?.style.setProperty('opacity', n ? String(0.15 + (0.85 * n) / max) : '0.06')
                  }
                >
                  <span className="sr-only">{n}</span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Bar({ label, value, total, tone = 'bg-primary' }) {
  const pct = total ? Math.round((value / total) * 100) : 0;
  return (
    <div>
      <div className="mb-1 flex justify-between text-sm">
        <span>{label}</span>
        <span className="tabular-nums text-muted-foreground">
          {value} · {pct}%
        </span>
      </div>
      <div className="h-2 rounded-full bg-muted">
        <div
          className={`h-2 rounded-full ${tone}`}
          ref={(el) => el?.style.setProperty('width', `${pct}%`)}
        />
      </div>
    </div>
  );
}

export default function Insights() {
  const { workspace } = useWorkspace();
  const [days, setDays] = useState(30);
  const q = useQuery({
    queryKey: ['receptionist-analytics', workspace.id, days],
    queryFn: () => api.get(`/w/${workspace.id}/receptionist/analytics?days=${days}`),
    placeholderData: (p) => p,
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const d = q.data;
  const c = d?.calls;
  return (
    <div>
      <PageHeader
        title="AI Receptionist"
        description="How your phone line is doing: answered, booked, recovered."
        actions={
          <Select
            aria-label="Period"
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            className="w-36"
          >
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
          </Select>
        }
      />
      <ReceptionistTabs />
      {!d ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Calls" value={c.total} hint={`${c.answerRate}% handled by AI`} />
            <Stat label="Booked" value={c.booked} />
            <Stat
              label="Missed calls recovered"
              value={c.recovered}
              hint={`${c.textBacks} texted back`}
            />
            <Stat
              label="Revenue saved"
              value={d.revenueSavedLabel}
              hint={
                d.avgJobValue
                  ? 'Bookings + recovered calls × average job'
                  : 'Set your average job value in Settings'
              }
            />
          </div>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <Card className="min-w-0">
              <CardHeader>
                <CardTitle>When customers call</CardTitle>
                <CardDescription>
                  Calls by day and hour ({workspace.timezone ?? 'UTC'}). After-hours calls handled:{' '}
                  {c.afterHoursHandled}.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Heatmap data={d.heatmap} />
              </CardContent>
            </Card>
            <Card className="min-w-0">
              <CardHeader>
                <CardTitle>Outcomes</CardTitle>
                <CardDescription>Average call {duration(c.avgDurationS)}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <Bar
                  label="Answered by AI"
                  value={c.answered - c.booked - c.transferred}
                  total={c.total}
                />
                <Bar label="Booked" value={c.booked} total={c.total} tone="bg-success" />
                <Bar label="Transferred" value={c.transferred} total={c.total} />
                <Bar label="Voicemail" value={c.voicemail} total={c.total} tone="bg-warning" />
                <Bar label="Missed / hung up" value={c.missed} total={c.total} tone="bg-danger" />
              </CardContent>
            </Card>
          </div>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="New leads" value={d.leads.total} />
            <Stat label="Leads contacted" value={d.leads.contacted} />
            <Stat label="Median response" value={msLabel(d.leads.medianResponseMs)} />
            <Stat label="Replied within 60 s" value={d.leads.under60s} />
          </div>
        </div>
      )}
    </div>
  );
}
