import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Globe,
  MessageCircle,
  MessageSquare,
  PhoneCall,
  Send,
  MessagesSquare,
  Camera,
  Mail,
  ExternalLink,
  QrCode,
  Plus,
  ChevronRight,
  FlaskConical,
  AlertTriangle,
  ClipboardList,
} from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { useBootstrap } from '@/hooks/useSession';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { CopyButton } from './common';
import ConnectDialog from './ConnectDialog';
import SocialConnectDialog from './SocialConnectDialog';
import { STATUS_BADGE, TYPES } from './providers';

const ICONS = {
  whatsapp: MessageCircle,
  sms: MessageSquare,
  voice: PhoneCall,
  telegram: Send,
  line: MessageCircle,
  viber: MessageCircle,
  messenger: MessagesSquare,
  instagram: Camera,
  email: Mail,
};

export default function Channels() {
  const { workspace } = useWorkspace();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const [connect, setConnect] = useState({ open: false, type: null });
  const { data: boot } = useBootstrap();
  const voiceOn = boot?.features?.voice?.enabled !== false;
  const emailOn = boot?.features?.business_email?.enabled !== false;
  const socialOn = boot?.features?.messenger_instagram?.enabled !== false;
  const [socialOpen, setSocialOpen] = useState(false);
  const social = useQuery({
    queryKey: ['social', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/social`),
    enabled: socialOn,
  });
  const pages = social.data?.accounts ?? [];
  const q = useQuery({
    queryKey: ['channels', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/channels`),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const web = q.data?.channels.filter((c) => c.type === 'web' && c.bot) ?? [];
  const messaging = q.data?.channels.filter((c) => TYPES[c.type]) ?? [];
  return (
    <div>
      <PageHeader
        title="Channels"
        description="Where customers can reach your AI assistant. Start with your website, then add WhatsApp, SMS and more."
        actions={
          <div className="flex flex-wrap gap-2">
            <Link
              to={wsPath(workspace, 'channels/forms')}
              className={buttonVariants({ variant: 'outline' })}
            >
              <ClipboardList className="size-4" /> Chat forms
            </Link>
            {canManage && (
              <Button onClick={() => setConnect({ open: true, type: null })}>
                <Plus className="size-4" /> Add a channel
              </Button>
            )}
          </div>
        }
      />
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        Website chat
      </h2>
      {q.isLoading ? (
        <Skeleton className="h-40 rounded-xl" />
      ) : !web.length ? (
        <EmptyState
          icon={Globe}
          title="Create an assistant first"
          description="Your website chat is powered by an AI assistant trained on your business."
          action={
            <Link to={wsPath(workspace, 'bots')} className={buttonVariants()}>
              Create an assistant
            </Link>
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {web.map((c) => {
            const hosted = `${location.origin}/c/${c.bot.slug}`;
            return (
              <Card key={c.id} className="flex min-w-0 flex-col">
                <CardHeader className="flex-row items-start gap-3 space-y-0">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                    <Globe className="size-5" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <CardTitle className="truncate">{c.bot.name}</CardTitle>
                    <CardDescription>
                      {c.installedOn ? (
                        <>
                          Live on {c.installedOn} site{c.installedOn === 1 ? '' : 's'} · last seen{' '}
                          {timeAgo(c.lastSeenAt)}
                        </>
                      ) : (
                        'Not on your website yet'
                      )}
                    </CardDescription>
                  </div>
                  <Badge variant={c.installedOn ? 'success' : 'warning'}>
                    {c.installedOn ? 'Installed' : 'Not installed'}
                  </Badge>
                </CardHeader>
                <CardContent className="mt-auto space-y-4">
                  <p className="text-sm text-muted-foreground">
                    {c.conversations30d} conversation{c.conversations30d === 1 ? '' : 's'} in the
                    last 30 days
                  </p>
                  <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm">
                    <QrCode className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0 flex-1 truncate" title={hosted}>
                      {hosted.replace(/^https?:\/\//, '')}
                    </span>
                    <CopyButton text={hosted} label="Copy link" variant="ghost" />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Link
                      to={wsPath(workspace, `channels/web/${c.bot.id}`)}
                      className={buttonVariants()}
                    >
                      {c.installedOn ? 'Customise' : 'Customise & install'}
                    </Link>
                    <a
                      href={hosted}
                      target="_blank"
                      rel="noreferrer"
                      className={buttonVariants({ variant: 'outline' })}
                    >
                      Open chat page <ExternalLink className="size-4" />
                    </a>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <h2 className="mb-3 mt-10 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        Messaging
      </h2>
      {q.isLoading ? (
        <Skeleton className="h-24 rounded-xl" />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {messaging.map((c) => {
            const Icon = ICONS[c.type] ?? MessageSquare;
            const [variant, label] = STATUS_BADGE[c.status] ?? STATUS_BADGE.active;
            return (
              <Link
                key={c.id}
                to={wsPath(workspace, `channels/m/${c.id}`)}
                className="group flex min-w-0 items-center gap-3 rounded-xl border border-border bg-card p-4 transition-colors hover:border-primary/40"
              >
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                  <Icon className="size-5" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate font-medium">{c.name}</span>
                    {c.isDemo && (
                      <Badge variant="secondary" className="px-1.5">
                        <FlaskConical className="size-3" aria-hidden /> Demo
                      </Badge>
                    )}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {c.address ?? '—'}
                  </span>
                  {c.lastError ? (
                    <span className="mt-0.5 flex items-center gap-1 truncate text-xs text-danger">
                      <AlertTriangle className="size-3 shrink-0" aria-hidden /> {c.lastError}
                    </span>
                  ) : (
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {c.conversations30d} chat{c.conversations30d === 1 ? '' : 's'} in 30 days
                    </span>
                  )}
                </span>
                <span className="flex shrink-0 flex-col items-end gap-2">
                  <Badge variant={variant}>{label}</Badge>
                  <ChevronRight
                    className="size-4 text-muted-foreground group-hover:text-foreground"
                    aria-hidden
                  />
                </span>
              </Link>
            );
          })}
          {Object.entries(TYPES)
            .filter(
              ([t]) =>
                !['messenger', 'instagram'].includes(t) && !messaging.some((c) => c.type === t),
            )
            .map(([t, info]) => {
              const Icon = ICONS[t];
              return (
                <Card key={t} className="flex items-center gap-3 p-4">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground">
                    <Icon className="size-5" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{info.label}</p>
                    <p className="line-clamp-2 text-xs text-muted-foreground">{info.blurb}</p>
                  </div>
                  {canManage && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setConnect({ open: true, type: t })}
                    >
                      Connect
                    </Button>
                  )}
                </Card>
              );
            })}
        </div>
      )}

      {q.data && socialOn && (
        <>
          <h2 className="mb-3 mt-10 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            Facebook & Instagram
          </h2>
          <Card className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
              <Camera className="size-5" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-medium">Facebook Page & Instagram</p>
              <p className="text-sm text-muted-foreground">
                {pages.length
                  ? `${pages.map((p) => p.pageName).join(', ')}: the AI answers messages and comments. Post from Content Studio.`
                  : 'One login: your AI answers Messenger and Instagram messages and comments, and you can post and schedule from Content Studio.'}
              </p>
            </div>
            {pages.length ? (
              <Link
                to={wsPath(workspace, 'content/social')}
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
              >
                Open social posts
              </Link>
            ) : (
              canManage && (
                <Button size="sm" onClick={() => setSocialOpen(true)}>
                  Connect Facebook & Instagram
                </Button>
              )
            )}
          </Card>
          <SocialConnectDialog
            open={socialOpen}
            onClose={() => setSocialOpen(false)}
            options={social.data?.options}
          />
        </>
      )}

      {q.data && voiceOn && (
        <>
          <h2 className="mb-3 mt-10 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            Phone calls
          </h2>
          <Card className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
              <PhoneCall className="size-5" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-medium">AI phone receptionist</p>
              <p className="text-sm text-muted-foreground">
                {q.data.phoneLines?.length
                  ? `Answering ${q.data.phoneLines.map((l) => l.number).join(', ')}`
                  : 'Get a phone number or forward your line. Your AI answers calls, books jobs and texts back missed callers.'}
              </p>
            </div>
            <Link
              to={wsPath(
                workspace,
                q.data.phoneLines?.length ? 'receptionist' : 'receptionist/numbers',
              )}
              className={buttonVariants({
                variant: q.data.phoneLines?.length ? 'outline' : 'default',
                size: 'sm',
              })}
            >
              {q.data.phoneLines?.length ? 'Open receptionist' : 'Set up a phone line'}
            </Link>
          </Card>
        </>
      )}

      {q.data && emailOn && (
        <>
          <h2 className="mb-3 mt-10 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            Email
          </h2>
          <Card className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
              <Mail className="size-5" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-medium">Business email</p>
              <p className="text-sm text-muted-foreground">
                {q.data.emailAddresses
                  ? `${q.data.emailAddresses} address${q.data.emailAddresses === 1 ? '' : 'es'} on your domain. Emails land in your inbox and the AI can reply.`
                  : 'Send and receive as info@yourbusiness.com, right in your inbox. The AI can answer emails too.'}
              </p>
            </div>
            <Link
              to={wsPath(workspace, q.data.emailAddresses ? 'email' : 'email/domains/new')}
              className={buttonVariants({
                variant: q.data.emailAddresses ? 'outline' : 'default',
                size: 'sm',
              })}
            >
              {q.data.emailAddresses ? 'Open email' : 'Set up business email'}
            </Link>
          </Card>
        </>
      )}

      {(q.data?.upcoming ?? []).length > 0 && (
        <>
          <h2 className="mb-3 mt-10 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            Coming soon
          </h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {q.data.upcoming.map((u) => {
              const Icon = ICONS[u.type] ?? MessageSquare;
              return (
                <Card key={u.type} className="flex items-center gap-3 p-4 opacity-80">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground">
                    <Icon className="size-5" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{u.name}</p>
                    <p className="text-xs text-muted-foreground">Coming soon</p>
                  </div>
                </Card>
              );
            })}
          </div>
        </>
      )}
      <ConnectDialog
        open={connect.open}
        initialType={connect.type}
        onClose={() => setConnect({ open: false, type: null })}
      />
    </div>
  );
}
