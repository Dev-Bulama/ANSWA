import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CalendarClock, Paperclip, Send, Sparkles, Trash2, X } from 'lucide-react';
import { api, uploadRaw } from '@/lib/api';
import { Link } from 'react-router-dom';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Menu, MenuItem } from '@/components/ui/menu';
import { Alert } from '@/components/ui/misc';
import { formatRecipients, parseRecipients, textToHtml } from './common';

const TONES = [
  ['friendly', 'Friendlier'],
  ['formal', 'More formal'],
  ['short', 'Shorter'],
];

/**
 * Compose a new email, a reply/reply-all or a forward. The body is plain text (turned into simple HTML),
 * the address's signature is added when sending. Drafts save on demand; Schedule sends later.
 *
 * @param {{ addresses: object[], thread?: object, mode?: string, initial?: object, onDone: Function, onCancel?: Function }} props
 */
export function Composer({
  addresses,
  domains = [],
  thread,
  mode = 'new',
  initial = {},
  onDone,
  onCancel,
  compact = false,
}) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const usable = addresses.filter(
    (a) => a.kind !== 'alias' && (a.domainId === thread?.domainId || !thread || mode === 'forward'),
  );
  const [from, setFrom] = useState(
    initial.from ?? thread?.addressId ?? usable.find((a) => a.isDefault)?.id ?? usable[0]?.id ?? '',
  );
  const [to, setTo] = useState(initial.to ?? '');
  const [cc, setCc] = useState(initial.cc ?? '');
  const [bcc, setBcc] = useState(initial.bcc ?? '');
  const [showCc, setShowCc] = useState(Boolean(initial.cc || initial.bcc));
  const [subject, setSubject] = useState(initial.subject ?? '');
  const [body, setBody] = useState(initial.body ?? '');
  const [files, setFiles] = useState(initial.files ?? []);
  const [draftId, setDraftId] = useState(initial.draftId ?? null);
  const [scheduleAt, setScheduleAt] = useState('');
  const [errors, setErrors] = useState({});
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef(null);
  const sender = addresses.find((a) => a.id === from);
  const reply = mode === 'reply' || mode === 'replyAll';

  useEffect(() => {
    if (!from && usable[0]) setFrom(usable[0].id);
  }, [from, usable]);

  const payload = (extra = {}) => {
    const list = { to: parseRecipients(to), cc: parseRecipients(cc), bcc: parseRecipients(bcc) };
    const bad = Object.entries(list).filter(([, v]) => v === null);
    if (bad.length) {
      setErrors(
        Object.fromEntries(
          bad.map(([k]) => [k, 'Use addresses like name@example.com, separated by commas']),
        ),
      );
      return null;
    }
    if (!reply && !list.to.length && !list.cc.length && !list.bcc.length) {
      setErrors({ to: 'Add at least one recipient' });
      return null;
    }
    setErrors({});
    const signature = sender?.signatureHtml
      ? `<br><div class="signature">${sender.signatureHtml}</div>`
      : '';
    return {
      from,
      threadId: thread?.id,
      mode,
      to: list.to,
      cc: list.cc,
      bcc: list.bcc,
      subject,
      html: `${textToHtml(body)}${extra.draft ? '' : signature}`,
      fileIds: files.map((f) => f.id),
      draftId: draftId ?? undefined,
      ...extra.fields,
    };
  };

  const done = (r) => {
    qc.invalidateQueries({ queryKey: ['email', workspace.id] });
    onDone?.(r);
  };

  const send = useMutation({
    mutationFn: (p) => api.post(`/w/${workspace.id}/email/send`, p),
    onSuccess: (r) => {
      toast.success(r.email.status === 'scheduled' ? 'Scheduled' : 'Sent');
      done(r);
    },
    onError: (e) => {
      setErrors(e.fields ?? {});
      if (!Object.keys(e.fields ?? {}).length) toast.error(e.message);
    },
  });
  const saveDraft = useMutation({
    mutationFn: (p) => api.post(`/w/${workspace.id}/email/drafts`, p),
    onSuccess: (r) => {
      setDraftId(r.email.id);
      qc.invalidateQueries({ queryKey: ['email', workspace.id] });
      toast.success('Draft saved');
    },
    onError: (e) => toast.error(e.message),
  });
  const discard = useMutation({
    mutationFn: () =>
      draftId ? api.del(`/w/${workspace.id}/email/drafts/${draftId}`) : Promise.resolve(),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['email', workspace.id] });
      onCancel?.();
    },
  });
  const ai = useMutation({
    mutationFn: (p) => api.post(`/w/${workspace.id}/email/threads/${thread.id}/ai`, p),
    onSuccess: (r) => setBody(r.text ?? ''),
    onError: (e) => toast.error(e.message),
  });

  async function attach(list) {
    setUploading(true);
    try {
      for (const f of list) {
        const r = await uploadRaw(`/w/${workspace.id}/email/attachments`, f);
        setFiles((x) => [
          ...x,
          { id: r.file.id, filename: r.file.filename ?? f.name, size: f.size },
        ]);
      }
    } catch (e) {
      toast.error(e.message);
    } finally {
      setUploading(false);
    }
  }

  if (!usable.length) {
    // Say exactly why, and send the owner to the place that fixes it.
    const own = domains.filter((x) => x.option && x.option !== 'mailbox');
    const empty = own.filter((x) => !addresses.some((a) => a.domainId === x.id));
    const mailboxOnly = domains.filter((x) => x.option === 'mailbox');
    // A subdomain of another connected domain is the one to move to the Business inbox.
    const sub = mailboxOnly.find((x) => domains.some((y) => x.domain.endsWith(`.${y.domain}`)));
    return (
      <Alert variant="warning" title="No address to send from">
        {empty.length > 0 ? (
          <>
            <p>
              {empty.map((x) => x.domain).join(', ')} {empty.length > 1 ? 'have' : 'has'} no email
              address yet. Create one (like hello@{empty[0].domain}) and you can send from it here.
            </p>
            <Link
              to={wsPath(workspace, `email/domains/${empty[0].id}?step=4`)}
              className={buttonVariants({ size: 'sm', className: 'mt-2' })}
            >
              Add an address
            </Link>
          </>
        ) : mailboxOnly.length > 0 && !own.length ? (
          <>
            <p>
              {mailboxOnly.map((x) => x.domain).join(', ')} {mailboxOnly.length > 1 ? 'are' : 'is'}{' '}
              set up with “Use my mailbox provider”, so {mailboxOnly.length > 1 ? 'their' : 'its'}{' '}
              addresses live at that provider (send from its webmail).{' '}
              {sub
                ? `To send from here, switch ${sub.domain} to Business inbox, then add an address on it.`
                : `To send from here, add a subdomain (like hello.${mailboxOnly[0].domain}) with the Business inbox option.`}
            </p>
            <Link
              to={wsPath(
                workspace,
                sub ? `email/domains/${sub.id}?switch=inbox` : 'email/domains/new',
              )}
              className={buttonVariants({ size: 'sm', className: 'mt-2' })}
            >
              {sub ? `Switch ${sub.domain} to Business inbox` : 'Add a subdomain'}
            </Link>
          </>
        ) : (
          <p>
            Add an address on a verified domain first (Domains tab). Personal addresses can only be
            used by their owner.
          </p>
        )}
      </Alert>
    );
  }

  return (
    <form
      className="space-y-3"
      aria-label={reply ? 'Reply' : mode === 'forward' ? 'Forward' : 'New email'}
      onSubmit={(e) => {
        e.preventDefault();
        const p = payload();
        if (p) send.mutate(p);
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="From">
          {(p) => (
            <Select {...p} value={from} onChange={(e) => setFrom(e.target.value)}>
              {usable.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.displayName ? `${a.displayName} <${a.address}>` : a.address}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field
          label="To"
          error={errors.to}
          hint={reply && !to ? 'Leave empty to reply to the sender' : undefined}
        >
          {(p) => (
            <Input
              {...p}
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder={reply ? 'Same as the conversation' : 'name@example.com'}
              autoComplete="email"
            />
          )}
        </Field>
      </div>
      {showCc ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Cc" error={errors.cc} optional>
            {(p) => <Input {...p} value={cc} onChange={(e) => setCc(e.target.value)} />}
          </Field>
          <Field label="Bcc" error={errors.bcc} optional hint="Hidden from other recipients">
            {(p) => <Input {...p} value={bcc} onChange={(e) => setBcc(e.target.value)} />}
          </Field>
        </div>
      ) : (
        <button
          type="button"
          className="text-sm text-primary hover:underline"
          onClick={() => setShowCc(true)}
        >
          Add Cc / Bcc
        </button>
      )}
      {!reply && (
        <Field label="Subject" error={errors.subject}>
          {(p) => (
            <Input
              {...p}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              maxLength={255}
            />
          )}
        </Field>
      )}
      <Field label="Message" error={errors.html}>
        {(p) => (
          <Textarea
            {...p}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={compact ? 6 : 10}
            placeholder="Write your message…"
          />
        )}
      </Field>
      {sender?.signatureHtml && (
        <p className="text-xs text-muted-foreground">
          Your signature for {sender.address} is added when you send.
        </p>
      )}
      {files.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label="Attachments">
          {files.map((f) => (
            <li
              key={f.id}
              className="flex max-w-full items-center gap-1 rounded-md border border-border px-2 py-1 text-xs"
            >
              <Paperclip className="size-3 shrink-0" aria-hidden />
              <span className="min-w-0 truncate">{f.filename}</span>
              <button
                type="button"
                aria-label={`Remove ${f.filename}`}
                className="shrink-0 rounded p-0.5 hover:bg-muted"
                onClick={() => setFiles((x) => x.filter((y) => y.id !== f.id))}
              >
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {scheduleAt !== '' && (
        <Field label="Send at" hint="Your local time. You can cancel it from the Scheduled folder.">
          {(p) => (
            <Input
              {...p}
              type="datetime-local"
              value={scheduleAt}
              min={new Date(Date.now() + 5 * 60_000).toISOString().slice(0, 16)}
              onChange={(e) => setScheduleAt(e.target.value)}
            />
          )}
        </Field>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {scheduleAt ? (
          <Button
            loading={send.isPending}
            onClick={() => {
              const p = payload({ fields: { scheduledAt: new Date(scheduleAt).toISOString() } });
              if (p) send.mutate(p);
            }}
          >
            <CalendarClock /> Schedule
          </Button>
        ) : (
          <Button type="submit" loading={send.isPending}>
            <Send /> Send
          </Button>
        )}
        <Button
          variant="outline"
          onClick={() =>
            setScheduleAt(
              scheduleAt === ''
                ? new Date(Date.now() + 3600_000 - new Date().getTimezoneOffset() * 60_000)
                    .toISOString()
                    .slice(0, 16)
                : '',
            )
          }
        >
          <CalendarClock /> {scheduleAt === '' ? 'Schedule' : 'Send now instead'}
        </Button>
        <Button variant="outline" loading={uploading} onClick={() => fileInput.current?.click()}>
          <Paperclip /> Attach
        </Button>
        <input
          ref={fileInput}
          type="file"
          multiple
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(e) => {
            attach([...e.target.files]);
            e.target.value = '';
          }}
        />
        {thread && (
          <Menu
            label="AI writing help"
            trigger={
              <Button variant="outline" loading={ai.isPending}>
                <Sparkles /> AI
              </Button>
            }
          >
            <MenuItem onClick={() => ai.mutate({ action: 'suggest' })}>Draft a reply</MenuItem>
            {TONES.map(([tone, label]) => (
              <MenuItem
                key={tone}
                disabled={!body.trim()}
                onClick={() => ai.mutate({ action: 'tone', tone, text: body })}
              >
                {label}
              </MenuItem>
            ))}
            <MenuItem
              disabled={!body.trim()}
              onClick={() => ai.mutate({ action: 'translate', language: 'en', text: body })}
            >
              Translate to English
            </MenuItem>
          </Menu>
        )}
        <span className="flex-1" />
        <Button
          variant="ghost"
          loading={saveDraft.isPending}
          onClick={() => {
            const p = payload({ draft: true });
            if (p) saveDraft.mutate(p);
          }}
        >
          Save draft
        </Button>
        <Button variant="ghost" aria-label="Discard" onClick={() => discard.mutate()}>
          <Trash2 />
        </Button>
      </div>
    </form>
  );
}

/** Values to prefill the composer when editing a saved draft. */
export function draftInitial(m, addresses) {
  const from = addresses.find((a) => a.address === m.from.address)?.id;
  const div = document.createElement('div');
  div.innerHTML = m.html ?? '';
  for (const br of div.querySelectorAll('br')) br.replaceWith('\n');
  for (const p of div.querySelectorAll('p')) p.append('\n\n');
  return {
    from,
    to: formatRecipients(m.to),
    cc: formatRecipients(m.cc),
    bcc: formatRecipients(m.bcc),
    subject: m.subject,
    body: (div.textContent ?? '').trim(),
    draftId: m.id,
    files: m.attachments
      .filter((a) => a.id)
      .map((a) => ({ id: a.id, filename: a.filename, size: a.size })),
  };
}
