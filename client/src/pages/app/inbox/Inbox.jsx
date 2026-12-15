import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import {
  AtSign,
  Bot,
  Clock,
  Filter,
  Inbox as InboxIcon,
  Search,
  Sparkles,
  UserRound,
  Users,
  Archive,
  Keyboard,
} from 'lucide-react';
import { api } from '@/lib/api';
import { cn, timeAgo } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Input, Select } from '@/components/ui/form';
import { Button } from '@/components/ui/button';
import { Avatar, Badge, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { Dialog } from '@/components/ui/dialog';
import { ChannelIcon, CHANNELS, HANDOFF_LABELS, TagPill, stripCitations } from './common';
import Thread from './Thread';

const FOLDERS = [
  { key: 'all', label: 'All open', icon: InboxIcon },
  { key: 'mine', label: 'Assigned to me', icon: UserRound },
  { key: 'unassigned', label: 'Unassigned', icon: Users },
  { key: 'handoff', label: 'Needs a person', icon: AtSign },
  { key: 'snoozed', label: 'Snoozed', icon: Clock },
  { key: 'closed', label: 'Closed', icon: Archive },
];

export const SHORTCUTS = [
  ['j / k', 'Next / previous conversation'],
  ['r', 'Reply'],
  ['n', 'Write an internal note'],
  ['e', 'Close or reopen'],
  ['a', 'Assign to me'],
  ['/', 'Insert a saved reply (in the composer)'],
  ['@', 'Mention a teammate (in a note)'],
  ['Enter', 'Send (Shift+Enter for a new line)'],
  ['?', 'Show these shortcuts'],
];

function ConversationRow({ c, active, href }) {
  const name = c.contact?.name || c.contact?.email || c.contact?.phone || 'Website visitor';
  return (
    <Link
      to={href}
      aria-current={active ? 'true' : undefined}
      data-conversation={c.id}
      className={cn(
        'block border-b border-border px-4 py-3 transition-colors focus:outline-none focus-visible:bg-muted',
        active ? 'bg-primary/8' : 'hover:bg-muted/60',
      )}
    >
      <div className="flex items-start gap-3">
        <div className="relative">
          <Avatar name={name} className="size-9" />
          <span className="absolute -bottom-0.5 -right-0.5 grid size-4 place-items-center rounded-full border border-card bg-card text-muted-foreground">
            <ChannelIcon channel={c.channel} className="size-2.5" />
          </span>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <p
              className={cn(
                'min-w-0 flex-1 truncate text-sm',
                c.unread ? 'font-semibold' : 'font-medium',
              )}
            >
              {name}
            </p>
            <span className="shrink-0 text-xs text-muted-foreground">
              {timeAgo(c.lastMessageAt)}
            </span>
          </div>
          <p
            className={cn(
              'mt-0.5 line-clamp-2 text-sm',
              c.unread ? 'text-foreground' : 'text-muted-foreground',
            )}
          >
            {c.typing ? (
              <em className="text-primary">typing…</em>
            ) : (
              <>
                {c.lastFrom === 'bot' && (
                  <Bot
                    className="mr-1 inline size-3.5 align-[-2px] text-muted-foreground"
                    aria-label="AI:"
                  />
                )}
                {c.lastFrom === 'agent' && <span className="text-muted-foreground">You: </span>}
                {stripCitations(c.preview) || '…'}
              </>
            )}
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {c.handoffReason && (
              <Badge variant="warning" className="text-[11px]">
                {HANDOFF_LABELS[c.handoffReason] ?? 'Needs a person'}
              </Badge>
            )}
            {c.rating != null && (
              <Badge
                variant={c.rating <= 2 ? 'danger' : c.rating >= 4 ? 'success' : 'default'}
                className="text-[11px]"
                aria-label={`Rated ${c.rating} out of 5`}
              >
                ★ {c.rating}/5
              </Badge>
            )}
            {c.priority === 'urgent' || c.priority === 'high' ? (
              <Badge variant="danger" className="text-[11px] capitalize">
                {c.priority}
              </Badge>
            ) : null}
            {c.tags.slice(0, 2).map((t) => (
              <TagPill key={t.id} tag={t} className="text-[11px]" />
            ))}
            {c.assignee && (
              <span className="ml-auto truncate text-[11px] text-muted-foreground">
                {c.assignee.name.split(' ')[0]}
              </span>
            )}
            {c.unread > 0 && (
              <span className="ml-auto rounded-full bg-primary px-1.5 text-[11px] font-semibold text-primary-foreground">
                {c.unread}
              </span>
            )}
          </div>
        </div>
      </div>
    </Link>
  );
}

export default function Inbox() {
  const { workspace } = useWorkspace();
  const { conversationId } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const folder = params.get('folder') ?? 'all';
  const channel = params.get('channel') ?? '';
  const unread = params.get('unread') === '1';
  const [q, setQ] = useState(params.get('q') ?? '');
  const [debounced, setDebounced] = useState(q);
  const [help, setHelp] = useState(false);
  const listRef = useRef(null);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 300);
    return () => clearTimeout(t);
  }, [q]);

  const setParam = (k, v) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };

  const counts = useQuery({
    queryKey: ['inbox-counts', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/inbox/counts`),
  });
  const list = useInfiniteQuery({
    queryKey: ['inbox', workspace.id, folder, channel, unread, debounced],
    queryFn: ({ pageParam }) => {
      const sp = new URLSearchParams({ folder });
      if (channel) sp.set('channel', channel);
      if (unread) sp.set('unread', '1');
      if (debounced.trim()) sp.set('q', debounced.trim());
      if (pageParam) sp.set('before', pageParam);
      return api.get(`/w/${workspace.id}/inbox/conversations?${sp}`);
    },
    initialPageParam: null,
    getNextPageParam: (last) => last.next ?? undefined,
    refetchInterval: 30_000,
  });
  const conversations = useMemo(
    () => list.data?.pages.flatMap((p) => p.conversations) ?? [],
    [list.data],
  );
  const search = params.toString() ? `?${params}` : '';
  const hrefFor = (id) => `${wsPath(workspace, `inbox/${id}`)}${search}`;

  // Keyboard shortcuts (outside text fields).
  useEffect(() => {
    const onKey = (e) => {
      if (
        e.target.closest('input, textarea, select, [contenteditable], dialog') ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey
      )
        return;
      const i = conversations.findIndex((c) => c.id === conversationId);
      if (e.key === 'j' || e.key === 'k') {
        const next = conversations[e.key === 'j' ? i + 1 : Math.max(0, i - 1)] ?? conversations[0];
        if (next) {
          e.preventDefault();
          navigate(hrefFor(next.id));
          listRef.current
            ?.querySelector(`[data-conversation="${next.id}"]`)
            ?.scrollIntoView({ block: 'nearest' });
        }
      } else if (e.key === '?') {
        e.preventDefault();
        setHelp(true);
      } else if (['r', 'n', 'e', 'a'].includes(e.key) && conversationId) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('inbox:shortcut', { detail: e.key }));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const c = counts.data?.counts ?? {};
  const countFor = {
    all: c.all,
    mine: c.mine,
    unassigned: c.unassigned,
    handoff: c.handoff,
    snoozed: c.snoozed,
  };

  return (
    <div className="flex h-[calc(100dvh-4rem)] min-h-0">
      {/* Folders (desktop) */}
      <nav
        aria-label="Inbox folders"
        className="hidden w-56 shrink-0 flex-col border-r border-border bg-sidebar/50 p-3 xl:flex"
      >
        <h1 className="px-2 pb-3 pt-1 text-lg font-semibold">Inbox</h1>
        {FOLDERS.map((f) => {
          const Icon = f.icon;
          return (
            <button
              key={f.key}
              type="button"
              onClick={() => setParam('folder', f.key === 'all' ? '' : f.key)}
              aria-current={folder === f.key ? 'page' : undefined}
              className={cn(
                'flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium',
                folder === f.key
                  ? 'bg-primary/10 text-primary'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              <Icon className="size-4" aria-hidden />
              <span className="flex-1 text-left">{f.label}</span>
              {countFor[f.key] ? <span className="text-xs">{countFor[f.key]}</span> : null}
            </button>
          );
        })}
        <div className="mt-auto space-y-2 px-1 pt-4">
          <Link
            to={wsPath(workspace, 'settings/inbox')}
            className="block rounded-lg px-1.5 py-1 text-xs text-muted-foreground hover:text-foreground"
          >
            Routing rules & saved replies
          </Link>
          <button
            type="button"
            onClick={() => setHelp(true)}
            className="flex items-center gap-1.5 px-1.5 text-xs text-muted-foreground hover:text-foreground"
          >
            <Keyboard className="size-3.5" /> Keyboard shortcuts
          </button>
        </div>
      </nav>

      {/* Conversation list */}
      <section
        aria-label="Conversations"
        className={cn(
          'flex min-w-0 flex-col border-r border-border md:w-80 lg:w-96 md:shrink-0',
          conversationId ? 'hidden md:flex' : 'flex flex-1 md:flex-none',
        )}
      >
        <div className="space-y-2 border-b border-border p-3">
          <div className="flex items-center gap-2 xl:hidden">
            <h1 className="text-lg font-semibold">Inbox</h1>
            <Select
              aria-label="Folder"
              value={folder}
              onChange={(e) => setParam('folder', e.target.value === 'all' ? '' : e.target.value)}
              className="ml-auto h-9 w-auto"
            >
              {FOLDERS.map((f) => (
                <option key={f.key} value={f.key}>
                  {f.label}
                  {countFor[f.key] ? ` (${countFor[f.key]})` : ''}
                </option>
              ))}
            </Select>
          </div>
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              aria-label="Search conversations"
              placeholder="Search name, phone or message"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              className="pl-9"
            />
          </div>
          <div className="flex items-center gap-2">
            <Filter className="size-3.5 text-muted-foreground" aria-hidden />
            <Select
              aria-label="Channel"
              value={channel}
              onChange={(e) => setParam('channel', e.target.value)}
              className="h-8 w-auto text-xs"
            >
              <option value="">All channels</option>
              {Object.entries(CHANNELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.label}
                </option>
              ))}
            </Select>
            <label className="ml-auto inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <input
                type="checkbox"
                className="size-3.5 accent-[var(--color-primary)]"
                checked={unread}
                onChange={(e) => setParam('unread', e.target.checked ? '1' : '')}
              />
              Unread only
            </label>
          </div>
        </div>
        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
          {list.error ? (
            <div className="p-4">
              <ErrorState error={list.error} onRetry={list.refetch} />
            </div>
          ) : list.isLoading ? (
            <div className="space-y-px">
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <Skeleton key={i} className="h-20 rounded-none" />
              ))}
            </div>
          ) : !conversations.length ? (
            <EmptyState
              className="m-4"
              icon={InboxIcon}
              title={
                debounced
                  ? 'No conversations match'
                  : folder === 'closed'
                    ? 'Nothing closed yet'
                    : 'All caught up'
              }
              description={
                debounced
                  ? 'Try another name, phone number or word.'
                  : 'New chats from your website (and soon WhatsApp and SMS) appear here. Your AI assistant answers first and hands over when a person is needed.'
              }
            />
          ) : (
            <>
              {conversations.map((c) => (
                <ConversationRow
                  key={c.id}
                  c={c}
                  active={c.id === conversationId}
                  href={hrefFor(c.id)}
                />
              ))}
              {list.hasNextPage && (
                <div className="p-3 text-center">
                  <Button
                    variant="outline"
                    size="sm"
                    loading={list.isFetchingNextPage}
                    onClick={() => list.fetchNextPage()}
                  >
                    Load more
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </section>

      {/* Conversation */}
      <section
        aria-label="Conversation"
        className={cn('min-w-0 flex-1', conversationId ? 'flex' : 'hidden md:flex')}
      >
        {conversationId ? (
          <Thread
            key={conversationId}
            conversationId={conversationId}
            backHref={`${wsPath(workspace, 'inbox')}${search}`}
          />
        ) : (
          <div className="grid flex-1 place-items-center p-8 text-center">
            <div className="max-w-sm">
              <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-primary/10 text-primary">
                <Sparkles className="size-6" aria-hidden />
              </span>
              <p className="mt-4 font-semibold">Pick a conversation</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Your AI assistant handles most chats. Conversations that need you are in “Needs a
                person”. Press <kbd className="rounded border border-border px-1">?</kbd> for
                shortcuts.
              </p>
            </div>
          </div>
        )}
      </section>

      <Dialog open={help} onClose={() => setHelp(false)} title="Keyboard shortcuts" size="sm">
        <dl className="space-y-2 text-sm">
          {SHORTCUTS.map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-4">
              <dt className="text-muted-foreground">{v}</dt>
              <dd>
                <kbd className="rounded-md border border-border bg-muted px-1.5 py-0.5 font-mono text-xs">
                  {k}
                </kbd>
              </dd>
            </div>
          ))}
        </dl>
      </Dialog>
    </div>
  );
}
