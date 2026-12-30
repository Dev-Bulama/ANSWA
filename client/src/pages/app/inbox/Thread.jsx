import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Mail as MailIcon } from 'lucide-react';
import {
  ArrowLeft,
  Bot,
  Check,
  CheckCheck,
  ChevronDown,
  Clock,
  FileText,
  Languages,
  Lock,
  PanelRight,
  Paperclip,
  Pause,
  Play,
  RotateCcw,
  Send,
  Sparkles,
  Tag,
  UserRound,
  Wand2,
  X,
  ListChecks,
  Mic,
  Ban,
  FileCheck2,
  AlertTriangle,
} from 'lucide-react';
import { api, uploadRaw } from '@/lib/api';
import { cn, formatDate } from '@/lib/utils';
import { useMe } from '@/hooks/useSession';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Button } from '@/components/ui/button';
import { Avatar, Badge, ErrorState, Skeleton } from '@/components/ui/misc';
import { Menu, MenuItem, MenuLabel, MenuSeparator } from '@/components/ui/menu';
import {
  ChannelIcon,
  CHANNELS,
  HANDOFF_LABELS,
  TagPill,
  stripCitations,
  withMentions,
} from './common';
import ContactPanel from './ContactPanel';
import TemplatePicker from './TemplatePicker';
import FormPicker from './FormPicker';

const day = (d) => new Date(d).toDateString();
const time = (d) => new Date(d).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

const TICKS = {
  queued: { icon: Clock, label: 'Sending' },
  sent: { icon: Check, label: 'Sent' },
  delivered: { icon: CheckCheck, label: 'Delivered' },
  read: { icon: CheckCheck, label: 'Read', className: 'text-sky-500' },
};

function hoursLeft(until) {
  const ms = new Date(until).getTime() - Date.now();
  if (ms <= 0) return null;
  const h = Math.floor(ms / 3600_000);
  return h >= 1 ? `${h} h` : `${Math.max(1, Math.round(ms / 60_000))} min`;
}

function Message({ m, seen, ticks }) {
  if (m.type === 'event')
    return <p className="my-2 text-center text-xs text-muted-foreground">{m.text}</p>;
  if (m.type === 'note')
    return (
      <div className="my-2 rounded-xl border border-amber-300/60 bg-amber-50 px-3.5 py-2.5 text-sm dark:border-amber-500/30 dark:bg-amber-500/10">
        <p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-amber-800 dark:text-amber-300">
          <Lock className="size-3" aria-hidden /> Internal note · {m.author?.name ?? 'Team'} ·{' '}
          {time(m.at)}
        </p>
        <p className="whitespace-pre-wrap break-words">{withMentions(m.text)}</p>
      </div>
    );
  const mine = m.from !== 'visitor';
  const isBot = m.from === 'bot';
  const isSystem = m.from === 'system';
  return (
    <div className={cn('my-1.5 flex flex-col', mine ? 'items-end' : 'items-start')}>
      <div
        className={cn(
          'max-w-[85%] rounded-2xl px-3.5 py-2 text-sm sm:max-w-[70%]',
          !mine && 'rounded-bl-sm bg-muted',
          isBot && 'rounded-br-sm border border-primary/20 bg-primary/8',
          m.from === 'agent' && 'rounded-br-sm bg-primary text-primary-foreground',
          isSystem && 'border border-dashed border-border bg-transparent text-muted-foreground',
        )}
      >
        {m.meta?.email && (
          <p className="mb-1 flex items-center gap-1 text-[11px] font-medium opacity-75">
            <MailIcon className="size-3" aria-hidden /> Email ·{' '}
            {m.meta.email.subject || '(no subject)'}
          </p>
        )}
        {(m.meta?.template || m.meta?.transcribed) && (
          <p className="mb-1 flex items-center gap-1 text-[11px] font-medium opacity-75">
            {m.meta.template ? (
              <>
                <FileCheck2 className="size-3" aria-hidden /> Template · {m.meta.template}
              </>
            ) : (
              <>
                <Mic className="size-3" aria-hidden /> Voice note
                {m.seconds
                  ? ` · ${Math.floor(m.seconds / 60)}:${String(m.seconds % 60).padStart(2, '0')}`
                  : ''}{' '}
                · transcribed
              </>
            )}
          </p>
        )}
        {m.text && <p className="whitespace-pre-wrap break-words">{stripCitations(m.text)}</p>}
        {m.meta?.mediaUnavailable && (
          <p className="text-xs italic opacity-75">A file was sent but couldn’t be downloaded.</p>
        )}
        {m.meta?.cards?.length > 0 && (
          <div className="mt-1.5 grid gap-1.5">
            {m.meta.cards.map((c) => (
              <div
                key={c.id}
                className="flex min-w-0 items-center gap-2 rounded-lg border border-current/15 p-1.5 text-xs"
              >
                {c.image ? (
                  <img src={c.image} alt="" className="size-9 shrink-0 rounded object-cover" />
                ) : null}
                <span className="min-w-0 truncate font-medium">{c.name}</span>
                <span className="ml-auto shrink-0 opacity-80">{c.price}</span>
              </div>
            ))}
          </div>
        )}
        {m.meta?.buttons?.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {m.meta.buttons.map((b) => (
              <span
                key={b.id}
                className="rounded-full border border-current/20 px-2 py-0.5 text-[11px]"
              >
                {b.title}
              </span>
            ))}
          </div>
        )}
        {m.files?.map((f) =>
          f.mime.startsWith('audio/') ? (
            <audio
              key={f.id}
              controls
              preload="none"
              src={f.url}
              className="mt-1 h-10 w-60 max-w-full"
            >
              <a href={f.url}>Download voice note</a>
            </audio>
          ) : f.mime.startsWith('image/') ? (
            <a key={f.id} href={f.url} target="_blank" rel="noreferrer" className="mt-1 block">
              <img src={f.url} alt={f.name} className="max-h-56 rounded-lg" />
            </a>
          ) : (
            <a
              key={f.id}
              href={f.url}
              target="_blank"
              rel="noreferrer"
              className="mt-1 flex items-center gap-1.5 underline"
            >
              <FileText className="size-4" /> {f.name}
            </a>
          ),
        )}
        {m.citations?.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {m.citations.map((c) => (
              <a
                key={c.url}
                href={c.url}
                target="_blank"
                rel="noreferrer"
                className="rounded-full border border-border bg-card px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
              >
                {c.title}
              </a>
            ))}
          </div>
        )}
      </div>
      <p className="mt-0.5 flex items-center gap-1 px-1 text-[11px] text-muted-foreground">
        {isBot && (
          <>
            <Bot className="size-3" aria-hidden /> AI assistant
            {m.confidence != null && ` · ${Math.round(m.confidence * 100)}% sure`} ·{' '}
          </>
        )}
        {m.from === 'agent' && `${m.author?.name ?? m.agentName ?? 'Team'} · `}
        {time(m.at)}
        {m.status === 'failed' && <span className="text-danger"> · Not sent: {m.error}</span>}
        {ticks &&
          mine &&
          !isSystem &&
          TICKS[m.status] &&
          (() => {
            const T = TICKS[m.status];
            return (
              <span className={cn('inline-flex items-center', T.className)} title={T.label}>
                <T.icon className="size-3.5" aria-label={T.label} />
              </span>
            );
          })()}
        {seen && (
          <span className="inline-flex items-center gap-0.5 text-primary">
            · <CheckCheck className="size-3" aria-hidden /> Seen
          </span>
        )}
      </p>
    </div>
  );
}

function snoozeOptions() {
  const now = new Date();
  const at = (d, h) => {
    const x = new Date(now);
    x.setDate(x.getDate() + d);
    x.setHours(h, 0, 0, 0);
    return x;
  };
  const nextMonday = at((8 - now.getDay()) % 7 || 7, 9);
  return [
    ['In 1 hour', new Date(now.getTime() + 3600_000)],
    ['In 3 hours', new Date(now.getTime() + 3 * 3600_000)],
    ['Tomorrow, 9am', at(1, 9)],
    ['Next Monday, 9am', nextMonday],
  ];
}

function Composer({ conv, channel, members, canned, onSent, mode, setMode, textRef }) {
  const { workspace } = useWorkspace();
  const [text, setText] = useState('');
  const [files, setFiles] = useState([]);
  const [cannedId, setCannedId] = useState(null);
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState(null);
  const [summary, setSummary] = useState(null);
  const [mentioned, setMentioned] = useState([]);
  const [picker, setPicker] = useState(false);
  const isWa = channel?.type === 'whatsapp';
  const windowLeft = isWa && channel.windowExpiresAt ? hoursLeft(channel.windowExpiresAt) : null;
  const windowClosed = isWa && !windowLeft;
  const blocked =
    mode === 'reply' && (channel?.optedOut || windowClosed || channel?.status === 'disconnected');
  const lastTyping = useRef(0);
  const fileRef = useRef(null);
  const base = `/w/${workspace.id}/inbox/conversations/${conv.id}`;

  const slash = mode === 'reply' && /^\/[\w-]*$/.test(text) ? text.slice(1).toLowerCase() : null;
  const cannedMatches =
    slash != null
      ? canned
          .filter((c) => c.shortcut.includes(slash) || c.title.toLowerCase().includes(slash))
          .slice(0, 6)
      : [];
  const at = mode === 'note' ? text.match(/(?:^|\s)@(\w*)$/) : null;
  const mentionMatches = at
    ? members
        .filter((m) => m.role !== 'viewer' && m.name.toLowerCase().includes(at[1].toLowerCase()))
        .slice(0, 6)
    : [];

  const insertCanned = (c) => {
    setText(c.body);
    setCannedId(c.id);
    textRef.current?.focus();
  };
  const insertMention = (m) => {
    setText((t) => t.replace(/@(\w*)$/, `@${m.name.split(' ')[0]} `));
    setMentioned((list) => [...list.filter((x) => x.id !== m.id), m]);
    textRef.current?.focus();
  };

  const copilot = async (action, extra = {}) => {
    setBusy(action);
    try {
      const r = await api.post(`${base}/copilot`, { action, ...extra });
      if (action === 'summarise') setSummary(r.text);
      else {
        setText(r.text);
        setMode('reply');
        textRef.current?.focus();
      }
      if (r.demo && action !== 'suggest')
        toast.message('Demo Mode', {
          description: 'Add an AI key in Settings → AI for full rewrites and translations.',
        });
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(null);
    }
  };

  const send = async () => {
    let body = text.trim();
    if (!body && !files.length) return;
    if (mode === 'note')
      for (const m of mentioned)
        body = body.replaceAll(`@${m.name.split(' ')[0]}`, `@[${m.name}](${m.id})`);
    setSending(true);
    try {
      await api.post(`${base}/messages`, {
        body,
        note: mode === 'note',
        files: files.map((f) => f.id),
        ...(cannedId && mode === 'reply' ? { cannedId } : {}),
      });
      setText('');
      setFiles([]);
      setCannedId(null);
      setMentioned([]);
      onSent();
    } catch (err) {
      if (err.code === 'WINDOW_CLOSED') setPicker(true);
      toast.error(err.message);
    } finally {
      setSending(false);
    }
  };

  const onUpload = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try {
      const r = await uploadRaw(`${base}/upload`, f);
      setFiles((list) => [...list, { id: r.file.id, name: f.name }]);
    } catch (err) {
      toast.error(err.message);
    }
  };

  return (
    <div className="border-t border-border bg-card">
      {summary && (
        <div className="mx-3 mt-3 rounded-xl border border-border bg-muted/50 p-3 text-sm">
          <div className="mb-1 flex items-center justify-between">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
              <Sparkles className="size-3.5" /> Summary
            </p>
            <button type="button" aria-label="Close summary" onClick={() => setSummary(null)}>
              <X className="size-4 text-muted-foreground" />
            </button>
          </div>
          <p className="whitespace-pre-wrap">{summary}</p>
        </div>
      )}
      <div className="flex items-center gap-1 px-3 pt-2" role="tablist" aria-label="Message type">
        {[
          ['reply', 'Reply'],
          ['note', 'Internal note'],
        ].map(([k, l]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={mode === k}
            onClick={() => setMode(k)}
            className={cn(
              'rounded-md px-2.5 py-1 text-xs font-medium',
              mode === k
                ? k === 'note'
                  ? 'bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200'
                  : 'bg-primary/10 text-primary'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {l}
          </button>
        ))}
        <div className="ml-auto flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => copilot('suggest')}
            loading={busy === 'suggest'}
            title="Draft a reply from your knowledge base"
          >
            <Sparkles className="size-3.5" /> <span className="hidden sm:inline">Suggest</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => copilot('summarise')}
            loading={busy === 'summarise'}
            title="Summarise this conversation"
          >
            <ListChecks className="size-3.5" /> <span className="hidden sm:inline">Summarise</span>
          </Button>
          <Menu
            label="Improve tone"
            trigger={({ toggle, ...aria }) => (
              <Button
                variant="ghost"
                size="sm"
                onClick={toggle}
                {...aria}
                disabled={!text.trim()}
                loading={busy === 'tone'}
                title="Improve tone"
              >
                <Wand2 className="size-3.5" /> <span className="hidden lg:inline">Tone</span>
              </Button>
            )}
          >
            {['friendly', 'professional', 'apologetic', 'formal'].map((t) => (
              <MenuItem
                key={t}
                onClick={() => copilot('tone', { text, tone: t })}
                className="capitalize"
              >
                {t}
              </MenuItem>
            ))}
          </Menu>
          <Menu
            label="Translate"
            trigger={({ toggle, ...aria }) => (
              <Button
                variant="ghost"
                size="sm"
                onClick={toggle}
                {...aria}
                disabled={!text.trim()}
                loading={busy === 'translate'}
                title="Translate"
              >
                <Languages className="size-3.5" />{' '}
                <span className="hidden lg:inline">Translate</span>
              </Button>
            )}
          >
            {[
              ['en', 'English'],
              ['pcm', 'Nigerian Pidgin'],
              ['yo', 'Yoruba'],
              ['ha', 'Hausa'],
              ['ig', 'Igbo'],
              ['fr', 'French'],
              ['es', 'Spanish'],
            ].map(([k, l]) => (
              <MenuItem key={k} onClick={() => copilot('translate', { text, language: k })}>
                {l}
              </MenuItem>
            ))}
          </Menu>
        </div>
      </div>
      <div className="relative px-3 pb-3 pt-2">
        {(cannedMatches.length > 0 || mentionMatches.length > 0) && (
          <div
            role="listbox"
            aria-label={cannedMatches.length ? 'Saved replies' : 'Teammates'}
            className="absolute bottom-full left-3 right-3 z-20 mb-1 max-h-64 overflow-y-auto rounded-xl border border-border bg-card p-1 shadow-xl"
          >
            {cannedMatches.map((c) => (
              <button
                key={c.id}
                type="button"
                role="option"
                aria-selected="false"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insertCanned(c)}
                className="flex w-full flex-col items-start rounded-lg px-2.5 py-2 text-left hover:bg-muted"
              >
                <span className="text-sm font-medium">
                  /{c.shortcut} · {c.title}
                </span>
                <span className="line-clamp-1 text-xs text-muted-foreground">{c.body}</span>
              </button>
            ))}
            {mentionMatches.map((m) => (
              <button
                key={m.id}
                type="button"
                role="option"
                aria-selected="false"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insertMention(m)}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-muted"
              >
                <Avatar name={m.name} src={m.avatarUrl} className="size-6 text-[10px]" /> {m.name}{' '}
                <span className="text-xs text-muted-foreground capitalize">{m.role}</span>
              </button>
            ))}
          </div>
        )}
        {mode === 'reply' && channel?.optedOut && (
          <p
            role="status"
            className="mb-2 flex items-start gap-2 rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger"
          >
            <Ban className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            This customer replied STOP and opted out of{' '}
            {CHANNELS[channel.type]?.label ?? 'this channel'}. You can’t message them here unless
            they reply START.
          </p>
        )}
        {mode === 'reply' && channel?.status === 'disconnected' && (
          <p
            role="status"
            className="mb-2 flex items-start gap-2 rounded-lg bg-warning/12 px-3 py-2 text-xs"
          >
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden /> This channel is
            disconnected. Reconnect it in Channels to reply.
          </p>
        )}
        {mode === 'reply' && isWa && !channel.optedOut && (
          <div
            role="status"
            className={cn(
              'mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-3 py-2 text-xs',
              windowClosed ? 'bg-warning/12' : 'bg-muted text-muted-foreground',
            )}
          >
            <Clock className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">
              {windowClosed
                ? 'The 24-hour window has closed. Send an approved template to restart the conversation.'
                : `Free-form replies allowed for ${windowLeft} more (WhatsApp 24-hour window).`}
            </span>
            <Button
              size="sm"
              variant={windowClosed ? 'default' : 'outline'}
              onClick={() => setPicker(true)}
            >
              <FileCheck2 className="size-4" /> Template
            </Button>
          </div>
        )}
        {isWa && (
          <TemplatePicker
            open={picker}
            onClose={() => setPicker(false)}
            conv={conv}
            channel={channel}
            onSent={onSent}
          />
        )}
        {files.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {files.map((f) => (
              <span
                key={f.id}
                className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs"
              >
                <Paperclip className="size-3" /> {f.name}
                <button
                  type="button"
                  aria-label={`Remove ${f.name}`}
                  onClick={() => setFiles((l) => l.filter((x) => x.id !== f.id))}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        <div
          className={cn(
            'flex items-end gap-2 rounded-xl border bg-background p-1.5 focus-within:ring-2',
            mode === 'note'
              ? 'border-amber-300 focus-within:ring-amber-300/40 dark:border-amber-500/40'
              : 'border-input focus-within:border-primary focus-within:ring-primary/20',
          )}
        >
          <textarea
            ref={textRef}
            rows={2}
            value={text}
            disabled={blocked}
            aria-label={mode === 'note' ? 'Internal note' : 'Reply'}
            placeholder={
              mode === 'note'
                ? 'Only your team sees notes. Type @ to mention a teammate.'
                : `Reply on ${CHANNELS[conv.channel]?.label ?? 'chat'}… Type / for saved replies`
            }
            onChange={(e) => {
              setText(e.target.value);
              if (!e.target.value) setCannedId(null);
              if (mode === 'reply' && Date.now() - lastTyping.current > 3000) {
                lastTyping.current = Date.now();
                api.post(`${base}/typing`, {}).catch(() => {});
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (cannedMatches.length) insertCanned(cannedMatches[0]);
                else if (mentionMatches.length) insertMention(mentionMatches[0]);
                else send();
              }
              if (e.key === 'Escape') e.currentTarget.blur();
            }}
            className="max-h-48 min-h-11 flex-1 resize-y bg-transparent px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground"
          />
          <input
            ref={fileRef}
            type="file"
            className="sr-only"
            accept="image/*,application/pdf"
            onChange={onUpload}
            tabIndex={-1}
          />
          <Button
            variant="ghost"
            size="icon"
            aria-label="Attach a file"
            onClick={() => fileRef.current?.click()}
          >
            <Paperclip />
          </Button>
          {mode === 'reply' && <FormPicker conv={conv} disabled={blocked} onSent={onSent} />}
          <Button
            onClick={send}
            loading={sending}
            disabled={blocked || (!text.trim() && !files.length)}
            aria-label={mode === 'note' ? 'Add note' : 'Send'}
            className={mode === 'note' ? 'bg-amber-500 hover:bg-amber-500/90' : ''}
          >
            <Send className="size-4" />{' '}
            <span className="hidden sm:inline">{mode === 'note' ? 'Add note' : 'Send'}</span>
          </Button>
        </div>
        {mode === 'reply' && conv.botPaused === false && (
          <p className="mt-1.5 text-xs text-muted-foreground">
            Replying pauses the AI assistant for this conversation.
          </p>
        )}
      </div>
    </div>
  );
}

export default function Thread({ conversationId, backHref }) {
  const { workspace } = useWorkspace();
  const { data: me } = useMe();
  const qc = useQueryClient();
  const canReply = ['owner', 'admin', 'agent'].includes(workspace.role);
  const [panel, setPanel] = useState(false);
  const [mode, setMode] = useState('reply');
  const textRef = useRef(null);
  const bottomRef = useRef(null);
  const key = ['conversation', workspace.id, conversationId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/inbox/conversations/${conversationId}`),
    refetchInterval: 15_000,
  });
  const members = useQuery({
    queryKey: ['members', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/members`),
    staleTime: 60_000,
  });
  const tags = useQuery({
    queryKey: ['tags', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/tags`),
    staleTime: 60_000,
  });
  const canned = useQuery({
    queryKey: ['canned', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/canned-responses`),
    staleTime: 60_000,
  });

  const conv = q.data?.conversation;
  const messages = useMemo(() => q.data?.messages ?? [], [q.data]);
  const lastAgentIdx = messages.map((m) => m.from).lastIndexOf('agent');
  const seenIdx =
    conv?.contactLastReadAt &&
    lastAgentIdx >= 0 &&
    new Date(conv.contactLastReadAt) >= new Date(messages[lastAgentIdx].at)
      ? lastAgentIdx
      : -1;

  // Mark read when opened (and when new messages arrive while open).
  useEffect(() => {
    if (conv?.unread > 0) {
      api.post(`/w/${workspace.id}/inbox/conversations/${conversationId}/read`, {}).then(() => {
        qc.invalidateQueries({ queryKey: ['inbox-counts', workspace.id] });
        qc.invalidateQueries({ queryKey: ['inbox', workspace.id] });
      });
    }
  }, [conv?.unread, conversationId, workspace.id, qc]);
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: key });
    qc.invalidateQueries({ queryKey: ['inbox', workspace.id] });
    qc.invalidateQueries({ queryKey: ['inbox-counts', workspace.id] });
  };
  const patch = async (body, msg) => {
    try {
      const r = await api.patch(`/w/${workspace.id}/inbox/conversations/${conversationId}`, body);
      qc.setQueryData(key, (old) => ({ ...old, ...r }));
      refresh();
      if (msg) toast.success(msg);
    } catch (err) {
      toast.error(err.message);
    }
  };

  // Shortcuts dispatched by the inbox (r, n, e, a).
  useEffect(() => {
    const onShortcut = (e) => {
      if (!conv || !canReply) return;
      if (e.detail === 'r' || e.detail === 'n') {
        setMode(e.detail === 'n' ? 'note' : 'reply');
        setTimeout(() => textRef.current?.focus(), 0);
      }
      if (e.detail === 'e')
        patch(
          { status: conv.status === 'closed' ? 'open' : 'closed' },
          conv.status === 'closed' ? 'Reopened' : 'Closed',
        );
      if (e.detail === 'a' && me?.user) patch({ assigneeId: me.user.id }, 'Assigned to you');
    };
    window.addEventListener('inbox:shortcut', onShortcut);
    return () => window.removeEventListener('inbox:shortcut', onShortcut);
  });

  if (q.error)
    return (
      <div className="flex-1 p-6">
        <ErrorState error={q.error} onRetry={q.refetch} />
      </div>
    );
  if (!conv)
    return (
      <div className="flex-1 space-y-3 p-6">
        <Skeleton className="h-12" />
        <Skeleton className="h-64" />
      </div>
    );
  const name =
    conv.contact?.name || conv.contact?.email || conv.contact?.phone || 'Website visitor';
  const replyMembers = (members.data?.members ?? []).filter((m) => m.role !== 'viewer');
  const tagIds = conv.tags.map((t) => t.id);

  return (
    <div className="flex min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5 sm:px-4">
          <Link to={backHref} className="md:hidden" aria-label="Back to conversations">
            <ArrowLeft className="size-5" />
          </Link>
          <Avatar name={name} className="size-9" />
          <div className="min-w-40 flex-1">
            <p className="truncate font-semibold">{name}</p>
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <ChannelIcon channel={conv.channel} /> {CHANNELS[conv.channel]?.label}
              <span aria-hidden>·</span>
              <span className="capitalize">{conv.status}</span>
              {conv.snoozedUntil && conv.status === 'snoozed' && (
                <> until {formatDate(conv.snoozedUntil, { time: true })}</>
              )}
            </p>
          </div>
          {canReply && (
            <div className="order-last flex w-full flex-wrap items-center gap-1.5 lg:order-none lg:w-auto">
              <Menu
                label="Assign"
                trigger={({ toggle, ...aria }) => (
                  <Button variant="outline" size="sm" onClick={toggle} {...aria}>
                    <UserRound className="size-3.5" />{' '}
                    <span className="max-w-24 truncate">
                      {conv.assignee ? conv.assignee.name.split(' ')[0] : 'Assign'}
                    </span>{' '}
                    <ChevronDown className="size-3" />
                  </Button>
                )}
              >
                <MenuLabel>Assign to</MenuLabel>
                {replyMembers.map((m) => (
                  <MenuItem
                    key={m.id}
                    onClick={() =>
                      patch({ assigneeId: m.id }, `Assigned to ${m.name.split(' ')[0]}`)
                    }
                  >
                    <Avatar name={m.name} src={m.avatarUrl} className="size-5 text-[9px]" />{' '}
                    {m.name}
                    {conv.assignee?.id === m.id && <Check className="ml-auto" />}
                  </MenuItem>
                ))}
                {conv.assignee && (
                  <>
                    <MenuSeparator />
                    <MenuItem onClick={() => patch({ assigneeId: null })}>Unassign</MenuItem>
                  </>
                )}
              </Menu>
              <Menu
                label="Tags"
                trigger={({ toggle, ...aria }) => (
                  <Button variant="outline" size="sm" onClick={toggle} {...aria} aria-label="Tags">
                    <Tag className="size-3.5" />
                  </Button>
                )}
              >
                <MenuLabel>Tags</MenuLabel>
                {(tags.data?.tags ?? []).map((t) => (
                  <MenuItem
                    key={t.id}
                    onClick={() =>
                      patch({
                        tagIds: tagIds.includes(t.id)
                          ? tagIds.filter((x) => x !== t.id)
                          : [...tagIds, t.id],
                      })
                    }
                  >
                    <TagPill tag={t} /> {tagIds.includes(t.id) && <Check className="ml-auto" />}
                  </MenuItem>
                ))}
                {!tags.data?.tags?.length && (
                  <p className="px-2.5 py-2 text-xs text-muted-foreground">
                    Create tags in Settings → Contacts & pipeline.
                  </p>
                )}
              </Menu>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  patch(
                    { botPaused: !conv.botPaused },
                    conv.botPaused ? 'AI assistant is answering again' : 'AI assistant paused',
                  )
                }
                title={
                  conv.botPaused
                    ? 'Let the AI assistant answer again'
                    : 'Stop the AI assistant answering'
                }
              >
                {conv.botPaused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
                <span className="hidden sm:inline">
                  {conv.botPaused ? 'Resume AI' : 'Pause AI'}
                </span>
              </Button>
              {conv.status !== 'closed' && (
                <Menu
                  label="Snooze"
                  trigger={({ toggle, ...aria }) => (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={toggle}
                      {...aria}
                      aria-label="Snooze"
                    >
                      <Clock className="size-3.5" />
                    </Button>
                  )}
                >
                  <MenuLabel>Snooze until</MenuLabel>
                  {snoozeOptions().map(([l, d]) => (
                    <MenuItem
                      key={l}
                      onClick={() =>
                        patch({ snoozedUntil: d.toISOString() }, `Snoozed: ${l.toLowerCase()}`)
                      }
                    >
                      {l}
                    </MenuItem>
                  ))}
                </Menu>
              )}
              {conv.status === 'closed' ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => patch({ status: 'open' }, 'Reopened')}
                >
                  <RotateCcw className="size-3.5" /> Reopen
                </Button>
              ) : (
                <Button
                  size="sm"
                  onClick={() => patch({ status: 'closed' }, 'Conversation closed')}
                >
                  <Check className="size-3.5" /> Close
                </Button>
              )}
            </div>
          )}
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setPanel((p) => !p)}
            aria-label="Contact details"
            aria-pressed={panel}
            className="2xl:hidden"
          >
            <PanelRight />
          </Button>
        </header>
        {conv.rating != null && (
          <div
            className={cn(
              'flex flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-sm',
              conv.rating <= 2
                ? 'bg-red-50 text-red-900 dark:bg-red-500/10 dark:text-red-200'
                : 'bg-muted/60',
            )}
          >
            <span className="font-medium" aria-label={`Rated ${conv.rating} out of 5`}>
              {'★'.repeat(conv.rating)}
              <span className="opacity-30">{'★'.repeat(5 - conv.rating)}</span>
            </span>
            <span className="min-w-0">
              The customer rated this chat {conv.rating}/5
              {conv.ratingComment ? `: “${conv.ratingComment}”` : '.'}
            </span>
          </div>
        )}
        {(conv.handoffReason || conv.botPaused) && (
          <div className="flex flex-wrap items-center gap-2 border-b border-border bg-amber-50 px-4 py-2 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
            {conv.handoffReason && (
              <Badge variant="warning">
                {HANDOFF_LABELS[conv.handoffReason] ?? 'Needs a person'}
              </Badge>
            )}
            <span>
              {conv.botPaused
                ? 'The AI assistant is paused: the customer is waiting for your team.'
                : 'The AI assistant is still answering, but flagged this for your team.'}
            </span>
          </div>
        )}
        <div
          className="min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-6"
          role="log"
          aria-label="Messages"
        >
          {q.data.otherConversations.length > 0 && (
            <p className="mb-3 text-center text-xs text-muted-foreground">
              {q.data.otherConversations.length} earlier conversation
              {q.data.otherConversations.length === 1 ? '' : 's'} with {name.split(' ')[0]}. See the
              contact panel.
            </p>
          )}
          {conv.meta?.emailThread && (
            <p className="mb-3 text-center text-xs text-muted-foreground">
              Email conversation. Replies are sent as email in the same thread.{' '}
              <Link
                className="text-primary hover:underline"
                to={wsPath(workspace, `email/t/${conv.meta.emailThread}`)}
              >
                Open in Business Email
              </Link>
            </p>
          )}
          {messages.map((m, i) => (
            <Fragment key={m.id}>
              {(i === 0 || day(m.at) !== day(messages[i - 1].at)) && (
                <div className="my-3 flex items-center gap-3 text-xs text-muted-foreground">
                  <span className="h-px flex-1 bg-border" />
                  {formatDate(m.at)}
                  <span className="h-px flex-1 bg-border" />
                </div>
              )}
              <Message
                m={m}
                seen={i === seenIdx}
                ticks={q.data.channel && q.data.channel.type !== 'web'}
              />
            </Fragment>
          ))}
          {conv.visitorTyping && (
            <p className="mt-2 text-xs italic text-muted-foreground">
              {name.split(' ')[0]} is typing…
            </p>
          )}
          <div ref={bottomRef} />
        </div>
        {canReply ? (
          <Composer
            conv={conv}
            channel={q.data.channel}
            members={members.data?.members ?? []}
            canned={canned.data?.responses ?? []}
            onSent={refresh}
            mode={mode}
            setMode={setMode}
            textRef={textRef}
          />
        ) : (
          <p className="border-t border-border p-4 text-center text-sm text-muted-foreground">
            You have view-only access to the inbox.
          </p>
        )}
      </div>
      <ContactPanel
        conv={conv}
        others={q.data.otherConversations}
        open={panel}
        onClose={() => setPanel(false)}
      />
    </div>
  );
}
