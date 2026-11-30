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
} from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { CopyButton } from './common';

const ICONS = {
  whatsapp: MessageCircle,
  sms: MessageSquare,
  voice: PhoneCall,
  telegram: Send,
  messenger: MessagesSquare,
  instagram: Camera,
  email: Mail,
};

export default function Channels() {
  const { workspace } = useWorkspace();
  const q = useQuery({
    queryKey: ['channels', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/channels`),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const web = q.data?.channels.filter((c) => c.type === 'web' && c.bot) ?? [];
  return (
    <div>
      <PageHeader
        title="Channels"
        description="Where customers can reach your AI assistant. Start with your website, then add WhatsApp, SMS and phone."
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
        More channels
      </h2>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {(q.data?.upcoming ?? []).map((u) => {
          const Icon = ICONS[u.type] ?? MessageSquare;
          return (
            <Card key={u.type} className="flex items-center gap-3 p-4">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground">
                <Icon className="size-5" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{u.name}</p>
                <p className="text-xs text-muted-foreground">Coming soon</p>
              </div>
              <Button size="sm" variant="secondary" disabled>
                Connect
              </Button>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
