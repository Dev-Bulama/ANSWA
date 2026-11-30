import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  MessageSquareReply,
  Phone,
  PhoneCall,
  PhoneIncoming,
  Search,
} from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { buttonVariants } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { Alert, EmptyState, ErrorState, PageHeader, Stat } from '@/components/ui/misc';
import { Pagination, Table, TableSkeleton, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { OUTCOMES, Outcome, ReceptionistTabs, ScoreBadge, duration, phone } from './common';

export default function Calls() {
  const { workspace } = useWorkspace();
  const [outcome, setOutcome] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const base = useQuery({
    queryKey: ['receptionist', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/receptionist`),
  });
  const stats = useQuery({
    queryKey: ['receptionist-analytics', workspace.id, 30],
    queryFn: () => api.get(`/w/${workspace.id}/receptionist/analytics?days=30`),
  });
  const calls = useQuery({
    queryKey: ['calls', workspace.id, outcome, q, page],
    queryFn: () =>
      api.get(
        `/w/${workspace.id}/receptionist/calls?page=${page}${outcome ? `&outcome=${outcome}` : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`,
      ),
    placeholderData: (p) => p,
  });
  const c = stats.data?.calls;
  const noNumber = base.data && !base.data.numbers.length;
  return (
    <div>
      <PageHeader
        title="AI Receptionist"
        description="Every call your assistant answered, booked, transferred or texted back."
        actions={
          <Link
            to={wsPath(workspace, 'receptionist/test')}
            className={buttonVariants({ variant: 'outline' })}
          >
            <PhoneCall className="size-4" /> Try a test call
          </Link>
        }
      />
      <ReceptionistTabs />
      {noNumber && (
        <Alert
          title="Get your AI phone line to start taking calls"
          className="mb-4"
          action={
            <Link
              to={wsPath(workspace, 'receptionist/numbers')}
              className={buttonVariants({ size: 'sm' })}
            >
              Get my AI phone line
            </Link>
          }
        >
          One click gets your business a number (included in your plan). Keep your existing number
          by forwarding it. Until then, try the assistant with a test call.
        </Alert>
      )}
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="Calls (30 days)"
          value={c?.total ?? '—'}
          icon={PhoneIncoming}
          hint={c ? `${c.answerRate}% handled by AI` : null}
        />
        <Stat label="Booked by phone" value={c?.booked ?? '—'} icon={Phone} />
        <Stat
          label="Missed → texted back"
          value={c ? `${c.textBacks}` : '—'}
          icon={MessageSquareReply}
          hint={c ? `${c.recovered} replied` : null}
        />
        <Stat
          label="Revenue saved"
          value={stats.data?.revenueSavedLabel ?? '—'}
          hint={
            stats.data?.avgJobValue
              ? 'Bookings + recovered calls × average job'
              : 'Set your average job value in Settings'
          }
        />
      </div>
      <div className="mb-3 flex flex-wrap gap-2">
        <div className="relative min-w-0 flex-1 sm:max-w-xs">
          <Search
            className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground"
            aria-hidden
          />
          <Input
            className="pl-8"
            placeholder="Search number, name or summary"
            aria-label="Search calls"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
          />
        </div>
        <Select
          aria-label="Outcome"
          className="w-40"
          value={outcome}
          onChange={(e) => {
            setOutcome(e.target.value);
            setPage(1);
          }}
        >
          <option value="">All outcomes</option>
          {Object.entries(OUTCOMES).map(([k, [, l]]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </Select>
      </div>
      {calls.error ? (
        <ErrorState error={calls.error} onRetry={calls.refetch} />
      ) : !calls.data ? (
        <TableSkeleton rows={8} cols={5} />
      ) : !calls.data.calls.length ? (
        <EmptyState
          icon={PhoneCall}
          title={q || outcome ? 'No calls match' : 'No calls yet'}
          description={
            q || outcome
              ? 'Try another search.'
              : 'When customers call your number, each call shows up here with a summary, transcript and outcome.'
          }
        />
      ) : (
        <Card className="overflow-hidden">
          <Table>
            <THead>
              <TR>
                <TH>Caller</TH>
                <TH className="hidden md:table-cell">Summary</TH>
                <TH>Outcome</TH>
                <TH className="hidden sm:table-cell">Length</TH>
                <TH className="hidden text-right sm:table-cell">When</TH>
              </TR>
            </THead>
            <TBody>
              {calls.data.calls.map((x) => (
                <TR key={x.id}>
                  <TD className="max-w-[15rem]">
                    <Link
                      to={wsPath(workspace, `receptionist/calls/${x.id}`)}
                      className="block min-w-0 font-medium hover:underline"
                    >
                      <span className="flex items-center gap-1.5">
                        {x.urgency === 'high' && (
                          <AlertTriangle
                            className="size-4 shrink-0 text-danger"
                            aria-label="Urgent"
                          />
                        )}
                        <span className="truncate">
                          {x.contact?.name ??
                            x.captured?.name ??
                            phone(x.direction === 'inbound' ? x.from : x.to)}
                        </span>
                      </span>
                      <span className="block truncate text-xs font-normal text-muted-foreground">
                        {x.direction === 'outbound'
                          ? 'Outbound · '
                          : x.afterHours
                            ? 'After hours · '
                            : ''}
                        {phone(x.direction === 'inbound' ? x.from : x.to)}
                        <span className="sm:hidden"> · {timeAgo(x.startedAt)}</span>
                      </span>
                    </Link>
                  </TD>
                  <TD className="hidden max-w-md md:table-cell">
                    <p className="line-clamp-2 text-sm text-muted-foreground">{x.summary ?? '…'}</p>
                  </TD>
                  <TD>
                    <div className="flex flex-wrap gap-1">
                      <Outcome value={x.outcome} />
                      <span className="hidden lg:inline">
                        <ScoreBadge score={x.leadScore} />
                      </span>
                    </div>
                  </TD>
                  <TD className="hidden sm:table-cell tabular-nums">{duration(x.durationS)}</TD>
                  <TD className="hidden whitespace-nowrap text-right text-sm text-muted-foreground sm:table-cell">
                    {timeAgo(x.startedAt)}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
          <Pagination page={page} per={calls.data.per} total={calls.data.total} onPage={setPage} />
        </Card>
      )}
    </div>
  );
}
