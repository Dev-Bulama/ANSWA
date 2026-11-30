import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Megaphone, Plus } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate, formatMoney, timeAgo } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { buttonVariants } from '@/components/ui/button';
import { EmptyState, ErrorState, PageHeader, Stat } from '@/components/ui/misc';
import { Table, TableSkeleton, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { CHANNEL_LABEL, CampaignStatus, CampaignTabs, pct } from './common';

export default function Campaigns() {
  const { workspace } = useWorkspace();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const q = useQuery({
    queryKey: ['campaigns', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/campaigns`),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const list = q.data?.campaigns ?? [];
  const sent = list.filter((c) => c.status === 'sent');
  const sum = (k) => sent.reduce((s, c) => s + (c.stats?.[k] ?? 0), 0);
  const revenue = sent.reduce((s, c) => s + (c.stats?.attribution?.revenue ?? 0), 0);
  const revLabel = revenue ? formatMoney(revenue, workspace.currency) : '—';
  return (
    <div>
      <PageHeader
        title="Campaigns"
        description="Broadcasts to customers who opted in, on SMS, WhatsApp and email. See who received, clicked, replied and bought."
        actions={
          canManage && (
            <Link to={wsPath(workspace, 'campaigns/new')} className={buttonVariants()}>
              <Plus className="size-4" /> New campaign
            </Link>
          )
        }
      />
      <CampaignTabs />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Campaigns sent" value={sent.length} />
        <Stat label="Messages delivered" value={sum('delivered').toLocaleString()} />
        <Stat
          label="Replies"
          value={sum('replied').toLocaleString()}
          hint={`${sum('clicked').toLocaleString()} link clicks`}
        />
        <Stat
          label="Revenue attributed"
          value={revLabel}
          hint="Orders and bookings after a message"
        />
      </div>
      {!q.data ? (
        <TableSkeleton rows={5} cols={5} />
      ) : !list.length ? (
        <EmptyState
          icon={Megaphone}
          title="Send your first campaign"
          description="Pick an audience from your contacts, write a message (with their name), and we’ll only send to people who agreed to hear from you."
          action={
            canManage && (
              <Link to={wsPath(workspace, 'campaigns/new')} className={buttonVariants()}>
                New campaign
              </Link>
            )
          }
        />
      ) : (
        <Card className="overflow-hidden">
          <Table>
            <THead>
              <TR>
                <TH>Campaign</TH>
                <TH>Status</TH>
                <TH className="hidden md:table-cell">Recipients</TH>
                <TH className="hidden md:table-cell">Delivered</TH>
                <TH className="hidden lg:table-cell">Clicked</TH>
                <TH className="hidden lg:table-cell">Replied</TH>
                <TH className="hidden sm:table-cell text-right">Revenue</TH>
              </TR>
            </THead>
            <TBody>
              {list.map((c) => (
                <TR key={c.id}>
                  <TD className="max-w-[16rem]">
                    <Link
                      to={wsPath(
                        workspace,
                        `campaigns/${c.status === 'draft' ? `${c.id}/edit` : c.id}`,
                      )}
                      className="block min-w-0 hover:underline"
                    >
                      <span className="block truncate font-medium">{c.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {CHANNEL_LABEL[c.channelType]} ·{' '}
                        {c.status === 'scheduled' && c.scheduledAt
                          ? `sends ${formatDate(c.scheduledAt, { time: true })}`
                          : timeAgo(c.startedAt ?? c.createdAt)}
                        {c.abSplit ? ' · A/B test' : ''}
                      </span>
                    </Link>
                  </TD>
                  <TD>
                    <CampaignStatus value={c.status} />
                  </TD>
                  <TD className="hidden md:table-cell tabular-nums">
                    {c.stats?.recipients?.toLocaleString() ?? '—'}
                  </TD>
                  <TD className="hidden md:table-cell tabular-nums">
                    {c.stats?.sent ? pct(c.stats.deliveryRate) : '—'}
                  </TD>
                  <TD className="hidden lg:table-cell tabular-nums">
                    {c.stats?.sent ? pct(c.stats.clickRate) : '—'}
                  </TD>
                  <TD className="hidden lg:table-cell tabular-nums">
                    {c.stats?.sent ? c.stats.replied : '—'}
                  </TD>
                  <TD className="hidden sm:table-cell text-right tabular-nums">
                    {c.stats?.attribution?.revenue ? c.stats.attribution.revenueLabel : '—'}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </Card>
      )}
    </div>
  );
}
