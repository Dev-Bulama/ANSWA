import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AlertTriangle,
  Camera,
  Check,
  ExternalLink,
  FlaskConical,
  Megaphone,
  MessageSquareReply,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { cn, formatDate, timeAgo } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import SocialConnectDialog, { COMMENT_MODES } from '@/pages/app/channels/SocialConnectDialog';
import { ContentTabs } from './common';
import CommentTriggers from './CommentTriggers';

const POST_BADGE = {
  scheduled: ['secondary', 'Scheduled'],
  publishing: ['secondary', 'Publishing…'],
  published: ['success', 'Published'],
  partial: ['warning', 'Partly published'],
  failed: ['danger', 'Failed'],
  cancelled: ['outline', 'Cancelled'],
};
const COMMENT_BADGE = {
  pending: ['secondary', 'Answering…'],
  replied: ['success', 'Replied'],
  skipped: ['outline', 'Not answered'],
  failed: ['danger', 'Failed'],
};
const NET = { facebook: 'Facebook', instagram: 'Instagram' };

/** Post to Facebook & Instagram, schedule, and see the AI's comment replies (D-124). */
export default function Social() {
  const { workspace } = useWorkspace();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const [connectOpen, setConnectOpen] = useState(false);
  const [tab, setTab] = useState('posts');
  const q = useQuery({
    queryKey: ['social', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/social`),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const accounts = q.data?.accounts ?? [];
  return (
    <div>
      <PageHeader
        title="Social posts"
        description="Post and schedule to your Facebook Page and Instagram, and let your AI answer comments."
        actions={
          canManage && accounts.length > 0 ? (
            <Button variant="outline" onClick={() => setConnectOpen(true)}>
              Connect another Page
            </Button>
          ) : null
        }
      />
      <ContentTabs />
      {!q.data ? (
        <Skeleton className="h-48" />
      ) : accounts.length === 0 ? (
        <EmptyState
          icon={Camera}
          title="Connect Facebook & Instagram"
          description="One login connects your Facebook Page and the Instagram account linked to it. Then post from here and let your AI answer comments and messages."
          action={
            canManage ? (
              <Button onClick={() => setConnectOpen(true)}>Connect Facebook & Instagram</Button>
            ) : null
          }
        />
      ) : (
        <div className="space-y-6">
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
            <Composer accounts={accounts} />
            <div className="min-w-0 space-y-4">
              {accounts.map((a) => (
                <AccountCard
                  key={a.id}
                  account={a}
                  canManage={canManage}
                  onReconnect={() => setConnectOpen(true)}
                />
              ))}
            </div>
          </div>
          <Tabs
            value={tab}
            onChange={setTab}
            tabs={[
              { value: 'posts', label: 'Posts' },
              { value: 'rules', label: 'Comment to DM' },
              { value: 'comments', label: 'Comment replies' },
            ]}
          />
          {tab === 'posts' ? (
            <PostList />
          ) : tab === 'rules' ? (
            <CommentTriggers accounts={accounts} canManage={canManage} />
          ) : (
            <CommentList />
          )}
        </div>
      )}
      <SocialConnectDialog
        open={connectOpen}
        onClose={() => setConnectOpen(false)}
        options={q.data?.options}
      />
    </div>
  );
}

function AccountCard({ account: a, canManage, onReconnect }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [test, setTest] = useState('');
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['social', workspace.id] });
    qc.invalidateQueries({ queryKey: ['social-comments', workspace.id] });
  };
  const patch = useMutation({
    mutationFn: (body) => api.patch(`/w/${workspace.id}/social/accounts/${a.id}`, body),
    onSuccess: () => {
      toast.success('Saved');
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/w/${workspace.id}/social/accounts/${a.id}`),
    onSuccess: () => {
      toast.success(`${a.pageName} disconnected`);
      refresh();
      qc.invalidateQueries({ queryKey: ['channels', workspace.id] });
    },
    onError: (e) => toast.error(e.message),
  });
  const simulate = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/social/accounts/${a.id}/test-comment`, { text: test }),
    onSuccess: () => {
      setTest('');
      toast.success('Test comment sent. The reply appears under Comment replies.');
      setTimeout(refresh, 2500);
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <Card data-testid="social-account">
      <CardHeader>
        <div className="flex min-w-0 items-start justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="truncate">{a.pageName}</CardTitle>
            <CardDescription className="truncate">
              {a.instagram ? `Instagram @${a.instagram.username}` : 'Facebook Page only'}
            </CardDescription>
          </div>
          <Badge variant={a.status === 'active' ? 'success' : 'danger'} className="shrink-0">
            {a.demo ? 'Demo' : a.status === 'active' ? 'Connected' : 'Needs attention'}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {a.lastError && (
          <Alert
            variant={a.status === 'active' ? 'warning' : 'danger'}
            action={
              canManage && a.status !== 'active' ? (
                <Button size="sm" variant="outline" onClick={onReconnect}>
                  Reconnect
                </Button>
              ) : null
            }
          >
            {a.lastError}
          </Alert>
        )}
        {a.channels.length > 0 && (
          <p className="text-xs text-muted-foreground">
            AI answers{' '}
            {a.channels
              .map((c) => (c.type === 'messenger' ? 'Messenger' : 'Instagram DMs'))
              .join(' and ')}
            .
          </p>
        )}
        <Field label="Comments on your posts">
          {(a) => (
            <Select
              {...a}
              value={a.commentMode}
              disabled={!canManage}
              onChange={(e) => patch.mutate({ commentMode: e.target.value })}
            >
              {COMMENT_MODES.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {a.demo && canManage && (
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (test.trim()) simulate.mutate();
            }}
          >
            <Input
              value={test}
              onChange={(e) => setTest(e.target.value)}
              placeholder="Try a comment, e.g. How much is delivery?"
              aria-label="Test comment"
            />
            <Button
              type="submit"
              variant="outline"
              loading={simulate.isPending}
              title="Send a test comment"
            >
              <FlaskConical className="size-4" />
            </Button>
          </form>
        )}
        {canManage && (
          <Button
            size="sm"
            variant="ghost"
            className="text-danger"
            loading={remove.isPending}
            onClick={() => {
              if (window.confirm(`Disconnect ${a.pageName}? Scheduled posts are cancelled.`))
                remove.mutate();
            }}
          >
            Disconnect
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

function Composer({ accounts }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const active = accounts.filter((a) => a.status === 'active');
  const [form, setForm] = useState({
    accountId: active[0]?.id ?? '',
    caption: '',
    link: '',
    imageId: params.get('image') ?? '',
    facebook: true,
    instagram: Boolean(active[0]?.instagram),
    when: 'now',
    at: '',
  });
  const account = accounts.find((a) => a.id === form.accountId);
  useEffect(() => {
    if (!form.accountId && active[0]) setForm((f) => ({ ...f, accountId: active[0].id }));
  }, [active, form.accountId]);
  const images = useQuery({
    queryKey: ['content-items', workspace.id, 'image', 1],
    queryFn: () => api.get(`/w/${workspace.id}/content/items?kind=image&page=1`),
  });
  const post = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/social/posts`, {
        accountId: form.accountId,
        caption: form.caption,
        link: form.link || null,
        contentItemId: form.imageId || null,
        targets: [
          form.facebook && 'facebook',
          form.instagram && account?.instagram && 'instagram',
        ].filter(Boolean),
        scheduledAt: form.when === 'later' && form.at ? new Date(form.at).toISOString() : null,
      }),
    onSuccess: (r) => {
      toast.success(r.post.status === 'scheduled' ? 'Post scheduled' : 'Publishing your post…');
      setForm((f) => ({ ...f, caption: '', link: '', imageId: '', at: '', when: 'now' }));
      if (params.get('image')) setParams({}, { replace: true });
      qc.invalidateQueries({ queryKey: ['social-posts', workspace.id] });
      setTimeout(() => qc.invalidateQueries({ queryKey: ['social-posts', workspace.id] }), 4000);
    },
    onError: (e) => toast.error(e.message),
  });
  const igOn = form.instagram && account?.instagram;
  const needsImage = igOn && !form.imageId;
  const items = images.data?.items?.filter((i) => i.url) ?? [];
  const chosen = items.find((i) => i.id === form.imageId);
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Megaphone className="size-4" aria-hidden /> New post
        </CardTitle>
      </CardHeader>
      <CardContent>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            post.mutate();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Page">
              {(a) => (
                <Select
                  {...a}
                  value={form.accountId}
                  onChange={(e) => {
                    const a = accounts.find((x) => x.id === e.target.value);
                    setForm({
                      ...form,
                      accountId: e.target.value,
                      instagram: Boolean(a?.instagram),
                    });
                  }}
                >
                  {active.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.pageName}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <fieldset className="min-w-0">
              <legend className="mb-1.5 text-sm font-medium">Post to</legend>
              <div className="flex flex-wrap gap-4 pt-1.5 text-sm">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    className="accent-primary"
                    checked={form.facebook}
                    onChange={(e) => setForm({ ...form, facebook: e.target.checked })}
                  />
                  Facebook
                </label>
                <label
                  className={cn('flex items-center gap-2', !account?.instagram && 'opacity-50')}
                >
                  <input
                    type="checkbox"
                    className="accent-primary"
                    disabled={!account?.instagram}
                    checked={Boolean(igOn)}
                    onChange={(e) => setForm({ ...form, instagram: e.target.checked })}
                  />
                  Instagram
                </label>
              </div>
            </fieldset>
          </div>
          <div>
            <p className="mb-1.5 text-sm font-medium">
              Image{' '}
              {igOn ? (
                <span className="text-muted-foreground">(needed for Instagram)</span>
              ) : (
                <span className="text-muted-foreground">(optional)</span>
              )}
            </p>
            {items.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No images yet. Create one in Content Studio first.
              </p>
            ) : (
              <div className="flex gap-2 overflow-x-auto pb-1" role="radiogroup" aria-label="Image">
                {items.map((i) => (
                  <button
                    key={i.id}
                    type="button"
                    role="radio"
                    aria-checked={form.imageId === i.id}
                    aria-label={i.prompt}
                    onClick={() => setForm({ ...form, imageId: form.imageId === i.id ? '' : i.id })}
                    className={cn(
                      'relative size-20 shrink-0 overflow-hidden rounded-lg border-2',
                      form.imageId === i.id ? 'border-primary' : 'border-transparent',
                    )}
                  >
                    <img src={i.url} alt="" className="size-full object-cover" />
                    {form.imageId === i.id && (
                      <span className="absolute right-1 top-1 grid size-5 place-items-center rounded-full bg-primary text-primary-foreground">
                        <Check className="size-3" />
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
            {form.imageId && !chosen && !images.isLoading && (
              <p className="mt-1 text-xs text-muted-foreground">
                Using the image you picked in the gallery.
              </p>
            )}
          </div>
          <Field label="Caption" hint={`${form.caption.length} / 2,200`}>
            {(a) => (
              <Textarea
                {...a}
                rows={4}
                maxLength={2200}
                value={form.caption}
                onChange={(e) => setForm({ ...form, caption: e.target.value })}
                placeholder="Fresh bread every morning. Order on WhatsApp!"
              />
            )}
          </Field>
          <Field label="Link" optional hint="On Instagram, links show as text in the caption.">
            {(a) => (
              <Input
                {...a}
                type="url"
                value={form.link}
                onChange={(e) => setForm({ ...form, link: e.target.value })}
                placeholder="https://"
              />
            )}
          </Field>
          <div className="flex flex-wrap items-end gap-3">
            <Field label="When">
              {(a) => (
                <Select
                  {...a}
                  value={form.when}
                  onChange={(e) => setForm({ ...form, when: e.target.value })}
                >
                  <option value="now">Post now</option>
                  <option value="later">Schedule</option>
                </Select>
              )}
            </Field>
            {form.when === 'later' && (
              <Field label="Date and time">
                {(a) => (
                  <Input
                    {...a}
                    type="datetime-local"
                    required
                    value={form.at}
                    onChange={(e) => setForm({ ...form, at: e.target.value })}
                  />
                )}
              </Field>
            )}
            <Button
              type="submit"
              className="ml-auto"
              loading={post.isPending}
              disabled={!form.accountId || needsImage || (!form.facebook && !igOn)}
            >
              {form.when === 'later' ? 'Schedule post' : 'Post now'}
            </Button>
          </div>
          {needsImage && (
            <p className="text-xs text-muted-foreground">Pick an image to post on Instagram.</p>
          )}
        </form>
      </CardContent>
    </Card>
  );
}

function PostList() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['social-posts', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/social/posts`),
    refetchInterval: (query) =>
      query.state.data?.posts?.some((p) => p.status === 'publishing') ? 5000 : false,
  });
  const act = useMutation({
    mutationFn: ({ id, action }) =>
      action === 'delete'
        ? api.del(`/w/${workspace.id}/social/posts/${id}`)
        : api.post(`/w/${workspace.id}/social/posts/${id}/${action}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['social-posts', workspace.id] }),
    onError: (e) => toast.error(e.message),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data) return <Skeleton className="h-32" />;
  if (!q.data.posts.length)
    return (
      <EmptyState
        icon={Megaphone}
        title="No posts yet"
        description="Your posts and scheduled posts show up here."
      />
    );
  return (
    <div className="space-y-3">
      {q.data.posts.map((p) => {
        const [variant, label] = POST_BADGE[p.status] ?? ['outline', p.status];
        return (
          <Card key={p.id} className="flex gap-3 p-3" data-testid="social-post">
            {p.imageUrl ? (
              <img src={p.imageUrl} alt="" className="size-16 shrink-0 rounded-md object-cover" />
            ) : (
              <span className="grid size-16 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
                <Megaphone className="size-5" aria-hidden />
              </span>
            )}
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={variant}>{label}</Badge>
                <span className="text-xs text-muted-foreground">
                  {p.status === 'scheduled'
                    ? `For ${formatDate(p.scheduledAt, { time: true })}`
                    : timeAgo(p.publishedAt ?? p.scheduledAt)}
                  {p.account ? ` · ${p.account.pageName}` : ''}
                </span>
              </div>
              <p className="line-clamp-2 break-words text-sm">
                {p.caption || <em className="text-muted-foreground">No caption</em>}
              </p>
              <div className="flex flex-wrap gap-3 text-xs">
                {p.targets.map((n) => {
                  const r = p.results?.[n];
                  return (
                    <span key={n} className="inline-flex min-w-0 items-center gap-1">
                      {r?.status === 'published' ? (
                        <Check className="size-3.5 text-emerald-600" aria-hidden />
                      ) : r?.status === 'failed' ? (
                        <AlertTriangle className="size-3.5 text-danger" aria-hidden />
                      ) : null}
                      {r?.url ? (
                        <a
                          href={r.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-0.5 underline"
                        >
                          {NET[n]} <ExternalLink className="size-3" aria-hidden />
                        </a>
                      ) : (
                        NET[n]
                      )}
                      {r?.status === 'failed' && r.error && (
                        <span className="truncate text-danger" title={r.error}>
                          : {r.error}
                        </span>
                      )}
                    </span>
                  );
                })}
              </div>
            </div>
            <div className="flex shrink-0 flex-col gap-1">
              {p.status === 'scheduled' && (
                <Button
                  size="sm"
                  variant="ghost"
                  title="Cancel"
                  onClick={() => act.mutate({ id: p.id, action: 'cancel' })}
                >
                  <X className="size-4" />
                  <span className="sr-only">Cancel</span>
                </Button>
              )}
              {['failed', 'partial'].includes(p.status) && (
                <Button
                  size="sm"
                  variant="ghost"
                  title="Try again"
                  onClick={() => act.mutate({ id: p.id, action: 'retry' })}
                >
                  <RotateCcw className="size-4" />
                  <span className="sr-only">Try again</span>
                </Button>
              )}
              {p.status !== 'publishing' && (
                <Button
                  size="sm"
                  variant="ghost"
                  title="Remove from list"
                  onClick={() => act.mutate({ id: p.id, action: 'delete' })}
                >
                  <Trash2 className="size-4" />
                  <span className="sr-only">Remove</span>
                </Button>
              )}
            </div>
          </Card>
        );
      })}
    </div>
  );
}

function CommentList() {
  const { workspace } = useWorkspace();
  const q = useQuery({
    queryKey: ['social-comments', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/social/comments`),
    refetchInterval: 15000,
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data) return <Skeleton className="h-32" />;
  if (!q.data.comments.length)
    return (
      <EmptyState
        icon={MessageSquareReply}
        title="No comments yet"
        description="When people comment on your posts, your AI's replies show up here."
      />
    );
  return (
    <div className="space-y-3">
      {q.data.comments.map((c) => {
        const [variant, label] = COMMENT_BADGE[c.status] ?? ['outline', c.status];
        return (
          <Card key={c.id} className="space-y-2 p-3" data-testid="social-comment">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Badge variant={variant}>{label}</Badge>
              <span>
                {NET[c.network]} · {c.account} · {timeAgo(c.createdAt)}
              </span>
              {c.rule && <Badge variant="outline">Rule: {c.rule}</Badge>}
            </div>
            <p className="break-words text-sm">
              <span className="font-medium">{c.from ?? 'Someone'}:</span> {c.text}
            </p>
            {c.reply && (
              <p className="break-words rounded-md bg-muted p-2 text-sm">
                <span className="font-medium">
                  {c.rule ? 'Sent' : 'AI'}{' '}
                  {c.replyMode === 'private'
                    ? '(private message)'
                    : c.replyMode === 'both'
                      ? '(private message + public reply)'
                      : ''}
                  :
                </span>{' '}
                {c.reply}
              </p>
            )}
            {c.note && <p className="text-xs text-muted-foreground">{c.note}</p>}
          </Card>
        );
      })}
    </div>
  );
}
