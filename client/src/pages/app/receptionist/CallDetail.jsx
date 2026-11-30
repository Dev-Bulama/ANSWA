import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, CalendarCheck, MessageSquare, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';
import { cn, formatDate } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Badge, ErrorState, Skeleton } from '@/components/ui/misc';
import { Outcome, ScoreBadge, duration, phone } from './common';

const SENTIMENT = {
  positive: ['success', '🙂 Positive'],
  neutral: ['secondary', 'Neutral'],
  negative: ['danger', '🙁 Negative'],
};
const FIELDS = [
  ['name', 'Name'],
  ['reason', 'Reason'],
  ['address', 'Address'],
  ['email', 'Email'],
  ['budget', 'Budget'],
  ['timeline', 'Timeline'],
  ['message', 'Message for you'],
  ['callbackNumber', 'Call back on'],
];

export default function CallDetail() {
  const { callId } = useParams();
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['call', workspace.id, callId],
    queryFn: () => api.get(`/w/${workspace.id}/receptionist/calls/${callId}`),
  });
  const re = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/receptionist/calls/${callId}/reanalyze`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['call', workspace.id, callId] });
      toast.success('Summary refreshed');
    },
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const c = q.data?.call;
  const who = c
    ? (c.contact?.name ?? c.captured?.name ?? phone(c.direction === 'inbound' ? c.from : c.to))
    : '';
  return (
    <div className="mx-auto max-w-5xl">
      <Link
        to={wsPath(workspace, 'receptionist')}
        className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> All calls
      </Link>
      {!c ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className="truncate text-2xl font-semibold tracking-tight">{who}</h1>
              <p className="text-sm text-muted-foreground">
                {c.direction === 'inbound' ? 'Called' : 'Called by us'}{' '}
                {new Intl.DateTimeFormat('en-GB', {
                  timeZone: workspace.timezone || 'UTC',
                  dateStyle: 'medium',
                  timeStyle: 'short',
                }).format(new Date(c.startedAt))}{' '}
                · {duration(c.durationS)}
                {c.afterHours ? ' · after hours' : ''}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Outcome value={c.outcome} />
              {c.urgency === 'high' && <Badge variant="danger">Urgent</Badge>}
              <ScoreBadge score={c.leadScore} />
              {c.sentiment && (
                <Badge variant={SENTIMENT[c.sentiment][0]}>{SENTIMENT[c.sentiment][1]}</Badge>
              )}
            </div>
          </div>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
            <div className="min-w-0 space-y-4">
              <Card>
                <CardHeader className="flex-row items-center justify-between gap-2">
                  <CardTitle>Summary</CardTitle>
                  {['owner', 'admin', 'agent'].includes(workspace.role) && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => re.mutate()}
                      disabled={re.isPending}
                    >
                      <RefreshCw className={cn('size-4', re.isPending && 'animate-spin')} /> Refresh
                    </Button>
                  )}
                </CardHeader>
                <CardContent className="space-y-3">
                  <p>{c.summary ?? 'The summary appears a few seconds after the call ends.'}</p>
                  {c.nextStep && (
                    <p className="rounded-lg bg-muted/60 p-3 text-sm">
                      <b>Next step:</b> {c.nextStep}
                    </p>
                  )}
                  {c.recordingUrl && (
                    <audio
                      controls
                      preload="none"
                      src={c.recordingUrl}
                      className="w-full"
                      aria-label="Call recording"
                    >
                      <track kind="captions" />
                    </audio>
                  )}
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>Transcript</CardTitle>
                </CardHeader>
                <CardContent>
                  {!c.transcript.length ? (
                    <p className="text-sm text-muted-foreground">
                      No conversation was recorded for this call.
                    </p>
                  ) : (
                    <ol className="space-y-2" aria-label="Transcript">
                      {c.transcript.map((t, i) => (
                        <li
                          key={i}
                          className={cn(
                            'flex',
                            t.role === 'caller' ? 'justify-end' : 'justify-start',
                          )}
                        >
                          <div
                            className={cn(
                              'max-w-[85%] rounded-2xl px-3 py-2 text-sm',
                              t.role === 'caller'
                                ? 'bg-primary text-primary-foreground'
                                : 'bg-muted',
                            )}
                          >
                            <span className="sr-only">
                              {t.role === 'caller' ? 'Caller: ' : 'Assistant: '}
                            </span>
                            {t.text}
                          </div>
                        </li>
                      ))}
                    </ol>
                  )}
                </CardContent>
              </Card>
            </div>
            <div className="min-w-0 space-y-4">
              <Card>
                <CardHeader>
                  <CardTitle>What we captured</CardTitle>
                </CardHeader>
                <CardContent>
                  <dl className="space-y-2 text-sm">
                    <div>
                      <dt className="text-muted-foreground">Phone</dt>
                      <dd>{phone(c.direction === 'inbound' ? c.from : c.to)}</dd>
                    </div>
                    {FIELDS.filter(([k]) => c.captured?.[k]).map(([k, l]) => (
                      <div key={k}>
                        <dt className="text-muted-foreground">{l}</dt>
                        <dd className="break-words">{c.captured[k]}</dd>
                      </div>
                    ))}
                    {c.transferredTo && (
                      <div>
                        <dt className="text-muted-foreground">Transferred to</dt>
                        <dd>{phone(c.transferredTo)}</dd>
                      </div>
                    )}
                    {c.textBackAt && (
                      <div>
                        <dt className="text-muted-foreground">Text-back sent</dt>
                        <dd>{formatDate(c.textBackAt, { time: true })}</dd>
                      </div>
                    )}
                  </dl>
                </CardContent>
              </Card>
              <div className="flex flex-col gap-2">
                {c.booking && (
                  <Link
                    to={wsPath(workspace, `bookings/${c.booking.id}`)}
                    className={buttonVariants({ variant: 'outline' })}
                  >
                    <CalendarCheck className="size-4" /> View booking
                  </Link>
                )}
                {c.contact && (
                  <Link
                    to={wsPath(workspace, `contacts/${c.contact.id}`)}
                    className={buttonVariants({ variant: 'outline' })}
                  >
                    Open contact
                  </Link>
                )}
                {c.conversationId && (
                  <Link
                    to={wsPath(workspace, `inbox/${c.conversationId}`)}
                    className={buttonVariants({ variant: 'outline' })}
                  >
                    <MessageSquare className="size-4" /> Open conversation
                  </Link>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
