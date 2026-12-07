import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2 } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { ToolkitTabs } from './common';
import { durationLabel } from './MonitorDetail';

const CHANNEL = {
  team: 'Team',
  email: 'Email',
  sms: 'SMS',
  whatsapp: 'WhatsApp',
  webhook: 'Webhook',
};

export default function Incidents() {
  const { workspace } = useWorkspace();
  const q = useQuery({
    queryKey: ['toolkit-incidents', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/toolkit/incidents`),
    refetchInterval: 60_000,
  });
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Website Toolkit"
        description="Find and fix SEO problems, know the moment your website goes down, and check it’s safe."
      />
      <ToolkitTabs />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !q.data ? (
        <Skeleton className="h-48" />
      ) : !q.data.incidents.length ? (
        <EmptyState
          icon={CheckCircle2}
          title="No incidents"
          description="When a monitor goes down, you’ll see what happened and who was alerted here."
        />
      ) : (
        <Card className="overflow-hidden p-0">
          <ul className="divide-y divide-border">
            {q.data.incidents.map((i) => (
              <li key={i.id} className="flex min-w-0 flex-wrap items-start gap-3 px-4 py-3">
                <Badge variant={i.resolvedAt ? 'secondary' : 'danger'} className="shrink-0">
                  {i.resolvedAt ? 'Resolved' : 'Ongoing'}
                </Badge>
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {i.monitor ? (
                      <Link
                        className="hover:underline"
                        to={wsPath(workspace, `toolkit/monitors/${i.monitor.id}`)}
                      >
                        {i.monitor.name}
                      </Link>
                    ) : (
                      'Deleted monitor'
                    )}
                    <span className="font-normal text-muted-foreground"> · {i.cause}</span>
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {formatDate(i.startedAt, { time: true })} · down {durationLabel(i.durationMin)}
                    {i.resolvedAt ? '' : ' so far'}
                    {i.escalatedAt ? ' · escalated' : ''}
                  </p>
                  {i.alerts.length > 0 && (
                    <p className="text-xs text-muted-foreground">
                      Alerted:{' '}
                      {[
                        ...new Set(
                          i.alerts
                            .flatMap((a) => a.sent ?? [])
                            .map((x) => CHANNEL[x.split(':')[0]] ?? x.split(':')[0]),
                        ),
                      ].join(', ')}
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
