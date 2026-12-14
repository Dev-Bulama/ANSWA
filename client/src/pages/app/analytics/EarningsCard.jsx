import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Trophy } from 'lucide-react';
import { api } from '@/lib/api';
import { formatNumber } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/form';
import { Skeleton } from '@/components/ui/misc';

const monthName = (m) =>
  new Date(`${m}-15T00:00:00Z`).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

function Figures({ d }) {
  const items = [
    ['Orders from chats', d.orders],
    ['Bookings from chats', d.chatBookings],
    ['Customers served', d.conversations],
    ['After hours', d.afterHours],
    ['New leads', d.leads],
    ['Calls answered', d.callsAnswered],
    ['Reviews answered', d.reviewsAnswered],
    ['Hours saved', d.hoursSaved],
  ].filter(([, v]) => v);
  if (!items.length)
    return <p className="text-sm text-muted-foreground">Nothing yet this month.</p>;
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {items.map(([label, v]) => (
        <div key={label} className="min-w-0 rounded-lg bg-muted/60 p-3">
          <dt className="truncate text-xs text-muted-foreground">{label}</dt>
          <dd className="text-lg font-semibold tabular-nums">{formatNumber(v)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** D-136: "what we earned you" this month so far, the monthly reports, and the email switch. */
export default function EarningsCard() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const key = ['earnings', workspace.id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/analytics/earnings`),
  });
  const [open, setOpen] = useState(null);
  const canManage = ['owner', 'admin'].includes(workspace.role);
  if (!q.data) return <Skeleton className="h-40 rounded-xl" />;
  const { current, reports, monthlyReport } = q.data;
  const shown = reports.find((r) => r.month === open) ?? current;

  const toggle = async (on) => {
    try {
      await api.put(`/w/${workspace.id}/analytics/digest`, { monthlyReport: on });
      qc.setQueryData(key, (old) => ({ ...old, monthlyReport: on }));
      toast.success(on ? 'Monthly report turned on' : 'Monthly report turned off');
    } catch (err) {
      toast.error(err.message);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Trophy className="size-5 text-warning" aria-hidden /> What your AI front desk earned you
        </CardTitle>
        <CardDescription>
          {shown.partial ? `${monthName(shown.month)} so far` : monthName(shown.month)}: money from
          orders and bookings that started in a chat, and the work it did for you.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="min-w-0">
          <p className="text-3xl font-semibold tracking-tight">{shown.earnedFormatted}</p>
          <p className="text-sm text-muted-foreground">
            {shown.roi && shown.roi >= 1
              ? `${shown.roi}× what you paid for your plan (${shown.planCostFormatted})`
              : shown.conversations
                ? `${shown.aiRate}% of conversations handled fully by AI`
                : 'Connect a channel to start counting.'}
          </p>
        </div>
        <Figures d={shown} />
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-pressed={!open}
            onClick={() => setOpen(null)}
            className="rounded-full border border-border px-3 py-1 text-sm aria-pressed:bg-primary aria-pressed:text-primary-foreground"
          >
            This month
          </button>
          {reports.map((r) => (
            <button
              key={r.month}
              type="button"
              aria-pressed={open === r.month}
              onClick={() => setOpen(r.month)}
              className="rounded-full border border-border px-3 py-1 text-sm aria-pressed:bg-primary aria-pressed:text-primary-foreground"
            >
              {monthName(r.month)}
            </button>
          ))}
        </div>
        {canManage && (
          <div className="flex items-center justify-between gap-3 rounded-lg bg-muted/60 p-3">
            <span className="min-w-0 text-sm">
              <span className="font-medium">Monthly report</span>
              <span className="block text-xs text-muted-foreground">
                On the 1st of each month by email, plus a short text to the owner’s verified phone.
              </span>
            </span>
            <Switch label="Monthly report" checked={monthlyReport} onChange={toggle} />
          </div>
        )}
      </CardContent>
    </Card>
  );
}
