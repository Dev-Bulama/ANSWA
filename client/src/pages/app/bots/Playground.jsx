import { useEffect, useRef, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Bot,
  ExternalLink,
  Gauge,
  RotateCcw,
  Send,
  ThumbsDown,
  ThumbsUp,
  User,
  UserRound,
} from 'lucide-react';
import { api, streamPost } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, Textarea } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/misc';
import { Dialog } from '@/components/ui/dialog';

const HANDOFF = {
  asked: 'Customer asked for a person',
  sentiment: 'Unhappy customer',
  high_value: 'High-value request',
  low_confidence: 'Couldn’t answer confidently',
  abuse: 'Abusive message',
};
const SUGGESTIONS = [
  'What are your opening hours?',
  'Do you deliver?',
  'How much does it cost?',
  'Can I speak to a person?',
];

/** Render answer text with [n] citations as small linked chips. */
function AnswerText({ text, sources, onCite }) {
  const parts = String(text).split(/(\[\d{1,2}\])/g);
  return (
    <p className="whitespace-pre-wrap">
      {parts.map((p, i) => {
        const m = p.match(/^\[(\d{1,2})\]$/);
        if (!m) return <span key={i}>{p}</span>;
        const n = Number(m[1]);
        const s = sources?.find((x) => x.n === n);
        return (
          <button
            key={i}
            type="button"
            onClick={() => onCite(n)}
            title={s?.title}
            className="mx-0.5 inline-flex h-4.5 min-w-4.5 items-center justify-center rounded bg-primary/15 px-1 align-super text-[10px] font-semibold text-primary hover:bg-primary/25"
          >
            {n}
          </button>
        );
      })}
    </p>
  );
}

function CorrectionDialog({ base, item, onClose }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const save = async () => {
    setBusy(true);
    try {
      await api.post(`${base}/feedback`, {
        question: item.question,
        answer: item.answer,
        rating: 'down',
        correction: text,
      });
      toast.success('Thanks! Saved as a high-priority answer. Ask again to see it.');
      qc.invalidateQueries({ queryKey: ['qa'] });
      onClose(true);
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={() => onClose(false)}
      title="Correct this answer"
      description={`Customer asked: “${item.question}”`}
      footer={
        <>
          <Button variant="outline" onClick={() => onClose(false)}>
            Cancel
          </Button>
          <Button onClick={save} loading={busy} disabled={text.trim().length < 2}>
            Save correction
          </Button>
        </>
      }
    >
      <Field
        label="The right answer"
        hint="It’s saved as a Q&A pair and used before other sources."
      >
        {(a) => (
          <Textarea
            {...a}
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={5}
            autoFocus
          />
        )}
      </Field>
    </Dialog>
  );
}

export default function Playground() {
  const { workspace } = useWorkspace();
  const { bot } = useOutletContext();
  const base = `/w/${workspace.id}/bots/${bot.id}`;
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState(null);
  const [correcting, setCorrecting] = useState(null);
  const [focusSource, setFocusSource] = useState(null);
  const endRef = useRef(null);
  const abortRef = useRef(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages]);
  useEffect(() => () => abortRef.current?.abort(), []);

  const send = async (textArg) => {
    const text = (textArg ?? input).trim();
    if (!text || busy) return;
    setInput('');
    const history = messages
      .filter((m) => !m.error)
      .map((m) => ({ role: m.role, content: m.content }));
    const id = Date.now();
    setMessages((m) => [
      ...m,
      { role: 'user', content: text, id: id - 1 },
      { role: 'assistant', content: '', id, question: text, streaming: true },
    ]);
    setSelected(id);
    setBusy(true);
    const patch = (fn) => setMessages((m) => m.map((x) => (x.id === id ? fn(x) : x)));
    abortRef.current = new AbortController();
    try {
      await streamPost(
        `${base}/chat`,
        { message: text, history },
        ({ event, data }) => {
          if (event === 'meta') patch((x) => ({ ...x, meta: data }));
          if (event === 'delta') patch((x) => ({ ...x, content: x.content + data.text }));
          if (event === 'reset') patch((x) => ({ ...x, content: '' }));
          if (event === 'done')
            patch((x) => ({ ...x, content: data.answer, done: data, streaming: false }));
          if (event === 'error') patch((x) => ({ ...x, error: data, streaming: false }));
        },
        { signal: abortRef.current.signal },
      );
    } catch (e) {
      if (e.name !== 'AbortError')
        patch((x) => ({
          ...x,
          error: { message: e.message, code: e.code, cta: e.cta },
          streaming: false,
        }));
    } finally {
      setBusy(false);
    }
  };

  const rate = async (msg, rating) => {
    if (rating === 'down')
      return setCorrecting({ question: msg.question, answer: msg.content, id: msg.id });
    await api.post(`${base}/feedback`, {
      question: msg.question,
      answer: msg.content,
      rating: 'up',
    });
    setMessages((m) => m.map((x) => (x.id === msg.id ? { ...x, rated: 'up' } : x)));
    toast.success('Thanks for the feedback');
  };

  const sel =
    messages.find((m) => m.id === selected) ??
    [...messages].reverse().find((m) => m.role === 'assistant');
  const info = sel?.done;
  const sources = sel?.meta?.sources ?? info?.sources ?? [];

  return (
    <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      <Card className="flex h-[calc(100dvh-20rem)] min-h-[28rem] min-w-0 flex-col">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <p className="text-sm font-medium">Chat as a customer would</p>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              abortRef.current?.abort();
              setMessages([]);
              setSelected(null);
            }}
            disabled={!messages.length}
          >
            <RotateCcw /> New chat
          </Button>
        </div>
        <div className="flex-1 space-y-4 overflow-y-auto p-4" aria-live="polite">
          {messages.length === 0 && (
            <div className="flex h-full flex-col items-center justify-center gap-4 text-center">
              <span className="grid h-12 w-12 place-items-center rounded-full bg-primary/10 text-primary">
                <Bot className="size-6" />
              </span>
              <div>
                <p className="font-medium">{bot.persona.greeting}</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Try a question your customers ask. Click any answer to see the sources behind it.
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                {SUGGESTIONS.map((s) => (
                  <Button key={s} variant="outline" size="sm" onClick={() => send(s)}>
                    {s}
                  </Button>
                ))}
              </div>
            </div>
          )}
          {messages.map((m) =>
            m.role === 'user' ? (
              <div key={m.id} className="flex justify-end gap-2">
                <div className="max-w-[80%] rounded-2xl rounded-tr-sm bg-primary px-3.5 py-2 text-sm text-primary-foreground">
                  {m.content}
                </div>
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-muted">
                  <User className="size-4 text-muted-foreground" />
                </span>
              </div>
            ) : (
              <div key={m.id} className="flex gap-2">
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-primary/10">
                  <Bot className="size-4 text-primary" />
                </span>
                <div className="min-w-0 max-w-[85%]">
                  <button
                    type="button"
                    onClick={() => setSelected(m.id)}
                    className={cn(
                      'block w-full rounded-2xl rounded-tl-sm border px-3.5 py-2 text-left text-sm',
                      m.id === sel?.id ? 'border-primary/40 bg-primary/5' : 'border-border bg-card',
                    )}
                  >
                    {m.error ? (
                      <span className="text-danger">{m.error.message}</span>
                    ) : m.content ? (
                      <AnswerText
                        text={m.content}
                        sources={m.meta?.sources}
                        onCite={(n) => {
                          setSelected(m.id);
                          setFocusSource(n);
                        }}
                      />
                    ) : (
                      <span className="inline-flex gap-1 py-1" aria-label="Thinking">
                        <span className="h-2 w-2 animate-bounce rounded-full bg-muted-foreground/50" />
                        <span className="h-2 w-2 animate-bounce rounded-full bg-muted-foreground/50 [animation-delay:120ms]" />
                        <span className="h-2 w-2 animate-bounce rounded-full bg-muted-foreground/50 [animation-delay:240ms]" />
                      </span>
                    )}
                  </button>
                  {m.error?.cta?.includes('add_key') && (
                    <Link
                      to={wsPath(workspace, 'settings/ai')}
                      className={buttonVariants({
                        size: 'sm',
                        variant: 'outline',
                        className: 'mt-2',
                      })}
                    >
                      Add your AI key
                    </Link>
                  )}
                  {m.done && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      {m.done.handoff && (
                        <Badge variant="warning">
                          <UserRound className="size-3" /> Would hand off: {HANDOFF[m.done.handoff]}
                        </Badge>
                      )}
                      {!m.done.answerable && (
                        <Badge variant="secondary">Logged as unanswered</Badge>
                      )}
                      {m.done.usage && (
                        <>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7"
                            onClick={() => rate(m, 'up')}
                            aria-label="Good answer"
                            disabled={Boolean(m.rated)}
                          >
                            <ThumbsUp className={m.rated === 'up' ? '!text-success' : ''} />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7"
                            onClick={() => rate(m, 'down')}
                            aria-label="Correct this answer"
                            disabled={Boolean(m.rated)}
                          >
                            <ThumbsDown className={m.rated === 'down' ? '!text-danger' : ''} />
                          </Button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ),
          )}
          <div ref={endRef} />
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
          className="flex items-end gap-2 border-t border-border p-3"
        >
          <Textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
            rows={1}
            className="min-h-10 min-w-0 flex-1 resize-none"
            placeholder="Ask anything a customer might…"
            aria-label="Message"
            maxLength={2000}
          />
          <Button
            type="submit"
            size="icon"
            className="h-10 w-10 shrink-0"
            disabled={!input.trim() || busy}
            aria-label="Send"
          >
            <Send />
          </Button>
        </form>
      </Card>

      <div className="min-w-0 space-y-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Gauge className="size-4" /> Answer details
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {!sel ? (
              <p className="text-muted-foreground">
                Send a message to see how your assistant found its answer.
              </p>
            ) : (
              <>
                {sel.meta?.confidence != null && (
                  <div>
                    <div className="mb-1 flex justify-between text-xs">
                      <span className="text-muted-foreground">Retrieval confidence</span>
                      <span className="font-medium">{Math.round(sel.meta.confidence * 100)}%</span>
                    </div>
                    <div className="h-2 rounded-full bg-muted">
                      <div
                        className={cn(
                          'h-2 rounded-full',
                          sel.meta.confidence >= 0.5
                            ? 'bg-success'
                            : sel.meta.confidence >= 0.3
                              ? 'bg-warning'
                              : 'bg-danger',
                        )}
                        style={{ width: `${Math.max(4, sel.meta.confidence * 100)}%` }}
                      />
                    </div>
                  </div>
                )}
                {info && (
                  <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
                    <dt className="text-muted-foreground">Model</dt>
                    <dd className="truncate text-right font-medium">{info.model ?? '—'}</dd>
                    <dt className="text-muted-foreground">Key</dt>
                    <dd className="text-right">
                      {info.keySource === 'own'
                        ? 'Your key'
                        : info.keySource === 'global'
                          ? 'Platform key'
                          : info.keySource === 'mock'
                            ? 'Demo Mode'
                            : '—'}
                    </dd>
                    <dt className="text-muted-foreground">Search</dt>
                    <dd className="text-right">
                      {info.retrievalMode === 'fulltext'
                        ? 'Keywords'
                        : info.retrievalMode
                          ? 'Hybrid'
                          : '—'}
                    </dd>
                    <dt className="text-muted-foreground">Tokens</dt>
                    <dd className="text-right">
                      {info.usage
                        ? `${info.usage.input.toLocaleString()} in · ${info.usage.output.toLocaleString()} out`
                        : '—'}
                    </dd>
                    <dt className="text-muted-foreground">Time</dt>
                    <dd className="text-right">{(info.latencyMs / 1000).toFixed(1)}s</dd>
                    {info.failover && (
                      <>
                        <dt className="text-muted-foreground">Failover</dt>
                        <dd className="text-right text-warning">Used backup model</dd>
                      </>
                    )}
                  </dl>
                )}
                {info?.flags?.includes('injection_attempt') && (
                  <Alert variant="warning" title="Prompt-injection attempt detected">
                    The assistant kept to its instructions.
                  </Alert>
                )}
                {info?.flags?.includes('leak_blocked') && (
                  <Alert variant="danger" title="Blocked a reply that leaked instructions" />
                )}
                {info?.flags?.includes('abuse') && (
                  <Alert variant="warning" title="Abusive message">
                    Handed to a person.
                  </Alert>
                )}
              </>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Sources used</CardTitle>
          </CardHeader>
          <CardContent>
            {sources.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {sel
                  ? info?.flags?.includes('greeting')
                    ? 'Greetings don’t need sources.'
                    : 'No matching knowledge.'
                  : '—'}
              </p>
            ) : (
              <ol className="space-y-2">
                {sources.map((s) => (
                  <li
                    key={s.n}
                    className={cn(
                      'rounded-lg border p-2.5 text-xs',
                      focusSource === s.n && sel ? 'border-primary bg-primary/5' : 'border-border',
                      info?.citations?.includes(s.n) ? '' : 'opacity-70',
                    )}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="grid h-5 w-5 shrink-0 place-items-center rounded bg-primary/15 text-[10px] font-bold text-primary">
                        {s.n}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-medium">{s.title}</span>
                      {s.url && (
                        <a
                          href={s.url}
                          target="_blank"
                          rel="noreferrer noopener"
                          aria-label="Open source"
                        >
                          <ExternalLink className="size-3.5 text-muted-foreground" />
                        </a>
                      )}
                    </div>
                    <p className="mt-1 line-clamp-3 text-muted-foreground">{s.snippet}</p>
                    <p className="mt-1 text-muted-foreground">
                      {s.sourceType === 'correction'
                        ? 'Your correction · '
                        : s.kind === 'qa'
                          ? 'Q&A · '
                          : ''}
                      {s.cos != null ? `similarity ${s.cos.toFixed(2)}` : 'keyword match'}
                      {info?.citations?.includes(s.n) ? ' · cited' : ''}
                    </p>
                  </li>
                ))}
              </ol>
            )}
          </CardContent>
        </Card>
        {!bot.chunks && !bot.qaPairs && (
          <Alert variant="warning" title="Your assistant hasn’t learned anything yet">
            Add your website or a few Q&amp;A pairs in the Knowledge tab first.
          </Alert>
        )}
      </div>
      {correcting && (
        <CorrectionDialog
          base={base}
          item={correcting}
          onClose={(saved) => {
            if (saved)
              setMessages((m) =>
                m.map((x) => (x.id === correcting.id ? { ...x, rated: 'down' } : x)),
              );
            setCorrecting(null);
          }}
        />
      )}
    </div>
  );
}
