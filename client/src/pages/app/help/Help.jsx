import { Fragment, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowLeft,
  BookOpen,
  Bot,
  CheckCircle2,
  Clock,
  Compass,
  ExternalLink,
  LifeBuoy,
  MessageCircle,
  PlayCircle,
  Search,
  Send,
  Ticket,
  UserRound,
} from 'lucide-react';
import { api } from '@/lib/api';
import { cn, timeAgo } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Dialog } from '@/components/ui/dialog';

/** Renders the guides' tiny markup: **bold** and `code`. */
export function Inline({ text }) {
  const parts = String(text ?? '').split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((p, i) =>
    p.startsWith('**') && p.endsWith('**') ? (
      <strong key={i} className="font-semibold text-foreground">
        {p.slice(2, -2)}
      </strong>
    ) : p.startsWith('`') && p.endsWith('`') ? (
      <code key={i} className="rounded bg-muted px-1 py-0.5 text-[0.85em]">
        {p.slice(1, -1)}
      </code>
    ) : (
      <Fragment key={i}>{p}</Fragment>
    ),
  );
}

const plain = (s) => String(s ?? '').replace(/\*\*|`/g, '');

/** Same scoring as the server's searchArticles(): every word must appear somewhere. */
function search(articles, q) {
  const words = q
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 1);
  if (!words.length) return [];
  return articles
    .map((a) => {
      const title = a.title.toLowerCase();
      const body = [a.summary, ...a.steps, ...(a.tips ?? [])].map(plain).join(' ').toLowerCase();
      let score = 0;
      for (const w of words) {
        if (title.includes(w)) score += 3;
        else if (body.includes(w)) score += 1;
        else return null;
      }
      return { a, score };
    })
    .filter(Boolean)
    .sort((x, y) => y.score - x.score)
    .map((x) => x.a);
}

function VideoEmbed({ url, title }) {
  const yt = url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/))([\w-]{11})/);
  const vimeo = url.match(/vimeo\.com\/(?:video\/)?(\d+)/);
  const src = yt
    ? `https://www.youtube-nocookie.com/embed/${yt[1]}`
    : vimeo
      ? `https://player.vimeo.com/video/${vimeo[1]}`
      : null;
  return (
    <div className="aspect-video w-full overflow-hidden rounded-xl border bg-black">
      {src ? (
        <iframe
          src={src}
          title={title}
          className="size-full"
          allow="accelerometer; encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
        />
      ) : (
        <video src={url} controls className="size-full" preload="metadata">
          <track kind="captions" />
        </video>
      )}
    </div>
  );
}

function ArticleView({ article, workspace, onBack }) {
  return (
    <div className="space-y-6">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> All guides
      </button>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{article.title}</h1>
        <p className="mt-1 text-muted-foreground">{article.summary}</p>
        <p className="mt-2 inline-flex items-center gap-1 text-xs text-muted-foreground">
          <Clock className="size-3.5" /> About {article.minutes} minutes
        </p>
      </div>
      {article.videoUrl && <VideoEmbed url={article.videoUrl} title={article.title} />}
      <Card>
        <CardContent className="pt-6">
          <ol className="space-y-4">
            {article.steps.map((s, i) => (
              <li key={i} className="flex gap-3">
                <span className="grid size-7 shrink-0 place-items-center rounded-full bg-primary/10 text-sm font-semibold text-primary">
                  {i + 1}
                </span>
                <p className="min-w-0 pt-0.5 text-sm leading-relaxed text-muted-foreground">
                  <Inline text={s} />
                </p>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>
      {article.tips?.length > 0 && (
        <div className="rounded-xl border border-primary/20 bg-primary/5 p-4">
          <p className="text-sm font-semibold">Good to know</p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            {article.tips.map((t, i) => (
              <li key={i}>
                <Inline text={t} />
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {article.app && (
          <Link className={buttonVariants()} to={wsPath(workspace, article.app)}>
            Open it now
          </Link>
        )}
        <a
          className={buttonVariants({ variant: 'outline' })}
          href={`/guide/${article.slug}`}
          target="_blank"
          rel="noreferrer"
        >
          Printable version <ExternalLink className="size-4" />
        </a>
      </div>
    </div>
  );
}

function NewTicketDialog({ workspace, open, onClose, initial }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [form, setForm] = useState({
    subject: '',
    category: 'question',
    priority: 'normal',
    body: '',
  });
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const effective = { ...form, subject: form.subject || initial || '' };

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      const { ticket } = await api.post(`/w/${workspace.id}/help/tickets`, {
        ...effective,
        page: document.referrer ? new URL(document.referrer).pathname : null,
      });
      toast.success(
        ticket.handler === 'ai'
          ? `Ticket #${ticket.number} sent. Our assistant is looking at it now.`
          : `Ticket #${ticket.number} sent. We'll email you when we reply.`,
      );
      qc.invalidateQueries({ queryKey: ['help-tickets', workspace.id] });
      onClose();
      navigate(wsPath(workspace, `help/tickets/${ticket.id}`));
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Contact support"
      description="A person on our team will reply, usually within one working day."
    >
      <form onSubmit={submit} className="space-y-4">
        <Field label="Subject" error={errors.subject}>
          {(a) => (
            <Input
              {...a}
              value={effective.subject}
              onChange={set('subject')}
              maxLength={200}
              autoFocus
            />
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="What is it about?">
            {(a) => (
              <Select {...a} value={form.category} onChange={set('category')}>
                <option value="question">A question</option>
                <option value="problem">Something isn’t working</option>
                <option value="billing">Billing</option>
                <option value="feature">An idea or request</option>
                <option value="other">Something else</option>
              </Select>
            )}
          </Field>
          <Field label="How urgent?">
            {(a) => (
              <Select {...a} value={form.priority} onChange={set('priority')}>
                <option value="normal">Normal</option>
                <option value="high">Urgent: it’s stopping my business</option>
              </Select>
            )}
          </Field>
        </div>
        <Field
          label="Tell us what happened"
          hint="What you clicked, what you expected and what you saw. Screens or error messages help."
          error={errors.body}
        >
          {(a) => (
            <Textarea {...a} rows={6} value={form.body} onChange={set('body')} maxLength={8000} />
          )}
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            <Send className="size-4" /> Send
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const STATUS = {
  open: ['Waiting for us', 'warning'],
  waiting: ['Waiting for you', 'default'],
  solved: ['Solved', 'success'],
};

function TicketList({ workspace, onNew }) {
  const q = useQuery({
    queryKey: ['help-tickets', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/help/tickets`),
  });
  return (
    <Card>
      <CardHeader className="flex-row items-start gap-3">
        <div className="min-w-0 flex-1">
          <CardTitle className="flex items-center gap-2">
            <Ticket className="size-4" /> Your support tickets
          </CardTitle>
          <CardDescription>Everyone on your team can see these.</CardDescription>
        </div>
        <Button size="sm" variant="outline" className="shrink-0" onClick={onNew}>
          New ticket
        </Button>
      </CardHeader>
      <CardContent>
        {q.isLoading ? (
          <Skeleton className="h-16" />
        ) : !q.data?.tickets?.length ? (
          <p className="text-sm text-muted-foreground">No tickets yet.</p>
        ) : (
          <ul className="divide-y">
            {q.data.tickets.map((t) => (
              <li key={t.id}>
                <Link
                  to={wsPath(workspace, `help/tickets/${t.id}`)}
                  className="flex items-center gap-3 py-3 hover:bg-muted/40"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">
                      #{t.number} · {t.subject}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      Updated {timeAgo(t.lastReplyAt ?? t.createdAt)}
                    </span>
                  </span>
                  <Badge variant={STATUS[t.status]?.[1]} className="shrink-0">
                    {STATUS[t.status]?.[0] ?? t.status}
                  </Badge>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export default function Help() {
  const { workspace } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('all');
  const [ticketOpen, setTicketOpen] = useState(false);
  const data = useQuery({
    queryKey: ['help-articles', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/help/articles`),
    staleTime: 5 * 60_000,
  });
  const articles = useMemo(() => data.data?.articles ?? [], [data.data]);
  const results = useMemo(() => search(articles, q), [articles, q]);
  const slug = params.get('guide');
  const article = slug ? articles.find((a) => a.slug === slug) : null;
  const open = (s) => {
    setParams(s ? { guide: s } : {});
    window.scrollTo({ top: 0 });
  };

  if (data.isError) return <ErrorState error={data.error} onRetry={data.refetch} />;
  if (data.isLoading) return <Skeleton className="h-96" />;
  if (article)
    return <ArticleView article={article} workspace={workspace} onBack={() => open(null)} />;

  const shown = cat === 'all' ? articles : articles.filter((a) => a.category === cat);
  const asking = q.trim().length > 2;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Help"
        description="Step-by-step guides in plain language, short videos and a real person when you need one."
        actions={
          <Button
            variant="outline"
            onClick={() =>
              window.dispatchEvent(new CustomEvent('tour:start', { detail: { key: '' } }))
            }
          >
            <Compass className="size-4" /> Take the tour
          </Button>
        }
      />

      <Card className="border-primary/30">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <LifeBuoy className="size-4" /> Ask a question
          </CardTitle>
          <CardDescription>
            Type what you want to do, like “connect WhatsApp” or “sell airtime”. We’ll find the
            guide.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="How do I…"
              className="pl-9"
              aria-label="Search the guides"
            />
          </div>
          {asking && (
            <div className="space-y-2">
              {results.slice(0, 4).map((a) => (
                <button
                  type="button"
                  key={a.slug}
                  onClick={() => open(a.slug)}
                  className="block w-full rounded-lg border p-3 text-left hover:border-primary/40 hover:bg-muted/40"
                >
                  <span className="block text-sm font-medium">{a.title}</span>
                  <span className="block text-xs text-muted-foreground">{a.summary}</span>
                </button>
              ))}
              <div className="rounded-lg bg-muted/50 p-3 text-sm">
                {results.length ? 'Not what you needed?' : 'No guide matches that yet.'}{' '}
                {data.data.supportChatUrl && (
                  <>
                    <a
                      className="font-medium text-primary underline"
                      href={data.data.supportChatUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Chat with our assistant
                    </a>
                    {data.data.ticketsEnabled ? ' or ' : '.'}
                  </>
                )}
                {data.data.ticketsEnabled && (
                  <button
                    type="button"
                    className="font-medium text-primary underline"
                    onClick={() => setTicketOpen(true)}
                  >
                    ask a person
                  </button>
                )}
                {!data.data.ticketsEnabled && data.data.supportEmail && (
                  <>
                    {' '}
                    Email{' '}
                    <a className="underline" href={`mailto:${data.data.supportEmail}`}>
                      {data.data.supportEmail}
                    </a>
                  </>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <div>
        <div className="mb-3 flex flex-wrap gap-2" role="tablist" aria-label="Guide topics">
          {[{ key: 'all', label: 'All guides' }, ...data.data.categories].map((c) => (
            <button
              type="button"
              role="tab"
              aria-selected={cat === c.key}
              key={c.key}
              onClick={() => setCat(c.key)}
              className={cn(
                'rounded-full border px-3 py-1 text-sm',
                cat === c.key
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'hover:bg-muted',
              )}
            >
              {c.label}
            </button>
          ))}
        </div>
        {!shown.length ? (
          <EmptyState icon={BookOpen} title="No guides here yet" />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {shown.map((a) => (
              <button
                type="button"
                key={a.slug}
                onClick={() => open(a.slug)}
                className="flex min-w-0 flex-col rounded-xl border bg-card p-4 text-left transition hover:border-primary/40 hover:shadow-sm"
              >
                <span className="flex items-start gap-2">
                  <span className="min-w-0 flex-1 font-medium">{a.title}</span>
                  {a.videoUrl && (
                    <PlayCircle className="size-4 shrink-0 text-primary" aria-label="Has a video" />
                  )}
                </span>
                <span className="mt-1 line-clamp-2 text-sm text-muted-foreground">{a.summary}</span>
                <span className="mt-auto pt-3 text-xs text-muted-foreground">{a.minutes} min</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {data.data.ticketsEnabled ? (
          <TicketList workspace={workspace} onNew={() => setTicketOpen(true)} />
        ) : (
          <Card>
            <CardHeader>
              <CardTitle>Contact us</CardTitle>
              <CardDescription>
                {data.data.supportEmail ? (
                  <>
                    Email{' '}
                    <a className="underline" href={`mailto:${data.data.supportEmail}`}>
                      {data.data.supportEmail}
                    </a>
                  </>
                ) : (
                  'Use the chat on our website.'
                )}
              </CardDescription>
            </CardHeader>
          </Card>
        )}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <MessageCircle className="size-4" /> More ways to learn
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <a
              className="flex items-center gap-2 underline"
              href="/guide"
              target="_blank"
              rel="noreferrer"
            >
              <BookOpen className="size-4" /> The full guide (good for printing or sharing with
              staff)
            </a>
            <a
              className="flex items-center gap-2 underline"
              href="/developers"
              target="_blank"
              rel="noreferrer"
            >
              <ExternalLink className="size-4" /> Developer API docs (for your web person)
            </a>
            {data.data.supportChatUrl && (
              <a
                className="flex items-center gap-2 underline"
                href={data.data.supportChatUrl}
                target="_blank"
                rel="noreferrer"
              >
                <MessageCircle className="size-4" /> Chat with our support assistant
              </a>
            )}
          </CardContent>
        </Card>
      </div>

      <NewTicketDialog
        workspace={workspace}
        open={ticketOpen}
        onClose={() => setTicketOpen(false)}
        initial={asking ? q.trim() : ''}
      />
    </div>
  );
}

/** Help → one support ticket, with the conversation and a reply box. */
export function TicketDetail() {
  const { workspace } = useWorkspace();
  const { ticketId } = useParams();
  const qc = useQueryClient();
  const key = ['help-ticket', workspace.id, ticketId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/help/tickets/${ticketId}`),
    // While the assistant is writing, check every couple of seconds.
    refetchInterval: (query) => (query.state.data?.ticket?.aiPending ? 2000 : false),
  });
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const act = async (path, done) => {
    setBusy(true);
    try {
      const r = await api.post(`/w/${workspace.id}/help/tickets/${ticketId}/${path}`);
      qc.setQueryData(key, r);
      qc.invalidateQueries({ queryKey: ['help-tickets', workspace.id] });
      toast.success(done);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  const reply = async (e) => {
    e.preventDefault();
    if (!body.trim()) return;
    setBusy(true);
    try {
      const r = await api.post(`/w/${workspace.id}/help/tickets/${ticketId}/replies`, { body });
      qc.setQueryData(key, r);
      qc.invalidateQueries({ queryKey: ['help-tickets', workspace.id] });
      setBody('');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (q.isError) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (q.isLoading) return <Skeleton className="h-96" />;
  const t = q.data.ticket;
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Link
        to={wsPath(workspace, 'help')}
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Help
      </Link>
      <div className="flex flex-wrap items-start gap-3">
        <h1 className="min-w-0 flex-1 text-xl font-semibold">
          #{t.number} · {t.subject}
        </h1>
        <Badge variant={STATUS[t.status]?.[1]}>{STATUS[t.status]?.[0] ?? t.status}</Badge>
      </div>
      <ol className="space-y-3">
        {t.messages.map((m) => (
          <li
            key={m.id}
            className={cn(
              'rounded-xl border p-4',
              m.author === 'staff' ? 'border-primary/30 bg-primary/5' : 'bg-card',
              m.author === 'bot' && 'border-dashed bg-muted/30',
            )}
          >
            <p className="mb-1 flex items-center gap-1 text-xs text-muted-foreground">
              {m.author === 'bot' && <Bot className="size-3.5" />}
              {m.author === 'staff'
                ? 'Support team'
                : m.author === 'bot'
                  ? 'AI assistant'
                  : (m.name ?? 'You')}{' '}
              · {timeAgo(m.createdAt)}
            </p>
            <p className="whitespace-pre-wrap break-words text-sm">{m.body}</p>
          </li>
        ))}
        {t.aiPending && (
          <li className="flex items-center gap-2 rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
            <Bot className="size-4 animate-pulse" /> The AI assistant is writing a reply…
          </li>
        )}
      </ol>
      {t.handler === 'ai' && !t.aiPending && t.status === 'waiting' && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-4">
          <p className="min-w-0 flex-1 text-sm">Did this answer your question?</p>
          <Button
            size="sm"
            disabled={busy}
            onClick={() => act('solve', 'Great! We’ve marked this ticket solved.')}
          >
            <CheckCircle2 className="size-4" /> Yes, this solved it
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => act('escalate', 'A person from our team will reply here.')}
          >
            <UserRound className="size-4" /> Talk to a person
          </Button>
        </div>
      )}
      {t.handler === 'team' && t.status === 'open' && t.escalatedAt && (
        <p className="text-sm text-muted-foreground">
          A person from our support team will reply here. You’ll also get an email.
        </p>
      )}
      <form onSubmit={reply} className="space-y-2">
        <Textarea
          rows={4}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder={t.status === 'solved' ? 'Reply to reopen this ticket' : 'Write a reply'}
          aria-label="Your reply"
          maxLength={8000}
        />
        <div className="flex justify-end">
          <Button type="submit" disabled={busy || !body.trim()}>
            <Send className="size-4" /> Send reply
          </Button>
        </div>
      </form>
    </div>
  );
}
