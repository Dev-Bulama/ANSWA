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
  const { posts, counts } = q.data;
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
        <EmptyState
          icon={Megaphone}
          title={status ? 'Nothing here' : 'No buyer posts yet'}
          description="When someone publicly asks for what you sell in one of your places, it shows up here, usually within a day of the agent running."
        />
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
