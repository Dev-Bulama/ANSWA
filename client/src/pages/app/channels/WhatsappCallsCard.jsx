import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ExternalLink, PhoneCall, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Alert, Badge, ErrorState, Skeleton } from '@/components/ui/misc';

const BADGE = {
  on: ['success', 'On'],
  off: ['secondary', 'Off'],
  signup: ['warning', 'Finish Meta signup'],
  activating: ['warning', 'Turning on'],
};

/** WhatsApp calls answered by the AI receptionist (D-178). */
export default function WhatsappCallsCard({ ch, canManage }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const key = ['whatsapp-calls', workspace.id, ch.id];
  const path = `/w/${workspace.id}/channels/${ch.id}/whatsapp-calls`;
  const q = useQuery({ queryKey: key, queryFn: () => api.get(path) });
  const done = (data) => qc.setQueryData(key, data);
  const start = useMutation({
    mutationFn: () => api.post(path),
    onSuccess: (data) => {
      done(data);
      if (data.on) toast.success('WhatsApp calls are on');
    },
    onError: (e) => toast.error(e.message),
  });
  const stop = useMutation({
    mutationFn: () => api.delete(path),
    onSuccess: (data) => {
      done(data);
      toast.success('WhatsApp calls are off');
    },
    onError: (e) => toast.error(e.message),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data) return <Skeleton className="h-48" />;
  const s = q.data;
  const [variant, label] = BADGE[s.state] ?? BADGE.off;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <PhoneCall className="size-5 text-primary" /> WhatsApp calls
          <Badge variant={variant}>{label}</Badge>
        </CardTitle>
        <CardDescription>
          Customers tap the call button in your WhatsApp chat and your AI receptionist answers: it
          answers questions, takes bookings and messages, and passes the call to you when needed.
          Every call shows up in your call log with a transcript.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!s.available && (
          <Alert variant="warning" title="Not available yet">
            WhatsApp calls aren’t set up on this platform yet. Please contact support.
          </Alert>
        )}
        {s.state === 'signup' && s.signupUrl && (
          <Alert variant="info" title="One more step: confirm your number with Meta">
            <p className="text-sm">
              Open the link, log in with the Facebook account that manages your WhatsApp, and choose
              this same business and number ({s.number}). Then come back and press “Check again”.
            </p>
            <a
              href={s.signupUrl}
              target="_blank"
              rel="noreferrer"
              className={buttonVariants({ size: 'sm', className: 'mt-2' })}
            >
              <ExternalLink className="size-4" /> Open Meta signup
            </a>
          </Alert>
        )}
        {s.lastError && (
          <Alert variant="warning" title="Not on yet">
            {s.lastError}
          </Alert>
        )}
        {s.on && (
          <p className="text-sm">
            Calls to <b>{s.number}</b> on WhatsApp are answered by your AI receptionist. Change how
            it answers in{' '}
            <Link className="underline" to={wsPath(workspace, 'receptionist/settings')}>
              Receptionist settings
            </Link>
            .
          </p>
        )}
        {!s.outboundAllowed && (
          <p className="text-xs text-muted-foreground">
            In your country Meta lets customers call you on WhatsApp, but businesses can’t start
            WhatsApp calls. Call-backs go out from your phone line instead.
          </p>
        )}
        {canManage && s.available && (
          <div className="flex flex-wrap gap-2">
            {s.state === 'off' && (
              <Button onClick={() => start.mutate()} loading={start.isPending}>
                <PhoneCall className="size-4" /> Turn on WhatsApp calls
              </Button>
            )}
            {(s.state === 'signup' || s.state === 'activating') && (
              <Button onClick={() => start.mutate()} loading={start.isPending}>
                <RefreshCw className="size-4" /> Check again
              </Button>
            )}
            {s.state !== 'off' && (
              <Button variant="outline" onClick={() => stop.mutate()} loading={stop.isPending}>
                Turn off
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
