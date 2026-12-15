import { NavLink, Outlet, useParams, Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Bot, Search, Sparkles } from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Badge, ErrorState, Skeleton } from '@/components/ui/misc';
import { modelLabel, useKbRealtime } from './common';

const TABS = [
  { path: '', label: 'Knowledge', end: true },
  { path: 'qa', label: 'Q&A' },
  { path: 'playground', label: 'Test your bot' },
  { path: 'unanswered', label: 'Unanswered' },
  { path: 'actions', label: 'Actions' },
  { path: 'settings', label: 'Settings' },
];

export default function BotLayout() {
  const { workspace } = useWorkspace();
  const { botId } = useParams();
  useKbRealtime(workspace.id, botId);
  const query = useQuery({
    queryKey: ['bot', workspace.id, botId],
    queryFn: () => api.get(`/w/${workspace.id}/bots/${botId}`),
  });
  if (query.error) return <ErrorState error={query.error} onRetry={query.refetch} />;
  if (query.isLoading) return <Skeleton className="h-64 rounded-xl" />;
  const { bot, embedding, models } = query.data;
  const base = wsPath(workspace, `bots/${bot.id}`);
  return (
    <div>
      <Link
        to={wsPath(workspace, 'bots')}
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> All assistants
      </Link>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <span className="grid h-11 w-11 place-items-center rounded-xl bg-primary/10 text-primary">
          <Bot className="size-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-2xl font-semibold tracking-tight">{bot.name}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <Badge
              variant={bot.status === 'active' ? 'success' : 'secondary'}
              className="capitalize"
            >
              {bot.status}
            </Badge>
            <span className="inline-flex items-center gap-1">
              <Sparkles className="size-3.5" />
              {modelLabel(models, bot.model)}
            </span>
            <span className="inline-flex items-center gap-1" title={embedding.label}>
              <Search className="size-3.5" />
              {embedding.mode === 'fulltext' ? 'Keyword search' : embedding.label}
            </span>
          </div>
        </div>
      </div>
      <nav
        aria-label="Assistant"
        className="-mx-1 mb-6 flex gap-1 overflow-x-auto border-b border-border px-1"
      >
        {TABS.map((t) => (
          <NavLink
            key={t.path}
            to={t.path ? `${base}/${t.path}` : base}
            end={t.end}
            className={({ isActive }) =>
              cn(
                '-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium',
                isActive
                  ? 'border-primary text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground',
              )
            }
          >
            {t.label}
            {t.path === 'unanswered' && bot.unanswered > 0 && (
              <span className="ml-1.5 rounded-full bg-warning/15 px-1.5 text-xs text-warning">
                {bot.unanswered}
              </span>
            )}
          </NavLink>
        ))}
      </nav>
      <Outlet context={query.data} />
    </div>
  );
}
