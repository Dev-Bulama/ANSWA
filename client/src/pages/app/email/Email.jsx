import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  Bot,
  CalendarClock,
  Clock,
  FileText,
  Forward,
  Inbox,
  Settings as SettingsIcon,
  Mail,
  MailOpen,
  Paperclip,
  PenSquare,
  Reply,
  ReplyAll,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Star,
  Tag,
  Trash2,
} from 'lucide-react';
import { api } from '@/lib/api';
import { getSocket } from '@/lib/socket';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/form';
import { Alert, Badge, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { cn, formatDate, timeAgo } from '@/lib/utils';
import { Composer, draftInitial } from './Composer';
import { MessageBody } from './MessageBody';
import { addrList, who } from './common';

const FOLDERS = [
  ['inbox', 'Inbox', Inbox],
  ['approval', 'Needs approval', Bot],
  ['starred', 'Starred', Star],
  ['sent', 'Sent', Send],
  ['drafts', 'Drafts', FileText],
  ['scheduled', 'Scheduled', CalendarClock],
  ['archive', 'Archive', Archive],
  ['spam', 'Spam', ShieldAlert],
  ['trash', 'Trash', Trash2],
];

function useOverview() {
  const { workspace } = useWorkspace();
  return useQuery({
    queryKey: ['email', workspace.id, 'overview'],
    queryFn: () => api.get(`/w/${workspace.id}/email`),
  });
}

function FolderNav({ data, folder, label, onPick }) {
  const count = (f) =>
    f === 'drafts'
      ? data.drafts
      : f === 'scheduled'
        ? data.scheduled
        : f === 'approval'
          ? Object.values(data.folders).reduce((n, x) => n + x.approval, 0)
          : f === 'inbox'
            ? data.folders.inbox?.unread
            : 0;
  return (
    <nav
      aria-label="Mail folders"
      className="scrollbar-none -mx-2 flex gap-1 overflow-x-auto px-2 lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0"
    >
      {FOLDERS.map(([key, text, Icon]) => {
        const n = count(key);
        if (key === 'approval' && !n) return null;
        return (
          <button
            key={key}
            type="button"
            onClick={() => onPick({ folder: key })}
            aria-current={folder === key && !label ? 'page' : undefined}
            className={cn(
              'flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm',
              folder === key && !label
                ? 'bg-primary/10 font-medium text-primary'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            <Icon className="size-4 shrink-0" aria-hidden />
            <span className="flex-1 text-left">{text}</span>
            {n > 0 && (
              <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground tabular-nums">
                {n}
              </span>
            )}
          </button>
        );
      })}
      {data.labels.length > 0 && (
        <p className="mt-3 hidden px-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground lg:block">
          Labels
        </p>
      )}
      {data.labels.map((l) => (
        <button
          key={l}
          type="button"
          onClick={() => onPick({ folder: 'inbox', label: l })}
          aria-current={label === l ? 'page' : undefined}
          className={cn(
            'flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm',
            label === l
              ? 'bg-primary/10 font-medium text-primary'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground',
          )}
        >
          <Tag className="size-4 shrink-0" aria-hidden /> {l}
        </button>
      ))}
    </nav>
  );
}

function ThreadList({ folder, label, q, address, activeId }) {
  const { workspace } = useWorkspace();
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [folder, label, q, address]);
  const params = new URLSearchParams({ folder, page: String(page) });
  if (label) params.set('label', label);
  if (q) params.set('q', q);
  if (address) params.set('address', address);
  const list = useQuery({
    queryKey: ['email', workspace.id, 'threads', folder, label, q, address, page],
    queryFn: () => api.get(`/w/${workspace.id}/email/threads?${params}`),
    // Also asks the server to check connected mailboxes (Hostinger etc.) for new mail.
    refetchInterval: 30_000,
  });
  if (list.isError) return <ErrorState error={list.error} onRetry={list.refetch} />;
  if (!list.data) return <Skeleton className="h-64" />;
  if (!list.data.threads.length)
    return (
      <EmptyState
        icon={MailOpen}
        title={
          q ? 'No emails match your search' : folder === 'inbox' ? 'Inbox zero' : 'Nothing here'
        }
        description={
          folder === 'inbox' && !q ? 'New emails to your addresses land here.' : undefined
        }
      />
    );
  return (
    <div>
      <ul className="divide-y divide-border" aria-label="Emails">
        {list.data.threads.map((t) => (
          <li key={t.id}>
            <Link
              to={wsPath(workspace, `email/t/${t.id}?folder=${folder}`)}
              className={cn(
                'flex min-w-0 gap-3 px-3 py-3 hover:bg-muted/60 focus-visible:outline-2',
                activeId === t.id && 'bg-primary/5',
              )}
            >
              <span className="mt-1.5 size-2 shrink-0 rounded-full" aria-hidden>
                {t.unread > 0 && <span className="block size-2 rounded-full bg-primary" />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-baseline gap-2">
                  <p
                    className={cn(
                      'min-w-0 flex-1 truncate text-sm',
                      t.unread > 0 && 'font-semibold',
                    )}
                  >
                    {t.counterpartName || t.counterpart || '(unknown)'}
                    {t.messageCount > 1 && (
                      <span className="ml-1 text-xs text-muted-foreground">{t.messageCount}</span>
                    )}
                  </p>
                  <time
                    className="shrink-0 text-xs text-muted-foreground"
                    dateTime={t.lastMessageAt}
                  >
                    {timeAgo(t.lastMessageAt)}
                  </time>
                </div>
                <p
                  className={cn(
                    'truncate text-sm',
                    t.unread > 0 ? 'text-foreground' : 'text-muted-foreground',
                  )}
                >
                  {t.starred && (
                    <Star
                      className="mr-1 inline size-3 fill-warning text-warning"
                      aria-label="Starred"
                    />
                  )}
                  {t.subject}
                </p>
                <p className="truncate text-xs text-muted-foreground">{t.snippet}</p>
                <div className="mt-1 flex flex-wrap gap-1">
                  {t.needsApproval && <Badge variant="warning">AI draft waiting</Badge>}
                  {t.hasAttachments && (
                    <Badge variant="outline">
                      <Paperclip className="size-3" aria-hidden /> Attachment
                    </Badge>
                  )}
                  {t.labels.map((l) => (
                    <Badge key={l} variant="secondary">
                      {l}
                    </Badge>
                  ))}
                  {t.address && <Badge variant="outline">{t.address}</Badge>}
                </div>
              </div>
            </Link>
          </li>
        ))}
      </ul>
      {(page > 1 || list.data.more) && (
        <div className="flex justify-between p-3">
          <Button
            variant="outline"
            size="sm"
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >
            Newer
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!list.data.more}
            onClick={() => setPage(page + 1)}
          >
            Older
          </Button>
        </div>
      )}
    </div>
  );
}

function AuthBadges({ auth }) {
  if (!auth) return null;
  const pass = ['spf', 'dkim', 'dmarc'].filter((k) => auth[k] === 'pass');
  if (pass.length === 3)
    return (
      <span
        className="inline-flex items-center gap-1 text-xs text-success"
        title="SPF, DKIM and DMARC passed"
      >
        <ShieldCheck className="size-3.5" aria-hidden /> Verified sender
      </span>
    );
  return null;
}

function EmailMessage({ m, open, onToggle, onApproved, onEditDraft }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [images, setImages] = useState(false);
  const approve = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/email/messages/${m.id}/approve`, {}),
    onSuccess: () => {
      toast.success('Sent');
      onApproved();
    },
    onError: (e) => toast.error(e.message),
  });
  const cancel = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/email/messages/${m.id}/cancel`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['email', workspace.id] });
      toast.success(m.status === 'scheduled' ? 'Moved back to drafts' : 'Draft discarded');
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <article
      className={cn(
        'rounded-xl border border-border bg-card',
        m.status === 'pending_approval' && 'border-warning/50',
        m.status === 'draft' && 'border-dashed',
      )}
      aria-label={`Email from ${who(m.from)}`}
    >
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full min-w-0 items-start gap-3 p-4 text-left"
        aria-expanded={open}
      >
        <div className="min-w-0 flex-1">
          <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-sm">
            <span className="font-semibold">{who(m.from)}</span>
            <span className="min-w-0 truncate text-xs text-muted-foreground">
              &lt;{m.from.address}&gt;
            </span>
            {m.aiGenerated && (
              <Badge variant="default">
                <Sparkles className="size-3" aria-hidden /> AI
              </Badge>
            )}
            <AuthBadges auth={m.auth} />
          </p>
          <p className="truncate text-xs text-muted-foreground">
            to {addrList(m.to) || '(undisclosed)'}
            {m.cc.length > 0 && `, cc ${addrList(m.cc)}`}
            {m.bcc.length > 0 && `, bcc ${addrList(m.bcc)}`}
          </p>
        </div>
        <div className="shrink-0 text-right text-xs text-muted-foreground">
          <time dateTime={m.at}>{formatDate(m.at, { time: true })}</time>
          <div className="mt-1">
            {m.status === 'scheduled' && <Badge variant="default">Scheduled</Badge>}
            {m.status === 'pending_approval' && (
              <Badge variant="warning">Waiting for approval</Badge>
            )}
            {m.status === 'draft' && <Badge variant="secondary">Draft</Badge>}
            {m.status === 'queued' && <Badge variant="secondary">Sending…</Badge>}
            {m.status === 'delivered' && <Badge variant="success">Delivered</Badge>}
            {['failed', 'bounced', 'complained'].includes(m.status) && (
              <Badge variant="danger">
                {m.status === 'bounced'
                  ? 'Bounced'
                  : m.status === 'complained'
                    ? 'Marked as spam'
                    : 'Not sent'}
              </Badge>
            )}
          </div>
        </div>
      </button>
      {!open ? (
        <p className="-mt-2 truncate px-4 pb-3 text-sm text-muted-foreground">{m.text}</p>
      ) : (
        <div className="space-y-3 px-4 pb-4">
          {m.warning && (
            <Alert variant="danger" title="Be careful with this email">
              {m.warning}
            </Alert>
          )}
          {m.error && ['failed', 'bounced'].includes(m.status) && (
            <Alert variant="danger">{m.error}</Alert>
          )}
          {m.remoteImages && !images && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">
              Images are hidden to protect your privacy.
              <Button size="sm" variant="outline" onClick={() => setImages(true)}>
                Show images
              </Button>
            </div>
          )}
          <MessageBody html={m.html} showImages={images} attachments={m.attachments} />
          {m.attachments.filter((a) => !a.inline).length > 0 && (
            <ul className="flex flex-wrap gap-2" aria-label="Attachments">
              {m.attachments
                .filter((a) => !a.inline)
                .map((a) => (
                  <li key={`${a.filename}-${a.size}`} className="max-w-full">
                    {a.blocked ? (
                      <span
                        className="flex items-center gap-1 rounded-md border border-danger/40 px-2 py-1 text-xs text-danger"
                        title={a.blocked}
                      >
                        <AlertTriangle className="size-3" aria-hidden /> {a.filename}: {a.blocked}
                      </span>
                    ) : (
                      <a
                        href={a.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex max-w-full items-center gap-1 rounded-md border border-border px-2 py-1 text-xs hover:bg-muted"
                      >
                        <Paperclip className="size-3 shrink-0" aria-hidden />
                        <span className="min-w-0 truncate">{a.filename}</span>
                        <span className="shrink-0 text-muted-foreground">
                          {Math.max(1, Math.round(a.size / 1024))} KB
                        </span>
                      </a>
                    )}
                  </li>
                ))}
            </ul>
          )}
          {m.status === 'pending_approval' && (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => approve.mutate()} loading={approve.isPending}>
                <Send /> Approve and send
              </Button>
              <Button variant="outline" onClick={() => onEditDraft(m)}>
                Edit first
              </Button>
              <Button variant="ghost" onClick={() => cancel.mutate()} loading={cancel.isPending}>
                Discard
              </Button>
            </div>
          )}
          {m.status === 'scheduled' && (
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <Clock className="size-4" aria-hidden /> Sends{' '}
              {formatDate(m.scheduledAt, { time: true })}
              <Button
                size="sm"
                variant="outline"
                onClick={() => cancel.mutate()}
                loading={cancel.isPending}
              >
                Cancel sending
              </Button>
            </div>
          )}
          {m.status === 'draft' && (
            <Button size="sm" variant="outline" onClick={() => onEditDraft(m)}>
              <PenSquare /> Continue editing
            </Button>
          )}
        </div>
      )}
    </article>
  );
}

function LabelDialog({ thread, onClose, onSave }) {
  const [text, setText] = useState(thread.labels.join(', '));
  return (
    <Dialog
      open
      onClose={onClose}
      title="Labels"
      description="Separate labels with commas, like Orders, VIP."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() =>
              onSave(
                text
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean)
                  .slice(0, 10),
              )
            }
          >
            Save labels
          </Button>
        </>
      }
    >
      <Input aria-label="Labels" value={text} onChange={(e) => setText(e.target.value)} autoFocus />
    </Dialog>
  );
}

function ThreadView({ threadId, addresses, onBack }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [compose, setCompose] = useState(null);
  const [openIds, setOpenIds] = useState(null);
  const [labels, setLabels] = useState(false);
  const [summary, setSummary] = useState(null);
  const q = useQuery({
    queryKey: ['email', workspace.id, 'thread', threadId],
    queryFn: () => api.get(`/w/${workspace.id}/email/threads/${threadId}`),
  });
  useEffect(() => {
    setCompose(null);
    setOpenIds(null);
    setSummary(null);
  }, [threadId]);
  useEffect(() => {
    if (q.data) qc.invalidateQueries({ queryKey: ['email', workspace.id, 'overview'] });
  }, [q.data?.thread?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = () => qc.invalidateQueries({ queryKey: ['email', workspace.id] });
  const patch = useMutation({
    mutationFn: (body) => api.patch(`/w/${workspace.id}/email/threads/${threadId}`, body),
    onSuccess: (_, body) => {
      refresh();
      if (body.folder) {
        toast.success(
          body.folder === 'trash'
            ? 'Moved to trash'
            : body.folder === 'archive'
              ? 'Archived'
              : 'Moved to inbox',
        );
        onBack();
      }
    },
    onError: (e) => toast.error(e.message),
  });
  const spam = useMutation({
    mutationFn: (body) => api.post(`/w/${workspace.id}/email/threads/${threadId}/spam`, body),
    onSuccess: (_, body) => {
      toast.success(body.spam ? 'Marked as spam' : 'Moved to inbox');
      refresh();
      onBack();
    },
    onError: (e) => toast.error(e.message),
  });
  const summarise = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/email/threads/${threadId}/ai`, { action: 'summarise' }),
    onSuccess: (r) => setSummary(r.text),
    onError: (e) => toast.error(e.message),
  });
  if (q.isError) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data) return <Skeleton className="h-96" />;
  const { thread: t, messages } = q.data;
  const last = messages.filter((m) => !['draft'].includes(m.status)).at(-1);
  const isOpen = (m) =>
    openIds ? openIds.includes(m.id) : m.id === last?.id || m.status !== 'received';
  return (
    <div className="min-w-0 space-y-4">
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Back to list"
          onClick={onBack}
          className="lg:hidden"
        >
          <ArrowLeft />
        </Button>
        <h2 className="min-w-0 flex-1 basis-56 break-words text-lg font-semibold">{t.subject}</h2>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t.starred ? 'Unstar' : 'Star'}
          onClick={() => patch.mutate({ starred: !t.starred })}
        >
          <Star className={cn(t.starred && 'fill-warning text-warning')} />
        </Button>
        <Button variant="ghost" size="icon" aria-label="Labels" onClick={() => setLabels(true)}>
          <Tag />
        </Button>
        {t.folder !== 'archive' && (
          <Button
            variant="ghost"
            size="icon"
            aria-label="Archive"
            onClick={() => patch.mutate({ folder: 'archive' })}
          >
            <Archive />
          </Button>
        )}
        {t.folder === 'spam' ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => spam.mutate({ spam: false, rule: true })}
          >
            Not spam
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="icon"
            aria-label="Report spam"
            onClick={() => spam.mutate({ spam: true, rule: true })}
          >
            <ShieldAlert />
          </Button>
        )}
        {t.folder === 'trash' ? (
          <Button variant="outline" size="sm" onClick={() => patch.mutate({ folder: 'inbox' })}>
            Restore
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="icon"
            aria-label="Delete"
            onClick={() => patch.mutate({ folder: 'trash' })}
          >
            <Trash2 />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon"
          aria-label="Mark as unread"
          onClick={() => patch.mutate({ unread: true }, { onSuccess: onBack })}
        >
          <Mail />
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {t.address && <Badge variant="outline">{t.address}</Badge>}
        {t.addressKind === 'personal' && <Badge variant="secondary">Private to you</Badge>}
        {t.labels.map((l) => (
          <Badge key={l} variant="secondary">
            {l}
          </Badge>
        ))}
        {t.contact && (
          <Link
            className="text-primary hover:underline"
            to={wsPath(workspace, `contacts/${t.contact.id}`)}
          >
            Contact: {t.contact.name || t.contact.email}
          </Link>
        )}
        {t.conversationId && (
          <Link
            className="text-primary hover:underline"
            to={wsPath(workspace, `inbox/${t.conversationId}`)}
          >
            Open in inbox
          </Link>
        )}
        {messages.length > 2 && (
          <Button
            size="sm"
            variant="ghost"
            loading={summarise.isPending}
            onClick={() => summarise.mutate()}
          >
            <Sparkles /> Summarise
          </Button>
        )}
      </div>
      {t.spamReason && t.folder === 'spam' && (
        <Alert variant="warning" title="Why this is in spam">
          {t.spamReason}
        </Alert>
      )}
      {summary && (
        <Alert variant="info" title="Summary">
          <span className="whitespace-pre-line">{summary}</span>
        </Alert>
      )}
      <div className="space-y-3">
        {messages.map((m) => (
          <EmailMessage
            key={m.id}
            m={m}
            open={isOpen(m)}
            onToggle={() =>
              setOpenIds((ids) => {
                const cur = ids ?? messages.filter(isOpen).map((x) => x.id);
                return cur.includes(m.id) ? cur.filter((x) => x !== m.id) : [...cur, m.id];
              })
            }
            onApproved={refresh}
            onEditDraft={(d) =>
              setCompose({
                mode: 'reply',
                initial: draftInitial(d, addresses),
                replaceId: d.status === 'pending_approval' ? d.id : null,
              })
            }
          />
        ))}
      </div>
      {compose ? (
        <div className="rounded-xl border border-border bg-card p-4">
          <Composer
            key={JSON.stringify(compose.initial?.draftId ?? compose.mode)}
            addresses={addresses}
            thread={t}
            mode={compose.mode}
            initial={compose.initial}
            compact
            onDone={async () => {
              if (compose.replaceId)
                await api
                  .post(`/w/${workspace.id}/email/messages/${compose.replaceId}/cancel`)
                  .catch(() => null);
              setCompose(null);
              refresh();
            }}
            onCancel={() => setCompose(null)}
          />
        </div>
      ) : (
        t.folder !== 'spam' && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setCompose({ mode: 'reply' })}>
              <Reply /> Reply
            </Button>
            <Button variant="outline" onClick={() => setCompose({ mode: 'replyAll' })}>
              <ReplyAll /> Reply all
            </Button>
            <Button
              variant="outline"
              onClick={() =>
                setCompose({
                  mode: 'forward',
                  initial: {
                    subject: `Fwd: ${t.subject}`,
                    body: `\n\n---------- Forwarded message ----------\nFrom: ${who(last?.from)} <${last?.from.address}>\nSubject: ${last?.subject}\n\n${last?.text ?? ''}`,
                  },
                })
              }
            >
              <Forward /> Forward
            </Button>
          </div>
        )
      )}
      {labels && (
        <LabelDialog
          thread={t}
          onClose={() => setLabels(false)}
          onSave={(l) => {
            patch.mutate({ labels: l });
            setLabels(false);
            nav('.', { replace: true });
          }}
        />
      )}
    </div>
  );
}

export default function Email() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const nav = useNavigate();
  const { threadId } = useParams();
  const [sp, setSp] = useSearchParams();
  const folder = sp.get('folder') || 'inbox';
  const label = sp.get('label') || '';
  const address = sp.get('address') || '';
  const [search, setSearch] = useState(sp.get('q') || '');
  const [composing, setComposing] = useState(sp.get('compose') === '1');
  const o = useOverview();
  useEffect(() => {
    const s = getSocket();
    const on = () => qc.invalidateQueries({ queryKey: ['email', workspace.id] });
    s.on('email.updated', on);
    return () => {
      s.off('email.updated', on);
    };
  }, [qc, workspace.id]);
  const pick = (p) => {
    const next = new URLSearchParams();
    next.set('folder', p.folder);
    if (p.label) next.set('label', p.label);
    nav(`${wsPath(workspace, 'email')}?${next}`);
    setSearch('');
  };
  if (o.isError)
    return (
      <div className="p-6">
        <ErrorState error={o.error} onRetry={o.refetch} />
      </div>
    );
  if (!o.data)
    return (
      <div className="p-6">
        <Skeleton className="h-96" />
      </div>
    );
  const d = o.data;
  const ready = d.domains.some((x) => x.status === 'active' || x.status === 'paused');
  const sendable = d.addresses.filter((a) => a.kind !== 'alias');
  const back = () => nav(`${wsPath(workspace, 'email')}?${sp}`);

  if (!d.domains.length || (!ready && !d.addresses.length))
    return (
      <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
        <h1 className="mb-1 text-2xl font-semibold">Business Email</h1>
        <p className="mb-6 text-muted-foreground">
          Send and receive as info@yourbusiness.com, right here next to your chats.
        </p>
        <EmptyState
          icon={Mail}
          title={
            d.domains.length ? 'Finish setting up your domain' : 'Use your own domain for email'
          }
          description="We’ll walk you through it step by step: pick an option, add a few DNS records (we check them live), create your addresses and send a test."
          action={
            <Link
              className={buttonVariants()}
              to={wsPath(
                workspace,
                d.domains.length ? `email/domains/${d.domains[0].id}` : 'email/domains/new',
              )}
            >
              {d.domains.length ? 'Continue setup' : 'Set up business email'}
            </Link>
          }
        />
      </div>
    );

  return (
    <div className="flex h-full min-h-[calc(100dvh-4rem)] min-w-0 flex-col">
      <div className="flex min-w-0 flex-wrap items-center gap-2 border-b border-border px-4 py-3">
        <h1 className="mr-auto text-lg font-semibold sm:mr-2">Email</h1>
        <form
          role="search"
          className="order-last flex min-w-0 flex-[2_1_10rem] items-center gap-2 sm:order-none sm:flex-1 sm:basis-48"
          onSubmit={(e) => {
            e.preventDefault();
            const next = new URLSearchParams(sp);
            if (search.trim()) next.set('q', search.trim());
            else next.delete('q');
            nav(`${wsPath(workspace, 'email')}?${next}`);
          }}
        >
          <div className="relative min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground"
              aria-hidden
            />
            <Input
              aria-label="Search email"
              placeholder="Search subject, sender or text"
              className="pl-8"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </form>
        {sendable.length > 1 && (
          <select
            aria-label="Address"
            className="order-last h-9 min-w-0 flex-[1_1_8rem] rounded-lg border border-input bg-card px-2 text-sm sm:order-none sm:flex-none"
            value={address}
            onChange={(e) => {
              const next = new URLSearchParams(sp);
              if (e.target.value) next.set('address', e.target.value);
              else next.delete('address');
              setSp(next);
            }}
          >
            <option value="">All addresses</option>
            {sendable.map((a) => (
              <option key={a.id} value={a.id}>
                {a.address}
              </option>
            ))}
          </select>
        )}
        <Button onClick={() => setComposing(true)}>
          <PenSquare /> Compose
        </Button>
        <Link
          className={buttonVariants({ variant: 'outline' })}
          to={wsPath(workspace, 'email/settings')}
          aria-label="Email settings"
          title="Email settings"
        >
          <SettingsIcon /> <span className="hidden sm:inline">Settings</span>
        </Link>
      </div>
      {d.domains.some((x) => x.paused) && (
        <Alert
          variant="danger"
          className="mx-4 mt-3"
          title="Sending is paused for one of your domains"
        >
          {d.domains.find((x) => x.paused).pauseReason} You can still receive and read email.
        </Alert>
      )}
      <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] lg:grid-cols-[200px_minmax(0,22rem)_minmax(0,1fr)] lg:grid-rows-1">
        <aside className="min-w-0 border-b border-border px-2 py-1.5 lg:border-b-0 lg:border-r lg:p-2">
          <FolderNav data={d} folder={folder} label={label} onPick={pick} />
        </aside>
        <section
          className={cn(
            'min-w-0 overflow-y-auto border-border lg:border-r',
            threadId && 'hidden lg:block',
          )}
          aria-label="Email list"
        >
          <ThreadList
            folder={folder}
            label={label}
            q={sp.get('q') || ''}
            address={address}
            activeId={threadId}
          />
        </section>
        <section
          className={cn('min-w-0 overflow-y-auto p-4', !threadId && 'hidden lg:block')}
          aria-label="Email"
        >
          {threadId ? (
            <ThreadView threadId={threadId} addresses={d.addresses} onBack={back} />
          ) : (
            <div className="grid h-full place-items-center text-sm text-muted-foreground">
              Select an email to read it.
            </div>
          )}
        </section>
      </div>
      {composing && (
        <Dialog open size="lg" onClose={() => setComposing(false)} title="New email">
          <Composer
            addresses={d.addresses}
            domains={d.domains}
            onDone={(r) => {
              setComposing(false);
              if (r?.threadId) nav(wsPath(workspace, `email/t/${r.threadId}?folder=sent`));
            }}
            onCancel={() => setComposing(false)}
          />
        </Dialog>
      )}
    </div>
  );
}
