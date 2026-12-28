/**
 * Buyer posts (D-171): people who publicly asked for what this business sells, found on social networks,
 * forums and the web, checked by AI. The owner opens the post, pastes the drafted reply, and marks it.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Copy, ExternalLink, Megaphone, Sparkles } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { timeAgo } from '@/lib/utils';
import { Card, CardContent } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Select, Textarea } from '@/components/ui/form';
import { Alert, Badge, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';

const URGENCY = {
  high: ['Urgent', 'danger'],
  medium: ['Soon', 'warning'],
  low: ['Later', 'secondary'],
};
const STATUSES = [
  ['', 'Open'],
  ['replied', 'Replied'],
  ['won', 'Won'],
  ['dismissed', 'Dismissed'],
];

export default function BuyerPosts({ base, searchReady }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [status, setStatus] = useState('');
  const q = useQuery({
    queryKey: ['growth', workspace.id, 'posts', status],
    queryFn: () => api.get(`${base}/posts${status ? `?status=${status}` : ''}`),
    placeholderData: (prev) => prev,
  });
  const mark = useMutation({
    mutationFn: ({ id, to }) => api.patch(`${base}/posts/${id}`, { status: to }),
    onSuccess: (_, { to }) => {
      toast.success(
        {
          replied: 'Marked as replied',
          won: 'Marked as won',
          dismissed: 'Dismissed',
          new: 'Reopened',
        }[to],
      );
      qc.invalidateQueries({ queryKey: ['growth', workspace.id, 'posts'] });
    },
    onError: (e) => toast.error(e.message),
  });

  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data) return <Skeleton className="h-64 rounded-xl" />;
  const { posts, counts, search } = q.data;
  return (
    <div className="space-y-4">
      <Alert>
        The agent searches public posts on Facebook, Instagram, X, LinkedIn, Reddit, Nairaland,
        TikTok, Quora, Threads and the wider web for people asking for what you sell, and keeps only
        real buyers. Open a post, paste the suggested reply, and mark what happened. It can only see
        public posts (not private groups or messages), and it never posts for you.
      </Alert>
      {!searchReady && (
        <Alert variant="warning">
          Web search isn’t switched on for this platform yet, so no new posts will be found. Ask the
          platform admin to add a Brave Search key and switch on “Use Brave Search” (Admin →
          Growth).
        </Alert>
      )}
      <div className="flex items-center justify-between gap-3">
        <p className="min-w-0 text-sm text-muted-foreground">
          {counts.new ?? 0} open · {counts.replied ?? 0} replied · {counts.won ?? 0} won
        </p>
        <Select
          aria-label="Show"
          className="w-40 shrink-0"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          {STATUSES.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </Select>
      </div>
      {!posts.length ? (
        <>
          <EmptyState
            icon={Megaphone}
            title={status ? 'Nothing here' : 'No buyer posts yet'}
            description="When someone publicly asks for what you sell in one of your places, it shows up here. Most businesses see a few a week, not every day: only posts that clearly ask to buy are kept."
          />
          {!status && search && <SearchStatus search={search} />}
        </>
      ) : (
        posts.map((p) => (
          <PostCard
            key={p.id}
            base={base}
            post={p}
            onMark={(to) => mark.mutate({ id: p.id, to })}
          />
        ))
      )}
    </div>
  );
}

const SITE_NAMES = {
  reddit: 'Reddit',
  web: 'the open web',
  quora: 'Quora',
  nairaland: 'Nairaland',
  x: 'X',
  linkedin: 'LinkedIn',
  facebook: 'Facebook',
  threads: 'Threads',
  instagram: 'Instagram',
  tiktok: 'TikTok',
};

/** What the last search did, so an empty list explains itself. */
function SearchStatus({ search }) {
  if (!search.on)
    return (
      <Alert variant="warning">
        Buyer-post search is off. Turn on <strong>Find people posting that they need it</strong> in
        Setup.
      </Alert>
    );
  if (!search.agentRunning)
    return (
      <Alert variant="warning">
        The agent isn’t running, so it isn’t searching. Click <strong>Start</strong> at the top of
        the page.
      </Alert>
    );
  const l = search.last;
  if (!l)
    return (
      <p className="text-sm text-muted-foreground">
        No search has run yet. The agent searches posts each time it looks for new prospects.
      </p>
    );
  const sites = (l.sites ?? []).map((k) => SITE_NAMES[k] ?? k).join(', ');
  return (
    <div className="space-y-1 rounded-xl border border-border bg-card p-4 text-sm">
      <p className="font-medium">Last search {timeAgo(l.at)}</p>
      <p className="text-muted-foreground">
        {l.searches} searches{sites ? ` on ${sites}` : ''}: {l.found} public posts found, {l.fresh}{' '}
        new, {l.kept} asking to buy what you sell.
        {l.failed > 0 && ` ${l.failed} searches failed and will be retried.`}
      </p>
      {l.terms?.length > 0 && (
        <p className="text-muted-foreground">
          Looking for people asking for: {l.terms.join(', ')}. If these aren’t the words your
          customers use, change <strong>What you offer</strong> in Setup.
        </p>
      )}
    </div>
  );
}

function PostCard({ base, post, onMark }) {
  const [draft, setDraft] = useState(post.replyDraft ?? '');
  const write = useMutation({
    mutationFn: () => api.post(`${base}/posts/${post.id}/reply`),
    onSuccess: (r) => setDraft(r.replyDraft),
    onError: (e) => toast.error(e.message),
  });
  const [urgency, variant] = URGENCY[post.urgency] ?? URGENCY.medium;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(draft);
      toast.success('Reply copied. Paste it under the post.');
    } catch {
      toast.error('Couldn’t copy. Select the text and copy it yourself.');
    }
  };
  return (
    <Card>
      <CardContent className="space-y-3 pt-6">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">{post.platformLabel}</Badge>
          <Badge variant={variant}>{urgency}</Badge>
          <Badge variant={post.score >= 80 ? 'success' : 'default'}>Buyer score {post.score}</Badge>
          {post.place && <span className="text-xs text-muted-foreground">{post.place}</span>}
          {post.posted && <span className="text-xs text-muted-foreground">· {post.posted}</span>}
        </div>
        <div className="min-w-0">
          <p className="font-medium [overflow-wrap:anywhere]">{post.need || post.title}</p>
          {post.title && post.need && (
            <p className="mt-1 text-sm [overflow-wrap:anywhere]">“{post.title}”</p>
          )}
          {post.excerpt && (
            <p className="mt-1 text-sm text-muted-foreground [overflow-wrap:anywhere]">
              {post.excerpt}
            </p>
          )}
          {post.match && (
            <p className="mt-2 text-sm">
              <span className="text-muted-foreground">You can offer: </span>
              {post.match}
            </p>
          )}
          {(post.email || post.phone) && (
            <p className="mt-1 text-sm [overflow-wrap:anywhere]">
              <span className="text-muted-foreground">They shared: </span>
              {[post.email, post.phone].filter(Boolean).join(' · ')}
              {post.email && (
                <span className="text-muted-foreground"> (the agent emails them too)</span>
              )}
            </p>
          )}
        </div>
        {draft ? (
          <Textarea
            aria-label="Suggested reply"
            rows={3}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
        ) : null}
        <div className="flex flex-wrap gap-2">
          <a
            className={buttonVariants({ size: 'sm' })}
            href={post.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ExternalLink className="h-4 w-4" /> Open post
          </a>
          {draft ? (
            <Button size="sm" variant="outline" onClick={copy}>
              <Copy className="h-4 w-4" /> Copy reply
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              loading={write.isPending}
              onClick={() => write.mutate()}
            >
              <Sparkles className="h-4 w-4" /> Suggest a reply
            </Button>
          )}
          {post.status === 'new' ? (
            <>
              <Button size="sm" variant="ghost" onClick={() => onMark('replied')}>
                I replied
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onMark('won')}>
                They became a customer
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onMark('dismissed')}>
                Not a fit
              </Button>
            </>
          ) : post.status === 'replied' ? (
            <Button size="sm" variant="ghost" onClick={() => onMark('won')}>
              They became a customer
            </Button>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => onMark('new')}>
              Reopen
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
