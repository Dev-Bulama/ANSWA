import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Eye, EyeOff, MessageSquareReply, Package } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Select, Switch, Textarea } from '@/components/ui/form';
import { Badge, EmptyState, ErrorState, PageHeader, Skeleton, Stat } from '@/components/ui/misc';
import { ReviewTabs, Stars } from './common';

const STATUS = {
  published: ['Live', 'success'],
  pending: ['Waiting for you', 'warning'],
  hidden: ['Hidden', 'secondary'],
};

/** Reviews buyers left on products from their order page (D-200). */
export default function ProductReviews() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [status, setStatus] = useState('');
  const [replying, setReplying] = useState(null);
  const q = useQuery({
    queryKey: ['product-reviews', workspace.id, status],
    queryFn: () =>
      api.get(`/w/${workspace.id}/product-reviews${status ? `?status=${status}` : ''}`),
  });
  const settings = useQuery({
    queryKey: ['commerce-settings', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/commerce/settings`),
  });
  const pr = settings.data?.settings?.productReviews ?? { enabled: true, approve: false };
  const saveSettings = useMutation({
    mutationFn: (patch) =>
      api.put(`/w/${workspace.id}/commerce/settings`, { productReviews: { ...pr, ...patch } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['commerce-settings', workspace.id] });
      toast.success('Saved');
    },
    onError: (e) => toast.error(e.message),
  });
  const update = useMutation({
    mutationFn: ({ id, ...body }) => api.patch(`/w/${workspace.id}/product-reviews/${id}`, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['product-reviews', workspace.id] });
      setReplying(null);
    },
    onError: (e) => toast.error(e.message),
  });
  const manage = ['owner', 'admin'].includes(workspace.role);
  const d = q.data;

  return (
    <>
      <PageHeader
        title="Reviews"
        description="What buyers say about your products. Only people who paid for an order can review it, so every review is from a real customer."
      />
      <ReviewTabs />
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Stat label="Average rating" value={d?.average != null ? `${d.average} ★` : '—'} />
        <Stat label="Live reviews" value={d?.published ?? 0} />
        <Stat label="Waiting for you" value={d?.counts?.pending ?? 0} />
      </div>
      {manage && settings.data && (
        <Card className="mb-4">
          <CardContent className="grid gap-3 p-4 text-sm sm:grid-cols-2">
            <div className="flex items-center gap-3">
              <Switch
                label="Let buyers review products"
                checked={pr.enabled}
                onChange={(on) => saveSettings.mutate({ enabled: on })}
              />
              <span>
                Buyers review products
                <span className="block text-muted-foreground">
                  A “Rate what you bought” form on their order page once they’ve paid.
                </span>
              </span>
            </div>
            <div className="flex items-center gap-3">
              <Switch
                label="Check reviews before they show"
                checked={pr.approve}
                disabled={!pr.enabled}
                onChange={(on) => saveSettings.mutate({ approve: on })}
              />
              <span>
                Check reviews before they show
                <span className="block text-muted-foreground">
                  Off: reviews go live straight away. You can hide one any time.
                </span>
              </span>
            </div>
          </CardContent>
        </Card>
      )}
      <div className="mb-3 flex items-center gap-2">
        <Select
          aria-label="Show"
          className="w-48"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">All reviews</option>
          <option value="pending">Waiting for you</option>
          <option value="published">Live</option>
          <option value="hidden">Hidden</option>
        </Select>
      </div>
      {q.isLoading ? (
        <Skeleton className="h-48 rounded-xl" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !d.reviews.length ? (
        <EmptyState
          icon={Package}
          title={status ? 'No reviews here' : 'No product reviews yet'}
          description="After a customer pays for an order, their order page asks them to rate each product. Reviews show up here and on your store."
        />
      ) : (
        <div className="grid gap-3">
          {d.reviews.map((r) => (
            <Card key={r.id}>
              <CardContent className="grid gap-2 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Stars value={r.rating} />
                  <b className="min-w-0 truncate">{r.product.name}</b>
                  <Badge variant={STATUS[r.status][1]}>{STATUS[r.status][0]}</Badge>
                  <span className="ml-auto text-xs text-muted-foreground">
                    {r.name} ·{' '}
                    <Link className="underline" to={wsPath(workspace, `orders/${r.order.id}`)}>
                      order #{r.order.number}
                    </Link>{' '}
                    · {formatDate(r.createdAt)}
                  </span>
                </div>
                {r.body ? (
                  <p className="whitespace-pre-line text-sm">{r.body}</p>
                ) : (
                  <p className="text-sm text-muted-foreground">Stars only, no comment.</p>
                )}
                {r.reply && (
                  <div className="rounded-md border-l-2 border-primary bg-muted/40 px-3 py-2 text-sm">
                    <b>Your reply</b>
                    <p className="whitespace-pre-line">{r.reply}</p>
                  </div>
                )}
                {manage && (
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={() => setReplying(r)}>
                      <MessageSquareReply className="size-4" /> {r.reply ? 'Edit reply' : 'Reply'}
                    </Button>
                    {r.status === 'published' ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => update.mutate({ id: r.id, status: 'hidden' })}
                      >
                        <EyeOff className="size-4" /> Hide
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant={r.status === 'pending' ? 'default' : 'ghost'}
                        onClick={() => update.mutate({ id: r.id, status: 'published' })}
                      >
                        <Eye className="size-4" />{' '}
                        {r.status === 'pending' ? 'Approve' : 'Show again'}
                      </Button>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      {replying && (
        <ReplyDialog
          review={replying}
          loading={update.isPending}
          onClose={() => setReplying(null)}
          onSave={(reply) => update.mutate({ id: replying.id, reply })}
        />
      )}
    </>
  );
}

function ReplyDialog({ review, onClose, onSave, loading }) {
  const [text, setText] = useState(review.reply ?? '');
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Reply to ${review.name}`}
      description="Your reply shows under their review on the product page."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => onSave(text)} loading={loading}>
            {text.trim() ? 'Save reply' : 'Remove reply'}
          </Button>
        </>
      }
    >
      <Field label="Your reply">
        {(a) => (
          <Textarea
            {...a}
            rows={4}
            maxLength={2000}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Thank you so much! We're glad you love it."
          />
        )}
      </Field>
    </Dialog>
  );
}
