import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, Copy, Pause, Play, X } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/utils';
const formatDateTime = (d) => formatDate(d, { time: true });
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Select } from '@/components/ui/form';
import { Alert, Badge, ErrorState, PageHeader, Skeleton, Stat } from '@/components/ui/misc';
import { Pagination, Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { CampaignStatus, CHANNEL_LABEL, pct } from './common';

const R_STATUS = {
  queued: 'Queued',
  deferred: 'Waiting (quiet hours)',
  sent: 'Sent',
  delivered: 'Delivered',
  read: 'Read',
  failed: 'Failed',
  skipped: 'Skipped',
};

function Funnel({ s, email }) {
  const steps = [
    ['Sent', s.sent],
    ['Delivered', s.delivered],
    [email ? 'Opened' : 'Read', s.read],
    ['Clicked', s.clicked],
    ['Replied', s.replied],
  ];
  const max = Math.max(1, s.sent);
  return (
    <ul className="space-y-2" aria-label="Delivery funnel">
      {steps.map(([l, n]) => (
        <li key={l} className="grid grid-cols-[6rem_minmax(0,1fr)_4rem] items-center gap-3 text-sm">
          <span className="text-muted-foreground">{l}</span>
          <span className="h-3 overflow-hidden rounded-full bg-muted">
            <span
              className="block h-full rounded-full bg-primary"
              style={{ width: `${(n / max) * 100}%` }}
            />
          </span>
          <span className="text-right tabular-nums">{n.toLocaleString()}</span>
        </li>
      ))}
    </ul>
  );
}

function Recipients({ workspace, id }) {
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: ['campaign-recipients', workspace.id, id, status, page],
    queryFn: () =>
      api.get(
        `/w/${workspace.id}/campaigns/${id}/recipients?page=${page}${status ? `&status=${status}` : ''}`,
      ),
  });
  return (
    <Card className="min-w-0">
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle>Recipients</CardTitle>
        <Select
          aria-label="Filter recipients"
          className="w-44"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
        >
          <option value="">Everyone</option>
          {Object.entries(R_STATUS).map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
          <option value="clicked">Clicked</option>
          <option value="replied">Replied</option>
        </Select>
      </CardHeader>
      <CardContent>
        {q.error ? (
          <ErrorState error={q.error} onRetry={q.refetch} />
        ) : !q.data ? (
          <Skeleton className="h-40" />
        ) : !q.data.recipients.length ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No recipients here.</p>
        ) : (
          <>
            <Table>
              <THead>
                <TR>
                  <TH>Contact</TH>
                  <TH className="hidden sm:table-cell">Variant</TH>
                  <TH>Status</TH>
                  <TH className="hidden md:table-cell">Activity</TH>
                </TR>
              </THead>
              <TBody>
                {q.data.recipients.map((r, i) => (
                  <TR key={`${r.contact.id}-${i}`}>
                    <TD className="max-w-48">
                      <Link
                        className="block truncate font-medium hover:underline"
                        to={wsPath(workspace, `contacts/${r.contact.id}`)}
                      >
                        {r.contact.name || r.address}
                      </Link>
                      <span className="block truncate text-xs text-muted-foreground">
                        {r.address}
                      </span>
                    </TD>
                    <TD className="hidden sm:table-cell">{r.variant}</TD>
                    <TD>
                      <Badge
                        variant={
                          r.status === 'failed'
                            ? 'danger'
                            : r.status === 'skipped'
                              ? 'secondary'
                              : ['read', 'delivered'].includes(r.status)
                                ? 'success'
                                : 'default'
                        }
                      >
                        {R_STATUS[r.status] ?? r.status}
                      </Badge>
                      {r.reason && (
                        <span className="mt-0.5 block text-xs text-muted-foreground">
                          {r.reason}
                        </span>
                      )}
                    </TD>
                    <TD className="hidden text-xs text-muted-foreground md:table-cell">
                      {[
                        r.clickedAt && 'Clicked',
                        r.repliedAt && 'Replied',
                        r.unsubscribedAt && 'Unsubscribed',
                      ]
                        .filter(Boolean)
                        .join(' · ') || (r.sentAt ? formatDateTime(r.sentAt) : '—')}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
            <Pagination page={page} per={50} total={q.data.total} onPage={setPage} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

export default function CampaignDetail() {
  const { campaignId } = useParams();
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [cancelling, setCancelling] = useState(false);
  const q = useQuery({
    queryKey: ['campaign', workspace.id, campaignId],
    queryFn: () => api.get(`/w/${workspace.id}/campaigns/${campaignId}`),
    refetchInterval: (query) =>
      ['sending', 'scheduled'].includes(query.state.data?.campaign?.status) ? 5000 : false,
  });
  const act = useMutation({
    mutationFn: (a) => api.post(`/w/${workspace.id}/campaigns/${campaignId}/${a}`),
    onSuccess: (r, a) => {
      qc.invalidateQueries({ queryKey: ['campaigns', workspace.id] });
      setCancelling(false);
      if (a === 'duplicate') {
        toast.success('Copied as a new draft');
        nav(wsPath(workspace, `campaigns/${r.campaign.id}/edit`));
      } else
        qc.setQueryData(['campaign', workspace.id, campaignId], (old) => ({
          campaign: { ...old.campaign, ...r.campaign },
        }));
    },
    onError: (err) => toast.error(err.message),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />;
  const c = q.data.campaign;
  const s = c.stats;
  const ab = c.variants.length > 1;
  return (
    <div>
      <Link
        to={wsPath(workspace, 'campaigns')}
        className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Campaigns
      </Link>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            {c.name} <CampaignStatus value={c.status} />
          </span>
        }
        description={`${CHANNEL_LABEL[c.channelType]}${c.channel && c.channel.name !== CHANNEL_LABEL[c.channelType] ? ` from ${c.channel.name}` : ''} · ${c.startedAt ? `started ${formatDateTime(c.startedAt)}` : c.scheduledAt ? `scheduled for ${formatDateTime(c.scheduledAt)}` : 'not sent yet'}`}
        actions={
          <div className="flex flex-wrap gap-2">
            {c.status === 'draft' && (
              <Link to={wsPath(workspace, `campaigns/${c.id}/edit`)} className={buttonVariants()}>
                Continue editing
              </Link>
            )}
            {c.status === 'sending' && (
              <Button
                variant="outline"
                onClick={() => act.mutate('pause')}
                loading={act.isPending && act.variables === 'pause'}
              >
                <Pause className="size-4" /> Pause
              </Button>
            )}
            {c.status === 'paused' && (
              <Button
                variant="outline"
                onClick={() => act.mutate('resume')}
                loading={act.isPending && act.variables === 'resume'}
              >
                <Play className="size-4" /> Resume
              </Button>
            )}
            {['scheduled', 'sending', 'paused'].includes(c.status) && (
              <Button variant="outline" onClick={() => setCancelling(true)}>
                <X className="size-4" /> Cancel
              </Button>
            )}
            <Button
              variant="outline"
              onClick={() => act.mutate('duplicate')}
              loading={act.isPending && act.variables === 'duplicate'}
            >
              <Copy className="size-4" /> Duplicate
            </Button>
          </div>
        }
      />
      {c.status === 'paused' && c.pauseReason && (
        <Alert variant="warning" title="Paused automatically" className="mb-4">
          {c.pauseReason}
        </Alert>
      )}
      {c.channelType === 'email' && c.sentFrom && (
        <p className="mb-3 text-sm text-muted-foreground">Sent from {c.sentFrom}</p>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="Sent"
          value={s.sent.toLocaleString()}
          hint={s.pending ? `${s.pending} still to send` : `of ${s.recipients} recipients`}
        />
        {c.channelType === 'email' ? (
          <Stat
            label="Opened"
            value={pct(s.openRate)}
            hint={`${s.delivered} delivered · ${s.bounced} bounced`}
          />
        ) : (
          <Stat label="Delivered" value={pct(s.deliveryRate)} hint={`${s.delivered} people`} />
        )}
        <Stat
          label="Clicked"
          value={pct(s.clickRate)}
          hint={`${s.replied} replied (${pct(s.replyRate)})`}
        />
        <Stat
          label="Revenue"
          value={s.attribution.revenueLabel}
          hint={`${s.attribution.orders} orders · ${s.attribution.bookings} bookings in ${s.attribution.days} days`}
        />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Funnel</CardTitle>
            <CardDescription>
              {s.unsubscribed ? `${s.unsubscribed} unsubscribed · ` : ''}
              {s.bounced ? `${s.bounced} bounced · ` : ''}
              {s.complained ? `${s.complained} marked as spam · ` : ''}
              {s.failed} failed
              {c.channelType === 'email' &&
                ' · Opens are approximate: some mail apps open every email, others block images.'}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Funnel s={s} email={c.channelType === 'email'} />
          </CardContent>
        </Card>
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>{ab ? 'A/B results' : 'Message'}</CardTitle>
            {ab && (
              <CardDescription>Variant B went to {c.abSplit}% of the audience.</CardDescription>
            )}
          </CardHeader>
          <CardContent>
            {ab ? (
              <Table>
                <THead>
                  <TR>
                    <TH>Variant</TH>
                    <TH>Sent</TH>
                    <TH>Read</TH>
                    <TH>Clicked</TH>
                    <TH>Replied</TH>
                  </TR>
                </THead>
                <TBody>
                  {c.variants.map((v) => {
                    const b = s.byVariant[v.key];
                    const r = (n) => (b.sent ? pct((n / b.sent) * 100) : '—');
                    return (
                      <TR key={v.key}>
                        <TD className="font-medium">{v.key}</TD>
                        <TD>{b.sent}</TD>
                        <TD>{r(b.read)}</TD>
                        <TD>{r(b.clicked)}</TD>
                        <TD>{r(b.replied)}</TD>
                      </TR>
                    );
                  })}
                </TBody>
              </Table>
            ) : (
              <p className="rounded-lg bg-muted/60 p-3 text-sm whitespace-pre-wrap break-words">
                {c.variants[0]?.body || (c.variants[0]?.templateId ? 'WhatsApp template' : '—')}
              </p>
            )}
            {Object.keys(s.skippedReasons).length > 0 && (
              <div className="mt-4">
                <p className="mb-1 text-sm font-medium">Skipped ({s.skipped})</p>
                {Object.entries(s.skippedReasons).map(([k, n]) => (
                  <div key={k} className="flex justify-between gap-2 text-sm">
                    <span className="min-w-0 truncate text-muted-foreground">{k}</span>
                    <span className="shrink-0 tabular-nums">{n}</span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
      {c.status !== 'draft' && (
        <div className="mt-4">
          <Recipients workspace={workspace} id={c.id} />
        </div>
      )}
      <ConfirmDialog
        open={cancelling}
        onClose={() => setCancelling(false)}
        onConfirm={() => act.mutate('cancel')}
        loading={act.isPending}
        destructive
        title="Cancel this campaign?"
        description="Messages already sent stay sent. Nobody else will receive it."
        confirmLabel="Cancel campaign"
      />
    </div>
  );
}
