import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, ExternalLink, Lock, MessageSquareQuote, Plus, Sparkles } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Badge, EmptyState, ErrorState, PageHeader, Skeleton, Stat } from '@/components/ui/misc';
import { CopyButton } from '@/pages/app/channels/common';
import { ReviewTabs, SOURCES, Stars } from './common';
import GoogleBusinessCard from './GoogleBusinessCard';
import GooglePlacesCard from './GooglePlacesCard';

function AddReview({ onClose, workspace }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ source: 'google', author: '', rating: 5, body: '', url: '' });
  const [errors, setErrors] = useState({});
  const save = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/reviews`, {
        ...f,
        author: f.author || null,
        body: f.body || null,
        url: f.url || null,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['reviews', workspace.id] });
      onClose();
    },
    onError: (err) => setErrors(err.fields ?? {}),
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Add a review"
      description="Paste a review from Google, Facebook or elsewhere to track it and draft a reply."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} loading={save.isPending}>
            Add review
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Site">
          {(p) => (
            <Select
              {...p}
              value={f.source}
              onChange={(e) => setF({ ...f, source: e.target.value })}
            >
              {['google', 'facebook', 'trustpilot', 'other'].map((s) => (
                <option key={s} value={s}>
                  {SOURCES[s]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Rating">
          {(p) => (
            <Select
              {...p}
              value={f.rating}
              onChange={(e) => setF({ ...f, rating: Number(e.target.value) })}
            >
              {[5, 4, 3, 2, 1].map((n) => (
                <option key={n} value={n}>
                  {n} star{n > 1 ? 's' : ''}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Reviewer" optional className="sm:col-span-2">
          {(p) => (
            <Input
              {...p}
              value={f.author}
              onChange={(e) => setF({ ...f, author: e.target.value })}
            />
          )}
        </Field>
        <Field label="Review" optional className="sm:col-span-2">
          {(p) => (
            <Textarea
              {...p}
              rows={4}
              value={f.body}
              onChange={(e) => setF({ ...f, body: e.target.value })}
            />
          )}
        </Field>
        <Field label="Link to the review" optional error={errors.url} className="sm:col-span-2">
          {(p) => (
            <Input
              {...p}
              type="url"
              value={f.url}
              onChange={(e) => setF({ ...f, url: e.target.value })}
              placeholder="https://"
            />
          )}
        </Field>
      </div>
    </Dialog>
  );
}

function ReviewCard({ r, workspace }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState(r.replyDraft ?? '');
  const update = (res) => {
    setDraft(res.review.replyDraft ?? '');
    qc.invalidateQueries({ queryKey: ['reviews', workspace.id] });
  };
  const gen = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/reviews/${r.id}/draft`),
    onSuccess: update,
    onError: (e) => toast.error(e.message),
  });
  const patch = useMutation({
    mutationFn: (b) => api.patch(`/w/${workspace.id}/reviews/${r.id}`, b),
    onSuccess: update,
    onError: (e) => toast.error(e.message),
  });
  const toGoogle = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/reviews/${r.id}/google-reply`, { text: draft }),
    onSuccess: (res) => {
      update(res);
      toast.success('Reply posted on Google.');
    },
    onError: (e) => toast.error(e.message),
  });
  const priv = r.source === 'private';
  return (
    <Card className="min-w-0">
      <CardContent className="space-y-3 pt-5">
        <div className="flex flex-wrap items-center gap-2">
          <Stars value={r.rating} />
          <span className="font-medium">{r.author || 'Anonymous'}</span>
          <Badge variant={priv ? 'warning' : 'secondary'}>
            {priv && <Lock className="size-3" />} {SOURCES[r.source]}
          </Badge>
          <span className="ml-auto text-xs text-muted-foreground">{formatDate(r.postedAt)}</span>
        </div>
        {r.body && <p className="text-sm whitespace-pre-wrap break-words">{r.body}</p>}
        {r.replyError ? (
          <p className="text-xs text-destructive">Google didn’t take the reply: {r.replyError}</p>
        ) : null}
        {priv ? (
          <p className="text-xs text-muted-foreground">
            Only you can see this. Reply to the customer from the inbox or by phone.
          </p>
        ) : (
          <div className="space-y-2 rounded-lg bg-muted/50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium">Your reply</p>
              {r.repliedAt ? (
                <Badge variant="success">
                  <Check className="size-3" /> {r.onGoogle ? 'Replied on Google' : 'Replied'}
                </Badge>
              ) : null}
            </div>
            <Textarea
              aria-label={`Reply to ${r.author || 'review'}`}
              rows={3}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() =>
                draft !== (r.replyDraft ?? '') && patch.mutate({ replyDraft: draft || null })
              }
              placeholder="Write a reply, or let AI draft one."
            />
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => gen.mutate()}
                loading={gen.isPending}
              >
                <Sparkles className="size-4" /> {draft ? 'Redraft with AI' : 'Draft with AI'}
              </Button>
              {r.onGoogle && draft ? (
                <Button size="sm" onClick={() => toGoogle.mutate()} loading={toGoogle.isPending}>
                  {r.repliedAt ? 'Update reply on Google' : 'Post reply to Google'}
                </Button>
              ) : null}
              {draft && !r.onGoogle && <CopyButton text={draft} label="Copy reply" />}
              {r.url && (
                <a
                  href={r.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 px-2 text-sm text-primary hover:underline"
                >
                  Open on {SOURCES[r.source]} <ExternalLink className="size-3.5" />
                </a>
              )}
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto"
                onClick={() => patch.mutate({ replied: !r.repliedAt })}
              >
                {r.repliedAt ? 'Mark as not replied' : 'Mark as replied'}
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function Reviews() {
  const { workspace } = useWorkspace();
  const [source, setSource] = useState('');
  const [adding, setAdding] = useState(false);
  const q = useQuery({
    queryKey: ['reviews', workspace.id, source],
    queryFn: () => api.get(`/w/${workspace.id}/reviews${source ? `?source=${source}` : ''}`),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const s = q.data?.stats;
  const maxR = Math.max(1, ...(s?.byRating.map((x) => x.count) ?? [1]));
  return (
    <div>
      <PageHeader
        title="Reviews"
        description="Ask happy customers for reviews automatically and reply to them quickly."
        actions={
          <Button onClick={() => setAdding(true)}>
            <Plus className="size-4" /> Add review
          </Button>
        }
      />
      <ReviewTabs />
      {!q.data ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : (
        <>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
            <div className="grid grid-cols-2 gap-3 self-start md:grid-cols-4">
              <Stat
                label="Average rating"
                value={s.average ? `${s.average} ★` : '—'}
                hint={`${s.count} public reviews`}
              />
              <Stat label="New in 30 days" value={s.last30} />
              <Stat label="Requests sent" value={s.requests.sent} hint="last 90 days" />
              <Stat
                label="Clicked through"
                value={
                  s.requests.sent
                    ? `${Math.round((s.requests.clicked / s.requests.sent) * 100)}%`
                    : '—'
                }
                hint={`${s.requests.clicked} people`}
              />
            </div>
            <Card className="min-w-0">
              <CardHeader>
                <CardTitle className="text-base">Ratings</CardTitle>
              </CardHeader>
              <CardContent className="space-y-1.5">
                {s.byRating.map((x) => (
                  <div
                    key={x.rating}
                    className="grid grid-cols-[2.5rem_minmax(0,1fr)_2rem] items-center gap-2 text-sm"
                  >
                    <span className="text-muted-foreground">{x.rating} ★</span>
                    <span className="h-2 overflow-hidden rounded-full bg-muted">
                      <span
                        className="block h-full rounded-full bg-amber-400"
                        style={{ width: `${(x.count / maxR) * 100}%` }}
                      />
                    </span>
                    <span className="text-right tabular-nums">{x.count}</span>
                  </div>
                ))}
              </CardContent>
            </Card>
          </div>
          <div className="mt-4">
            <GoogleBusinessCard workspace={workspace} />
          </div>
          <GooglePlacesCard workspace={workspace} />
          <div className="mt-5 mb-3 flex flex-wrap items-center gap-2">
            <Select
              aria-label="Filter by site"
              className="w-48"
              value={source}
              onChange={(e) => setSource(e.target.value)}
            >
              <option value="">All reviews</option>
              {Object.entries(SOURCES).map(([k, l]) => (
                <option key={k} value={k}>
                  {l} ({s.bySource[k] ?? 0})
                </option>
              ))}
            </Select>
          </div>
          {!q.data.reviews.length ? (
            <EmptyState
              icon={MessageSquareQuote}
              title="No reviews yet"
              description="Turn on automatic review requests in Settings, or add reviews you already have."
            />
          ) : (
            <div className="grid items-start gap-3 xl:grid-cols-2">
              {q.data.reviews.map((r) => (
                <ReviewCard key={r.id} r={r} workspace={workspace} />
              ))}
            </div>
          )}
        </>
      )}
      {adding && <AddReview workspace={workspace} onClose={() => setAdding(false)} />}
    </div>
  );
}
