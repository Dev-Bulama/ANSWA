import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  Circle,
  MessagesSquare,
  Sparkles,
  TrendingUp,
  UserPlus,
  Users,
} from 'lucide-react';
import { api } from '@/lib/api';
import { formatMoney, formatDate } from '@/lib/utils';
import { useMe } from '@/hooks/useSession';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Alert, Badge, ErrorState, Skeleton, Stat } from '@/components/ui/misc';
import { buttonVariants } from '@/components/ui/button';

function greeting(tz) {
  const h = Number(
    new Intl.DateTimeFormat('en', { hour: 'numeric', hourCycle: 'h23', timeZone: tz }).format(
      new Date(),
    ),
  );
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export default function Home() {
  const { workspace } = useWorkspace();
  const { data: me } = useMe();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['overview', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/overview`),
  });
  const first = me?.user?.name?.split(' ')[0];

  if (error) return <ErrorState error={error} onRetry={refetch} />;
  const checklist = data?.checklist ?? [];
  const done = checklist.filter((c) => c.done).length;
  const pct = checklist.length ? Math.round((done / checklist.length) * 100) : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">
          {greeting(workspace.timezone)}
          {first ? `, ${first}` : ''} 👋
        </h1>
        <p className="text-sm text-muted-foreground">
          Here’s how your AI front desk is doing at {workspace.name}.
        </p>
      </div>

      {data?.keyTrial && ['owner', 'admin'].includes(workspace.role) && (
        <Alert
          variant={
            data.keyTrial.ended ? 'danger' : data.keyTrial.daysLeft <= 2 ? 'warning' : 'info'
          }
          title={
            data.keyTrial.ended
              ? 'Your free trial of the built-in AI has ended'
              : `Built-in AI: ${data.keyTrial.daysLeft} ${data.keyTrial.daysLeft === 1 ? 'day' : 'days'} left in your free trial`
          }
          action={
            <Link to={wsPath(workspace, 'settings/ai')} className={buttonVariants({ size: 'sm' })}>
              Add your AI key
            </Link>
          }
        >
          {data.keyTrial.ended
            ? 'AI replies, images and AI calls are paused. '
            : `Your assistant uses our AI keys until ${formatDate(data.keyTrial.endsAt)}. `}
          Add your own OpenAI or Anthropic key, or{' '}
          <Link to={wsPath(workspace, 'billing/plans')} className="font-medium underline">
            choose a paid plan
          </Link>
          . Need help setting it up? Contact us at {data.keyTrial.contact}.
        </Alert>
      )}

      {data?.setup && !data.setup.finished && ['owner', 'admin'].includes(workspace.role) && (
        <Card className="flex flex-col gap-4 border-primary/30 bg-primary/5 p-5 sm:flex-row sm:items-center">
          <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground">
            <Sparkles className="size-5" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <p className="font-semibold">Finish setting up your AI assistant</p>
            <p className="text-sm text-muted-foreground">
              Five quick steps: your business, your website, your look, a preview and going live.
            </p>
          </div>
          <Link to={wsPath(workspace, 'onboarding')} className={buttonVariants()}>
            Continue setup
          </Link>
        </Card>
      )}

      <Card className="overflow-hidden">
        <div className="grid gap-6 p-5 sm:grid-cols-[1fr_auto] sm:items-center">
          <div>
            <p className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
              <TrendingUp className="size-4 text-success" aria-hidden /> Revenue generated through
              the platform · last 30 days
            </p>
            {isLoading ? (
              <Skeleton className="mt-3 h-9 w-48" />
            ) : (
              <p className="mt-2 text-4xl font-bold tracking-tight">
                {formatMoney(data.metrics.revenue.value, data.metrics.revenue.currency)}
              </p>
            )}
            <p className="mt-2 text-sm text-muted-foreground">
              Orders, bookings and deposits paid through your chats and calls are counted here
              automatically.
            </p>
          </div>
          <Badge variant="secondary" className="justify-self-start sm:justify-self-end">
            Tracking starts when payments are connected
          </Badge>
        </div>
      </Card>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="Conversations"
          value={isLoading ? '…' : data.metrics.conversations}
          icon={MessagesSquare}
          hint="All channels"
        />
        <Stat
          label="Leads captured"
          value={isLoading ? '…' : data.metrics.leads}
          icon={UserPlus}
          hint="Last 30 days"
        />
        <Stat
          label="Bookings"
          value={isLoading ? '…' : data.metrics.bookings}
          icon={CalendarDays}
          hint="Last 30 days"
        />
        <Stat
          label="AI resolution rate"
          value={
            isLoading || data.metrics.aiResolutionRate == null
              ? '—'
              : `${data.metrics.aiResolutionRate}%`
          }
          icon={Sparkles}
          hint="Answered without a human"
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-3">
              <CardTitle>Get set up</CardTitle>
              <span className="text-sm text-muted-foreground">
                {done} of {checklist.length} done
              </span>
            </div>
            <div
              className="mt-2 h-2 overflow-hidden rounded-full bg-muted"
              role="progressbar"
              aria-valuenow={pct}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Setup progress"
            >
              <div
                className="h-full rounded-full bg-primary transition-all"
                style={{ width: `${pct}%` }}
              />
            </div>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <div className="space-y-3">
                {[1, 2, 3, 4].map((i) => (
                  <Skeleton key={i} className="h-10" />
                ))}
              </div>
            ) : (
              <ul className="divide-y divide-border">
                {checklist.map((item) => (
                  <li key={item.key}>
                    <Link
                      to={wsPath(workspace, item.href)}
                      className="flex items-center gap-3 py-3 text-sm hover:text-primary"
                    >
                      {item.done ? (
                        <CheckCircle2 className="size-5 shrink-0 text-success" aria-label="Done" />
                      ) : (
                        <Circle
                          className="size-5 shrink-0 text-muted-foreground"
                          aria-label="To do"
                        />
                      )}
                      <span
                        className={`flex-1 ${item.done ? 'text-muted-foreground line-through' : 'font-medium'}`}
                      >
                        {item.label}
                      </span>
                      {item.comingInPhase && !item.done ? (
                        <Badge variant="secondary">Coming soon</Badge>
                      ) : (
                        <ArrowRight className="size-4 text-muted-foreground" aria-hidden />
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Your plan</CardTitle>
              <CardDescription>
                {workspace.plan?.name}
                {workspace.trialEndsAt && new Date(workspace.trialEndsAt) > new Date()
                  ? ` · trial ends ${formatDate(workspace.trialEndsAt)}`
                  : ''}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Link
                to={wsPath(workspace, 'billing')}
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
              >
                See plans
              </Link>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Team</CardTitle>
              <CardDescription>
                {isLoading
                  ? '…'
                  : `${data.team.members} member${data.team.members === 1 ? '' : 's'}`}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Link
                to={wsPath(workspace, 'settings/team')}
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
              >
                <Users /> Manage team
              </Link>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
