import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowRight,
  Check,
  Cloud,
  ExternalLink,
  Forward,
  Inbox,
  Mail,
  RefreshCw,
  Send,
  ServerCog,
  Share2,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useMe } from '@/hooks/useSession';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { cn, timeAgo } from '@/lib/utils';
import { AddressList } from './Addresses';
import { ConnectedMailboxes } from './ConnectedMailboxes';
import { CopyValue, DomainStatus, EmailTabs, PURPOSE_LABEL, RecordStatus } from './common';

const STEPS = ['Domain', 'Option', 'DNS records', 'Addresses', 'Test'];

function Stepper({ step, max, onPick, option }) {
  return (
    <ol className="mb-6 flex gap-1 overflow-x-auto pb-1" aria-label="Setup steps">
      {STEPS.map((label, i) => {
        const n = i + 1;
        const done = n < max;
        const skip = n === 4 && option === 'mailbox';
        const current = n === step;
        return (
          <li key={label} className="min-w-0 flex-1">
            <button
              type="button"
              disabled={n > max || n === 1 || skip}
              onClick={() => onPick(n)}
              aria-current={current ? 'step' : undefined}
              className={cn(
                'flex w-full min-w-[6.5rem] items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm disabled:cursor-default',
                current ? 'border-primary bg-primary/5 font-medium' : 'border-border',
                skip && 'opacity-50',
              )}
            >
              <span
                className={cn(
                  'grid size-6 shrink-0 place-items-center rounded-full text-xs',
                  done || n < step
                    ? 'bg-success text-white'
                    : current
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-muted text-muted-foreground',
                )}
                aria-hidden
              >
                {done || n < step ? <Check className="size-3.5" /> : n}
              </span>
              <span className="truncate">{label}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

// ---------------------------------------------------------------- step 1

export function NewDomain() {
  const { workspace } = useWorkspace();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [domain, setDomain] = useState(workspace.websiteUrl ?? '');
  const [error, setError] = useState(null);
  const add = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/email/domains`, { domain }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['email', workspace.id] });
      nav(wsPath(workspace, `email/domains/${r.domain.id}`));
    },
    onError: (e) => setError(e.fields?.domain ?? e.message),
  });
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Set up business email"
        description="Five short steps. You can stop at any time and come back."
      />
      <Stepper step={1} max={1} onPick={() => {}} />
      <Card className="p-5">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate();
          }}
        >
          <Field
            label="Your domain"
            error={error}
            hint="The part after @ in your email, like yourbusiness.com. You need to own it."
          >
            {(p) => (
              <Input
                {...p}
                autoFocus
                inputMode="url"
                placeholder="yourbusiness.com"
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
              />
            )}
          </Field>
          <p className="text-sm text-muted-foreground">
            Don’t have a domain yet? Buy one from a registrar like Namecheap, Whogohost or Hostinger
            first, then come back.
          </p>
          <Button type="submit" loading={add.isPending} disabled={!domain.trim()}>
            Continue <ArrowRight />
          </Button>
        </form>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- step 2

const OPTIONS = [
  {
    key: 'inbox',
    icon: Inbox,
    title: 'Business Inbox',
    badge: 'Recommended',
    text: 'Send and receive as info@yourbusiness.com right here, next to WhatsApp and chat. Shared inboxes, personal addresses, AI replies.',
    note: 'Included in your plan.',
  },
  {
    key: 'forward',
    icon: Forward,
    title: 'Forward to my inbox',
    text: 'Emails to your addresses are forwarded to an inbox you already use, like Gmail. Replies can go out as your domain with “Send mail as”.',
    note: 'Simplest. Nothing new to check.',
  },
  {
    key: 'mailbox',
    icon: ServerCog,
    title: 'Full mailbox provider',
    text: 'Keep the email you already have at your web host (cPanel, Namecheap, WhoGoHost…) with no DNS changes, or use Zoho Mail, Google Workspace or Microsoft 365. We check everything for you.',
    note: 'Already have email at your host? Pick this.',
  },
];

function OptionStep({ d, overview, onSaved, prefer }) {
  const { workspace } = useWorkspace();
  const [option, setOption] = useState(prefer ?? d.option ?? 'inbox');
  const [forwardMode, setForwardMode] = useState(d.forwardMode ?? 'builtin');
  const [provider, setProvider] = useState(d.mailboxProvider ?? 'cpanel');
  const [pickedProvider, setPickedProvider] = useState(Boolean(d.mailboxProvider));
  // Where does this domain's mail live today? Preselect it (MX records, D-149).
  const detect = useQuery({
    queryKey: ['email', workspace.id, 'mailbox-detect', d.id],
    queryFn: () => api.get(`/w/${workspace.id}/email/domains/${d.id}/mailbox-detect`),
    enabled: option === 'mailbox',
    staleTime: 60_000,
  });
  const found = detect.data?.provider;
  useEffect(() => {
    if (found && !pickedProvider) setProvider(found);
  }, [found, pickedProvider]);
  const waitlist = useMutation({
    mutationFn: (p) => api.post(`/w/${workspace.id}/email/waitlist`, { provider: p }),
    onSuccess: () => toast.success('Thanks! We’ll tell you when it’s ready.'),
  });
  const save = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/email/domains/${d.id}/option`, {
        option,
        ...(option === 'forward' ? { forwardMode } : {}),
        ...(option === 'mailbox' ? { mailboxProvider: provider } : {}),
      }),
    // Mail kept at the business's own host has no DNS step: straight to connecting mailboxes.
    onSuccess: (r) => onSaved(r.domain, r.domain.keepDns ? 5 : 3),
    onError: (e) => e.code !== NO_PROVIDER && toast.error(e.message),
  });
  const mp = overview.mailboxProviders.find((p) => p.key === provider);
  const foundLabel = overview.mailboxProviders.find((p) => p.key === found)?.label;
  return (
    <div className="space-y-4">
      <fieldset className="grid min-w-0 gap-3 md:grid-cols-3">
        <legend className="sr-only">How do you want to use email?</legend>
        {OPTIONS.map((o) => (
          <label
            key={o.key}
            className="flex min-w-0 cursor-pointer flex-col gap-2 rounded-xl border border-border bg-card p-4 has-[:checked]:border-primary has-[:checked]:ring-2 has-[:checked]:ring-primary/20"
          >
            <span className="flex items-center gap-2">
              <input
                type="radio"
                name="option"
                value={o.key}
                checked={option === o.key}
                onChange={() => setOption(o.key)}
              />
              <o.icon className="size-5 text-primary" aria-hidden />
              <span className="font-semibold">{o.title}</span>
              {o.badge && <Badge>{o.badge}</Badge>}
            </span>
            <span className="text-sm text-muted-foreground">{o.text}</span>
            <span className="mt-auto text-xs text-muted-foreground">{o.note}</span>
          </label>
        ))}
      </fieldset>
      {save.error?.code === NO_PROVIDER && option !== 'mailbox' && (
        <Alert variant="warning" title="This option isn’t available on this platform yet">
          <div className="space-y-3">
            <p>{save.error.message}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                onClick={() => {
                  save.reset();
                  setOption('mailbox');
                }}
              >
                Use my mailbox provider
              </Button>
              {option === 'forward' && forwardMode !== 'cloudflare' && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    save.reset();
                    setForwardMode('cloudflare');
                  }}
                >
                  Use Cloudflare Email Routing
                </Button>
              )}
            </div>
          </div>
        </Alert>
      )}
      {d.option === 'mailbox' && option !== 'mailbox' && (
        <Alert variant="warning" title={`Mail for ${d.domain} will move here`}>
          After you save, the next step shows new DNS records (including MX). Once they’re in, email
          to {d.domain} arrives in this dashboard instead of your mailbox provider, and any mailbox
          you created for {d.domain} at that provider stops receiving.
        </Alert>
      )}
      {option === 'inbox' && (
        <Alert variant="info" title="Good to know">
          This is a team inbox in your dashboard, not a mailbox for phone mail apps (there’s no
          IMAP). You can still send as your domain from Gmail with “Send mail as”, and forward a
          copy of every email to any inbox.
          {overview.plan.addresses > 0 &&
            ` Your ${overview.plan.name} plan includes ${overview.plan.addresses} addresses and ${overview.plan.perDay} emails a day.`}
        </Alert>
      )}
      {option === 'forward' && (
        <Card className="space-y-3 p-4">
          <p className="text-sm font-medium">How should we forward?</p>
          <label className="flex gap-3 text-sm">
            <input
              type="radio"
              name="fm"
              checked={forwardMode === 'builtin'}
              onChange={() => setForwardMode('builtin')}
              className="mt-1"
            />
            <span>
              <span className="font-medium">We forward it</span> (works with any DNS provider)
            </span>
          </label>
          <label className="flex gap-3 text-sm">
            <input
              type="radio"
              name="fm"
              checked={forwardMode === 'cloudflare'}
              onChange={() => setForwardMode('cloudflare')}
              className="mt-1"
            />
            <span>
              <span className="font-medium">Cloudflare Email Routing</span> (free, if your domain’s
              DNS is on Cloudflare)
            </span>
          </label>
        </Card>
      )}
      {option === 'mailbox' && (
        <Card className="space-y-3 p-4">
          <Field label="Mailbox provider">
            {(p) => (
              <Select
                {...p}
                value={provider}
                onChange={(e) => {
                  setPickedProvider(true);
                  setProvider(e.target.value);
                }}
              >
                {overview.mailboxProviders.map((x) => (
                  <option key={x.key} value={x.key}>
                    {x.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {found && (
            <p className="text-xs text-muted-foreground">
              {found === 'cpanel'
                ? `Your mail for ${d.domain} is at ${detect.data.mx[0]}, which looks like a web host’s email.`
                : `Your mail for ${d.domain} is at ${foundLabel}.`}{' '}
              Not right? Pick another option above.
            </p>
          )}
          {mp && (
            <>
              {mp.keepDns && (
                <Alert variant="info" title="Nothing changes in your DNS">
                  Your mailboxes stay where they are and keep working in your phone and webmail. You
                  just sign in to each one here, and we read and send through it.
                </Alert>
              )}
              <p className="text-sm text-muted-foreground">{mp.price}</p>
              <ol className="list-decimal space-y-1 pl-5 text-sm">
                {mp.steps.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ol>
              {mp.signup && (
                <a
                  href={mp.signup}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={buttonVariants({ variant: 'outline', size: 'sm' })}
                >
                  Open {mp.label} <ExternalLink />
                </a>
              )}
            </>
          )}
        </Card>
      )}
      <Card className="flex flex-wrap items-center gap-3 border-dashed p-4">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 text-sm font-medium">
            Buy mailboxes through us <Badge variant="secondary">Coming soon</Badge>
          </p>
          <p className="text-xs text-muted-foreground">
            Google Workspace, Microsoft 365, Zoho or Titan, billed with your plan.
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={overview.waitlisted || waitlist.isSuccess}
          loading={waitlist.isPending}
          onClick={() => waitlist.mutate(undefined)}
        >
          {overview.waitlisted || waitlist.isSuccess
            ? 'On the waitlist'
            : 'Tell me when it’s ready'}
        </Button>
      </Card>
      <Button onClick={() => save.mutate()} loading={save.isPending}>
        {d.option === 'mailbox' && option === 'inbox' ? 'Switch to Business inbox' : 'Continue'}{' '}
        <ArrowRight />
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------- step 3

function MailboxValues({ d, overview, onSaved }) {
  const { workspace } = useWorkspace();
  const mp = overview.mailboxProviders.find((p) => p.key === d.mailboxProvider);
  const [vals, setVals] = useState(d.mailboxValues ?? {});
  const [errors, setErrors] = useState({});
  const save = useMutation({
    mutationFn: () =>
      api.patch(`/w/${workspace.id}/email/domains/${d.id}`, { mailboxValues: vals }),
    onSuccess: (r) => {
      setErrors({});
      onSaved(r.domain);
      toast.success('Saved. Records updated below.');
    },
    onError: (e) => setErrors(e.fields ?? { _: e.message }),
  });
  if (!mp?.fields.length) return null; // e.g. Hostinger: fixed records, nothing to paste
  return (
    <Card className="space-y-3 p-4">
      <p className="text-sm font-medium">Paste the values {mp.label} gave you</p>
      <div className="grid gap-3 md:grid-cols-2">
        {mp.fields.map((f) => (
          <Field key={f.key} label={f.label} optional={f.optional} error={errors[f.key]}>
            {(p) =>
              f.options ? (
                <Select
                  {...p}
                  value={vals[f.key] ?? f.options[0].value}
                  onChange={(e) => setVals((v) => ({ ...v, [f.key]: e.target.value }))}
                >
                  {f.options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              ) : (
                <Input
                  {...p}
                  value={vals[f.key] ?? ''}
                  placeholder={f.placeholder}
                  onChange={(e) => setVals((v) => ({ ...v, [f.key]: e.target.value.trim() }))}
                />
              )
            }
          </Field>
        ))}
      </div>
      {errors._ && <p className="text-sm text-danger">{errors._}</p>}
      <Button size="sm" onClick={() => save.mutate()} loading={save.isPending}>
        Save values
      </Button>
    </Card>
  );
}

function CloudflareConnect({ d, onSaved }) {
  const { workspace } = useWorkspace();
  const [token, setToken] = useState('');
  const [error, setError] = useState(null);
  const connect = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/email/domains/${d.id}/cloudflare`, { token }),
    onSuccess: (r) => {
      const { added, updated, skipped } = r.result;
      toast.success(
        `Cloudflare: ${added.length} added, ${updated.length} updated${skipped.length ? `, ${skipped.length} skipped` : ''}`,
      );
      setToken('');
      onSaved(r.domain);
    },
    onError: (e) => setError(e.fields?.token ?? e.message),
  });
  const sync = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/email/domains/${d.id}/cloudflare/sync`),
    onSuccess: () => {
      toast.success('Records sent to Cloudflare');
      onSaved();
    },
    onError: (e) => toast.error(e.message),
  });
  if (d.cloudflare)
    return (
      <Alert
        variant="success"
        title="Connected to Cloudflare"
        action={
          <Button
            size="sm"
            variant="outline"
            loading={sync.isPending}
            onClick={() => sync.mutate()}
          >
            Add missing records
          </Button>
        }
      >
        We add records for you. You can delete the API token in Cloudflare once everything is ✅.
      </Alert>
    );
  return (
    <details className="rounded-xl border border-border bg-card p-4">
      <summary className="flex cursor-pointer items-center gap-2 text-sm font-medium">
        <Cloud className="size-4 text-primary" aria-hidden /> DNS on Cloudflare? Add every record in
        one click
      </summary>
      <div className="mt-3 space-y-3 text-sm">
        <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
          <li>In Cloudflare open My Profile → API Tokens → Create Token → “Edit zone DNS”.</li>
          <li>Under Zone Resources choose {d.domain}. Create the token and copy it.</li>
          <li>Paste it here. We store it encrypted and only use it for these records.</li>
        </ol>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            connect.mutate();
          }}
        >
          <Field label="Cloudflare API token" error={error} className="min-w-0 flex-1">
            {(p) => (
              <Input
                {...p}
                type="password"
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            )}
          </Field>
          <Button type="submit" loading={connect.isPending} disabled={token.trim().length < 20}>
            Connect
          </Button>
        </form>
      </div>
    </details>
  );
}

/** "Send to my web person": a read-only link with the records, steps and live status. */
function ShareRecords({ d, detected }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState(d.shareUrl);
  useEffect(() => {
    setUrl(d.shareUrl);
  }, [d.shareUrl]);
  const create = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/email/domains/${d.id}/share`),
    onSuccess: (r) => {
      setUrl(r.url);
      setOpen(true);
    },
    onError: (e) => toast.error(e.message),
  });
  const revoke = useMutation({
    mutationFn: () => api.delete(`/w/${workspace.id}/email/domains/${d.id}/share`),
    onSuccess: () => {
      setUrl(null);
      setOpen(false);
      qc.invalidateQueries({ queryKey: ['email'] });
      toast.success('Link turned off');
    },
    onError: (e) => toast.error(e.message),
  });
  const [to, setTo] = useState('');
  const [toName, setToName] = useState('');
  const sendEmail = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/email/domains/${d.id}/share/email`, {
        email: to.trim(),
        ...(toName.trim() ? { name: toName.trim() } : {}),
      }),
    onSuccess: (r) => {
      setUrl(r.url);
      toast.success(`Sent to ${to.trim()}`);
      setTo('');
      setToName('');
    },
    onError: (e) => toast.error(e.message),
  });
  const message = url
    ? `Hi! Please add the email DNS records for ${d.domain}${
        detected?.label ? ` (its DNS is at ${detected.label})` : ''
      }. Everything you need, with steps, is here: ${url}`
    : '';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message);
      toast.success('Message copied');
    } catch {
      toast.error('Couldn’t copy. Select the text and copy it.');
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-4">
      <Share2 className="size-5 shrink-0 text-primary" aria-hidden />
      <div className="min-w-[14rem] flex-1">
        <p className="font-medium">Not your thing? Send it to your web person</p>
        <p className="text-sm text-muted-foreground">
          Whoever built your website or manages your domain gets a page with every record, the steps
          for {detected?.label ?? 'their provider'} and a live checklist. We tell you when it’s
          done.
        </p>
      </div>
      <Button
        variant="outline"
        onClick={() => (url ? setOpen(true) : create.mutate())}
        loading={create.isPending}
      >
        <Share2 /> Send to my web person
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Send the records to your web person"
        description="They don’t need an account. The page shows only the records and steps, nothing else from your account."
        footer={
          <>
            <Button
              variant="ghost"
              className="mr-auto text-danger"
              onClick={() => revoke.mutate()}
              loading={revoke.isPending}
            >
              Turn off link
            </Button>
            <Button variant="outline" onClick={copy}>
              Copy message
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <p className="rounded-lg border border-border bg-muted/40 p-3 text-sm break-words">
            {message}
          </p>
          <div className="flex flex-wrap gap-2">
            <a
              className={buttonVariants({ size: 'sm' })}
              href={`https://wa.me/?text=${encodeURIComponent(message)}`}
              target="_blank"
              rel="noreferrer"
            >
              Send on WhatsApp
            </a>
            <a
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
              href={url ?? '#'}
              target="_blank"
              rel="noreferrer"
            >
              Preview page <ExternalLink />
            </a>
          </div>
          <form
            className="space-y-2 border-t border-border pt-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (sendEmail.isPending) return;
              sendEmail.mutate();
            }}
          >
            <p className="text-sm font-medium">Or we email it to them</p>
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Their email" className="min-w-[12rem] flex-1">
                {(f) => (
                  <Input
                    {...f}
                    type="email"
                    required
                    autoComplete="off"
                    placeholder="webdesigner@example.com"
                    value={to}
                    onChange={(e) => setTo(e.target.value)}
                  />
                )}
              </Field>
              <Field label="Their name (optional)" className="min-w-[10rem] flex-1">
                {(f) => <Input {...f} value={toName} onChange={(e) => setToName(e.target.value)} />}
              </Field>
            </div>
            <Button type="submit" size="sm" loading={sendEmail.isPending} disabled={!to}>
              <Send /> Send email
            </Button>
          </form>
        </div>
      </Dialog>
    </div>
  );
}

const NO_PROVIDER = 'EMAIL_PROVIDER_NOT_CONFIGURED';

/** Shown instead of the records when the platform has no real email service (D-102). */
function ProviderMissing({ d, error, onBack, onRetry, retrying }) {
  const { data } = useMe();
  const admin = Boolean(data?.user?.platformRole);
  return (
    <Alert variant="danger" title="Don’t add these DNS records">
      <div className="space-y-2">
        <p>
          The Business inbox needs an email service (it sends and receives the mail), and none is
          connected on this platform yet. The records we would show are placeholders: adding them
          would stop email to {d.domain} from working.
        </p>
        {error && <p className="text-xs">{error}</p>}
        <p>
          {admin
            ? 'Connect one in Admin → Business Email: choose Resend, Mailgun, Postmark, Amazon SES or Brevo and paste its API key. Then come back and click “Get the real records”.'
            : 'Ask the platform team to connect one. Until then, keep using your mailbox provider for this domain.'}
        </p>
        <div className="flex flex-wrap gap-2">
          {admin && (
            <Link to="/app/admin/email" className={buttonVariants({ size: 'sm' })}>
              Open Admin → Business Email
            </Link>
          )}
          <Button size="sm" variant="outline" onClick={onRetry} loading={retrying}>
            Get the real records
          </Button>
          <Button size="sm" variant="ghost" onClick={onBack}>
            Use my mailbox provider instead
          </Button>
        </div>
      </div>
    </Alert>
  );
}

function DnsStep({ d, overview, onSaved, onNext, onBack }) {
  const { workspace } = useWorkspace();
  const detected = d.dnsHost;
  const zone = detected?.zone ?? null;
  const [registrar, setRegistrar] = useState(detected?.key ?? '');
  // The first check may detect the host after the page opened: follow it until the owner picks one.
  const [picked, setPicked] = useState(false);
  useEffect(() => {
    if (!picked && detected?.key) setRegistrar(detected.key);
  }, [detected?.key, picked]);
  const check = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/email/domains/${d.id}/check`),
    onSuccess: (r) => onSaved(r.domain),
  });
  const patch = useMutation({
    mutationFn: (body) => api.patch(`/w/${workspace.id}/email/domains/${d.id}`, body),
    onSuccess: (r) => onSaved(r.domain),
    onError: (e) => toast.error(e.message),
  });
  // Live checker while records are missing: every 20 seconds while the page is open.
  useEffect(() => {
    if (d.dnsOk) return undefined;
    const t = setInterval(() => {
      if (!document.hidden && !check.isPending) check.mutate();
    }, 20_000);
    return () => clearInterval(t);
  }, [d.dnsOk, d.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/email/domains/${d.id}/option`, {
        option: d.option,
        ...(d.option === 'forward' ? { forwardMode: d.forwardMode ?? 'builtin' } : {}),
      }),
    onSuccess: (r) => onSaved(r.domain),
  });
  const records = d.records ?? [];
  const ok = records.filter((r) => r.status === 'ok').length;
  const guide = overview.registrars.find((g) => g.key === registrar);
  if (d.keepDns)
    return (
      <Card className="space-y-3 p-4">
        <h3 className="font-semibold">No DNS changes needed</h3>
        <p className="text-sm text-muted-foreground">
          Your email for {d.domain} stays with your current provider. Connect a mailbox next:
          signing in to it proves the domain is yours.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button onClick={onNext}>
            Connect a mailbox <ArrowRight />
          </Button>
          <Button variant="ghost" onClick={onBack}>
            Back
          </Button>
        </div>
      </Card>
    );
  if (d.placeholder)
    return (
      <ProviderMissing
        d={d}
        error={refresh.error?.message}
        onBack={onBack}
        onRetry={() => refresh.mutate()}
        retrying={refresh.isPending}
      />
    );
  return (
    <div className="space-y-4">
      {d.dnsOk ? (
        <Alert
          variant="success"
          title="All records found"
          action={
            <Button size="sm" onClick={onNext}>
              Continue <ArrowRight />
            </Button>
          }
        >
          SPF, DKIM and DMARC are set up. Your emails will reach inboxes, not spam.
        </Alert>
      ) : (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-4">
          <div className="min-w-0 flex-1">
            <p className="font-medium">
              {ok} of {records.length} records found
            </p>
            <div
              className="mt-2 h-2 overflow-hidden rounded-full bg-muted"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={records.length}
              aria-valuenow={ok}
              aria-label="DNS records found"
            >
              <div
                className="h-full bg-success transition-all"
                style={{ width: `${records.length ? (ok / records.length) * 100 : 0}%` }}
              />
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              We check automatically every few minutes
              {d.lastCheckedAt ? `, last ${timeAgo(d.lastCheckedAt)}` : ''}. New records usually
              show within an hour, sometimes up to 48 hours. We’ll notify you when everything
              passes.
            </p>
          </div>
          <Button variant="outline" onClick={() => check.mutate()} loading={check.isPending}>
            <RefreshCw /> Check now
          </Button>
        </div>
      )}

      {!d.dnsOk && <ShareRecords d={d} detected={detected} />}

      {d.option === 'mailbox' && <MailboxValues d={d} overview={overview} onSaved={onSaved} />}

      {d.mxConflict?.length > 0 && (
        <Alert variant="warning" title="Your domain already receives email somewhere else">
          <p>
            Its MX records point to {d.mxConflict.map((m) => m.host).join(', ')}. Replacing them
            moves all incoming email for {d.domain} here, and the old mailbox stops getting new
            mail. If you still use it, choose “Forward to my inbox” or a mailbox provider instead.
          </p>
          <label className="mt-2 flex items-center gap-2 text-foreground">
            <input
              type="checkbox"
              checked={d.mxConfirmed}
              onChange={(e) => patch.mutate({ mxConfirmed: e.target.checked })}
            />
            I understand, replace the MX records
          </label>
        </Alert>
      )}

      {(!detected?.key || detected.key === 'cloudflare' || registrar === 'cloudflare') && (
        <CloudflareConnect d={d} onSaved={onSaved} />
      )}

      <Card className="min-w-0 overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b border-border p-4">
          <div className="min-w-[14rem] flex-1">
            <h3 className="font-semibold">
              {detected
                ? `Add these records at ${detected.label}`
                : 'Add these records at your DNS provider'}
            </h3>
            {detected && (
              <p className="mt-0.5 text-xs text-muted-foreground">
                We looked it up: {d.domain}’s DNS is managed at {detected.label}
                {detected.key ? '' : ` (${detected.nameservers?.join(', ')})`}. Add the records
                there, even if you bought the domain somewhere else.
              </p>
            )}
          </div>
          <Select
            aria-label="Show steps for"
            value={registrar}
            onChange={(e) => {
              setPicked(true);
              setRegistrar(e.target.value);
            }}
            className="w-auto"
          >
            <option value="">
              {detected?.key ? 'Other provider' : 'Where is your domain? (steps)'}
            </option>
            {overview.registrars.map((g) => (
              <option key={g.key} value={g.key}>
                {g.label}
              </option>
            ))}
          </Select>
        </div>
        {guide && (
          <div className="border-b border-border bg-muted/40 px-4 py-3 text-sm">
            <ol className="list-decimal space-y-1 pl-5">
              {guide.steps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
            {guide.url && (
              <a
                href={guide.url}
                target="_blank"
                rel="noreferrer"
                className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'mt-3')}
              >
                Open {guide.label} <ExternalLink />
              </a>
            )}
          </div>
        )}
        {overview.dnsTips?.length > 0 && (
          <details className="border-b border-border px-4 py-3 text-sm">
            <summary className="cursor-pointer font-medium">
              Tips that apply at every provider
            </summary>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
              {overview.dnsTips.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </details>
        )}
        {/* Desktop table */}
        <div className="hidden md:block">
          <Table>
            <THead>
              <TR>
                <TH>Type</TH>
                <TH>Host / Name</TH>
                <TH>Value</TH>
                <TH>Status</TH>
              </TR>
            </THead>
            <TBody>
              {records.map((r, i) => (
                <TR key={`${r.type}-${r.host}-${i}`}>
                  <TD className="align-top">
                    <span className="font-mono text-xs">{r.type}</span>
                    {r.priority != null && (
                      <span className="block text-xs text-muted-foreground">
                        Priority {r.priority}
                      </span>
                    )}
                    <span className="block text-xs text-muted-foreground">
                      {PURPOSE_LABEL[r.purpose] ?? r.purpose}
                    </span>
                  </TD>
                  <TD className="max-w-[12rem] align-top">
                    <CopyValue value={r.host} label={`host for ${r.type} ${r.purpose}`} />
                  </TD>
                  <TD className="max-w-md align-top">
                    <CopyValue value={r.value} label={`value for ${r.type} ${r.purpose}`} />
                    {r.note && <p className="mt-1 text-xs text-muted-foreground">{r.note}</p>}
                    {r.hint && <p className="mt-1 text-xs text-danger">{r.hint}</p>}
                    {r.status === 'wrong' && r.found.length > 0 && (
                      <p className="mt-1 break-all text-xs text-danger">
                        Found instead: {r.found.join(' | ')}
                      </p>
                    )}
                  </TD>
                  <TD className="align-top">
                    <RecordStatus status={r.status} />
                    {r.autoAdded && (
                      <span className="mt-1 block text-xs text-muted-foreground">
                        Added via Cloudflare
                      </span>
                    )}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </div>
        {/* Phone cards */}
        <ul className="divide-y divide-border md:hidden">
          {records.map((r, i) => (
            <li key={`${r.type}-${r.host}-${i}`} className="space-y-2 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">
                  {r.type} · {PURPOSE_LABEL[r.purpose] ?? r.purpose}
                </span>
                <RecordStatus status={r.status} />
              </div>
              <div className="text-xs text-muted-foreground">Host</div>
              <CopyValue value={r.host} label={`host for ${r.type} ${r.purpose}`} />
              <div className="text-xs text-muted-foreground">
                Value{r.priority != null ? ` (priority ${r.priority})` : ''}
              </div>
              <CopyValue value={r.value} label={`value for ${r.type} ${r.purpose}`} />
              {r.note && <p className="text-xs text-muted-foreground">{r.note}</p>}
              {r.hint && <p className="text-xs text-danger">{r.hint}</p>}
              {r.status === 'wrong' && r.found.length > 0 && (
                <p className="break-all text-xs text-danger">
                  Found instead: {r.found.join(' | ')}
                </p>
              )}
            </li>
          ))}
        </ul>
        <p className="border-t border-border p-4 text-xs text-muted-foreground">
          {zone && zone !== d.domain ? (
            <>
              {d.domain} is a subdomain, so its records go in the DNS of <b>{zone}</b>. The hosts
              above are already written that way: type them exactly as shown (for example{' '}
              <code>{d.domain.slice(0, -(zone.length + 1))}</code>), never with “.{zone}” added.
            </>
          ) : (
            <>
              “@” means the domain itself ({d.domain}); some providers want it left empty. If your
              provider adds the domain automatically, enter only the host part, like{' '}
              <code>_dmarc</code>.
            </>
          )}
        </p>
      </Card>

      <div className="flex flex-wrap items-end gap-3">
        <Field
          label="DMARC policy"
          hint="Start with monitoring; tighten later once all your senders pass."
          className="w-64"
        >
          {(p) => (
            <Select
              {...p}
              value={d.dmarcPolicy ?? 'none'}
              onChange={(e) => patch.mutate({ dmarcPolicy: e.target.value })}
            >
              <option value="none">Monitor only (p=none)</option>
              <option value="quarantine">Send failures to spam</option>
              <option value="reject">Reject failures</option>
            </Select>
          )}
        </Field>
        {!d.dnsOk && (
          <Button variant="ghost" onClick={onNext} disabled={d.option === 'mailbox'}>
            Skip for now, add addresses
          </Button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- step 5

/**
 * Last step for a full mailbox provider: mail goes straight to the provider (MX points there), so we
 * can't send or receive a test ourselves. Show the DNS checks and how to test at the provider.
 */
function MailboxDone({ d, overview, addresses, onSaved }) {
  const { workspace } = useWorkspace();
  // One click: move this (sub)domain to the Business inbox and go to its new DNS records.
  const switchInbox = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/email/domains/${d.id}/option`, { option: 'inbox' }),
    onSuccess: (r) => {
      toast.success(`${d.domain} now uses the Business inbox. Add the new DNS records next.`);
      onSaved(r.domain, 3);
    },
    onError: (e) => e.code !== NO_PROVIDER && toast.error(e.message),
  });
  // Subdomains (hello.example.com) are usually added for the Business inbox.
  const isSub = (overview.domains ?? []).some((x) => d.domain.endsWith(`.${x.domain}`));
  const mp = overview.mailboxProviders.find((p) => p.key === d.mailboxProvider);
  const name =
    d.mailboxProvider === 'cpanel'
      ? 'your web host'
      : d.mailboxProvider === 'other'
        ? 'your email provider'
        : (mp?.label ?? 'your mailbox provider');
  const rec = (p) => (d.records ?? []).filter((r) => r.purpose === p);
  const pass = (p) => rec(p).length > 0 && rec(p).every((r) => r.status === 'ok');
  const items = [
    ['SPF', pass('spf')],
    ['DKIM', pass('dkim') || !rec('dkim').length],
    ['DMARC', pass('dmarc')],
    ['Receiving (MX)', pass('mx')],
  ];
  const all = items.every(([, ok]) => ok);
  return (
    <div className="space-y-4">
      {d.keepDns ? (
        <Alert
          variant={addresses.length ? 'success' : 'info'}
          title={addresses.length ? 'You’re all set' : 'Connect your first mailbox'}
        >
          Email for {d.domain} stays with {name}, and nothing changed in your DNS.{' '}
          {addresses.length
            ? 'Mail to the mailboxes you connected shows in your dashboard, and replies go out through them.'
            : 'Connect a mailbox below with its address and password: that’s all it takes.'}
        </Alert>
      ) : (
        <>
          <Card className="p-4">
            <ul className="grid gap-2 sm:grid-cols-2" aria-label="Checks">
              {items.map(([label, ok]) => (
                <li key={label} className="flex items-center gap-2 text-sm">
                  <span
                    className={cn(
                      'grid size-5 place-items-center rounded-full',
                      ok ? 'bg-success text-white' : 'bg-muted text-muted-foreground',
                    )}
                    aria-hidden
                  >
                    {ok ? <Check className="size-3.5" /> : '·'}
                  </span>
                  {label}
                  <span className="sr-only">{ok ? 'passed' : 'not yet'}</span>
                </li>
              ))}
            </ul>
          </Card>
          {all ? (
            <Alert
              variant="success"
              title="You’re all set"
              action={
                mp?.webmail && (
                  <a
                    href={mp.webmail}
                    target="_blank"
                    rel="noreferrer"
                    className={buttonVariants({ size: 'sm' })}
                  >
                    Open {name} webmail <ExternalLink />
                  </a>
                )
              }
            >
              Email for {d.domain} is handled by {name}, and every record passes. We re-check your
              DNS every day and tell you if something breaks.
            </Alert>
          ) : (
            <Alert variant="warning" title="Some records still need attention">
              Go back to the DNS records step to see which ones.
            </Alert>
          )}
        </>
      )}
      <ConnectedMailboxes d={d} addresses={addresses} provider={mp} />
      <Card className="space-y-2 p-4">
        <h3 className="font-semibold">Test it at {name}</h3>
        <p className="text-sm text-muted-foreground">
          Your mail goes straight to {name}, not through us, so the test happens there:
        </p>
        <ol className="list-decimal space-y-1 pl-5 text-sm">
          <li>
            Open {mp?.webmail ? `${name} webmail` : 'your mailbox'} and send an email from your{' '}
            {d.domain} address to another address you own (for example your Gmail).
          </li>
          <li>Check it arrives in the inbox, not in spam.</li>
          <li>Reply from that other address: the reply should arrive in your {name} mailbox.</li>
        </ol>
      </Card>
      {isSub ? (
        <Card className="space-y-2 border-primary/40 p-4">
          <h3 className="font-semibold">Want to send from {d.domain} in this dashboard?</h3>
          <p className="text-sm text-muted-foreground">
            This subdomain is set to use {name}, so its addresses live there and the Growth Agent
            can’t send from it. Switch it to the Business inbox: you’ll get a few new DNS records to
            add, then you can create addresses like team@{d.domain} here.
          </p>
          <p className="text-sm text-muted-foreground">
            In your DNS, remove the old {name} records for this subdomain (its MX, DKIM and SPF) and
            add the new ones. Mail to @{d.domain} then arrives here instead of {name}; your other
            domains aren’t affected.
          </p>
          {switchInbox.error?.code === NO_PROVIDER && (
            <Alert variant="danger" title="No email service is connected yet">
              {switchInbox.error.message}
            </Alert>
          )}
          <Button size="sm" onClick={() => switchInbox.mutate()} loading={switchInbox.isPending}>
            Switch to Business inbox
          </Button>
        </Card>
      ) : d.keepDns ? null : (
        <Card className="space-y-2 p-4">
          <h3 className="font-semibold">Want AI replies or the Growth Agent on this domain?</h3>
          <p className="text-sm text-muted-foreground">
            Those send and receive through our Business inbox, and this domain’s mail goes to {name}
            . Keep your mailboxes as they are and add a subdomain just for that, like{' '}
            <b>hello.{d.domain}</b>, with the Business inbox option.
          </p>
          <Link
            to={wsPath(workspace, 'email/domains/new')}
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
          >
            Add a subdomain
          </Link>
        </Card>
      )}
    </div>
  );
}

function TestStep({ d, addresses, onSaved }) {
  const { workspace } = useWorkspace();
  const nav = useNavigate();
  const [sim, setSim] = useState({
    to: addresses.find((a) => a.isDefault)?.localPart ?? 'info',
    from: 'test.customer@example.net',
    subject: 'Hello from a customer',
    text: 'Hi! Do you deliver on Saturdays?',
  });
  const test = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/email/domains/${d.id}/test`),
    onSuccess: (r) => {
      toast.success(`Test sent to ${r.sentTo}`);
      onSaved();
    },
    onError: (e) => toast.error(e.message),
  });
  const simulate = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/email/domains/${d.id}/simulate`, {
        ...sim,
        from: { address: sim.from },
      }),
    onSuccess: () => {
      toast.success('Email delivered to your inbox');
      onSaved();
    },
    onError: (e) => toast.error(e.message),
  });
  const rec = (p) => (d.records ?? []).filter((r) => r.purpose === p);
  const pass = (p) => rec(p).length > 0 && rec(p).every((r) => r.status === 'ok');
  const items = [
    ['SPF', pass('spf')],
    ['DKIM', d.option === 'mailbox' ? pass('dkim') || !rec('dkim').length : pass('dkim')],
    ['DMARC', pass('dmarc')],
    ['Receiving (MX)', pass('mx') || d.forwardMode === 'cloudflare'],
    ['Test email sent', Boolean(d.testSentAt)],
    ['Test email received', Boolean(d.testReceivedAt)],
  ];
  const all = items.every(([, ok]) => ok);
  return (
    <div className="space-y-4">
      <Card className="p-4">
        <ul className="grid gap-2 sm:grid-cols-2" aria-label="Checks">
          {items.map(([label, ok]) => (
            <li key={label} className="flex items-center gap-2 text-sm">
              <span
                className={cn(
                  'grid size-5 place-items-center rounded-full',
                  ok ? 'bg-success text-white' : 'bg-muted text-muted-foreground',
                )}
                aria-hidden
              >
                {ok ? <Check className="size-3.5" /> : '·'}
              </span>
              {label}
              <span className="sr-only">{ok ? 'passed' : 'not yet'}</span>
            </li>
          ))}
        </ul>
      </Card>
      {all && (
        <Alert
          variant="success"
          title="You’re all set"
          action={
            <Button size="sm" onClick={() => nav(wsPath(workspace, 'email'))}>
              Open your inbox
            </Button>
          }
        >
          Email to and from {d.domain} works.
        </Alert>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <Card className="space-y-3 p-4">
          <h3 className="font-semibold">1. Send a test</h3>
          <p className="text-sm text-muted-foreground">
            We send an email from your default address to your login email.
          </p>
          <Button
            onClick={() => test.mutate()}
            loading={test.isPending}
            disabled={d.option === 'mailbox'}
          >
            <Send /> Send test email
          </Button>
          {d.testSentAt && (
            <p className="text-xs text-muted-foreground">Last sent {timeAgo(d.testSentAt)}</p>
          )}
        </Card>
        <Card className="space-y-3 p-4">
          <h3 className="font-semibold">2. Reply to it</h3>
          <p className="text-sm text-muted-foreground">
            Reply to the test (or email any of your addresses from another account). When it
            arrives, this step turns green.
          </p>
          {d.testReceivedAt ? (
            <Badge variant="success">Received {timeAgo(d.testReceivedAt)}</Badge>
          ) : (
            <Badge variant="secondary">Waiting for an email…</Badge>
          )}
        </Card>
      </div>
      {(d.simulated || overview_demo(d)) && (
        <Card className="space-y-3 p-4">
          <h3 className="font-semibold">Demo: deliver a pretend email</h3>
          <p className="text-sm text-muted-foreground">
            Demo Mode doesn’t receive real email, so try the inbox with a simulated one.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="To">
              {(p) => (
                <Select
                  {...p}
                  value={sim.to}
                  onChange={(e) => setSim((s) => ({ ...s, to: e.target.value }))}
                >
                  {addresses.map((a) => (
                    <option key={a.id} value={a.localPart}>
                      {a.address}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="From">
              {(p) => (
                <Input
                  {...p}
                  value={sim.from}
                  onChange={(e) => setSim((s) => ({ ...s, from: e.target.value }))}
                />
              )}
            </Field>
            <Field label="Subject">
              {(p) => (
                <Input
                  {...p}
                  value={sim.subject}
                  onChange={(e) => setSim((s) => ({ ...s, subject: e.target.value }))}
                />
              )}
            </Field>
            <Field label="Message">
              {(p) => (
                <Input
                  {...p}
                  value={sim.text}
                  onChange={(e) => setSim((s) => ({ ...s, text: e.target.value }))}
                />
              )}
            </Field>
          </div>
          <Button
            variant="outline"
            onClick={() => simulate.mutate()}
            loading={simulate.isPending}
            disabled={!addresses.length}
          >
            <Mail /> Deliver it
          </Button>
        </Card>
      )}
    </div>
  );
}
const overview_demo = (d) => d.demo === true;

// ---------------------------------------------------------------- the page

export default function Setup() {
  const { workspace } = useWorkspace();
  const { domainId } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  // ?step=4 opens a given step (e.g. "Add an address" from the composer).
  // ?switch=inbox opens the option step with the Business inbox picked (composer's switch link).
  const [prefer] = useState(() =>
    new URLSearchParams(window.location.search).get('switch') === 'inbox' ? 'inbox' : null,
  );
  const [step, setStep] = useState(
    () =>
      (prefer ? 2 : null) ??
      (Number(new URLSearchParams(window.location.search).get('step')) || null),
  );
  const [removing, setRemoving] = useState(false);
  const overview = useQuery({
    queryKey: ['email', workspace.id, 'overview'],
    queryFn: () => api.get(`/w/${workspace.id}/email`),
  });
  const q = useQuery({
    queryKey: ['email', workspace.id, 'domain', domainId],
    queryFn: () => api.get(`/w/${workspace.id}/email/domains/${domainId}`),
  });
  const del = useMutation({
    mutationFn: () => api.del(`/w/${workspace.id}/email/domains/${domainId}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['email', workspace.id] });
      toast.success('Domain removed');
      nav(wsPath(workspace, 'email/domains'));
    },
    onError: (e) => toast.error(e.message),
  });
  if (q.isError) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data || !overview.data) return <Skeleton className="h-96" />;
  const d = { ...q.data.domain, demo: overview.data.demo };
  const addresses = q.data.addresses;
  // Connecting an existing mailbox (step 5) doesn't depend on DNS, so mailbox domains can always reach it.
  const max = Math.max(
    d.option === 'mailbox' ? 5 : 2,
    Math.min(5, d.step ?? 2, d.option ? 5 : 2),
    d.dnsOk ? 4 : d.option ? 3 : 2,
  );
  const current =
    (step && step <= max ? step : null) ??
    (!d.option ? 2 : !d.dnsOk ? 3 : d.option === 'mailbox' || addresses.length ? 5 : 4);
  const saved = (domain, next) => {
    if (domain)
      qc.setQueryData(['email', workspace.id, 'domain', domainId], (old) => ({ ...old, domain }));
    qc.invalidateQueries({ queryKey: ['email', workspace.id] });
    if (next) setStep(next);
  };
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title={d.domain}
        description={
          <span className="inline-flex flex-wrap items-center gap-2">
            <DomainStatus domain={d} />
            {d.option && <span>{OPTIONS.find((o) => o.key === d.option)?.title}</span>}
            {d.simulated && <Badge variant="outline">Demo domain</Badge>}
          </span>
        }
        actions={
          canManage && (
            <Button variant="ghost" onClick={() => setRemoving(true)}>
              Remove domain
            </Button>
          )
        }
      />
      <EmailTabs />
      {d.paused && (
        <Alert
          variant="danger"
          className="mb-4"
          title={
            d.reviewStatus === 'suspended' ? 'Sending is suspended' : 'Sending is paused for review'
          }
        >
          {d.pauseReason} You can still receive and read email.
        </Alert>
      )}
      {!canManage ? (
        <Alert variant="info">Ask an owner or admin to change the email setup.</Alert>
      ) : (
        <>
          <Stepper
            step={current}
            max={d.option === 'mailbox' ? Math.max(max, 3) : max}
            option={d.option}
            onPick={setStep}
          />
          {current === 2 && (
            <OptionStep
              d={d}
              overview={overview.data}
              onSaved={saved}
              prefer={prefer ?? undefined}
            />
          )}
          {current === 3 && (
            <DnsStep
              d={d}
              overview={overview.data}
              onSaved={saved}
              onNext={() => setStep(d.option === 'mailbox' ? 5 : 4)}
              onBack={() => setStep(2)}
            />
          )}
          {current === 4 && (
            <div className="space-y-4">
              <AddressList domain={d} addresses={addresses} canManage={canManage} />
              {addresses.length > 0 && (
                <Button onClick={() => setStep(5)}>
                  Continue <ArrowRight />
                </Button>
              )}
            </div>
          )}
          {current === 5 &&
            (d.option === 'mailbox' ? (
              <MailboxDone d={d} overview={overview.data} addresses={addresses} onSaved={saved} />
            ) : (
              <TestStep d={d} addresses={addresses} onSaved={() => q.refetch()} />
            ))}
        </>
      )}
      {current >= 4 && (
        <p className="mt-6 text-sm text-muted-foreground">
          Signatures, forwarding, block lists and sending limits are in{' '}
          <Link className="text-primary hover:underline" to={wsPath(workspace, 'email/settings')}>
            Email settings
          </Link>
          .
        </p>
      )}
      {removing && (
        <ConfirmDialog
          open
          destructive
          title={`Remove ${d.domain}?`}
          description="Its addresses and emails are deleted and email to the domain stops arriving here. Your DNS records stay until you remove them."
          confirmLabel="Remove domain"
          loading={del.isPending}
          onConfirm={() => del.mutate()}
          onClose={() => setRemoving(false)}
        />
      )}
    </div>
  );
}

export function Domains() {
  const { workspace } = useWorkspace();
  const q = useQuery({
    queryKey: ['email', workspace.id, 'overview'],
    queryFn: () => api.get(`/w/${workspace.id}/email`),
  });
  const canManage = ['owner', 'admin'].includes(workspace.role);
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Business Email"
        description="Your email domains and their setup."
        actions={
          canManage && (
            <Link className={buttonVariants()} to={wsPath(workspace, 'email/domains/new')}>
              Add domain
            </Link>
          )
        }
      />
      <EmailTabs />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !q.data ? (
        <Skeleton className="h-40" />
      ) : !q.data.domains.length ? (
        <Card className="p-6 text-center">
          <Mail className="mx-auto size-8 text-primary" aria-hidden />
          <p className="mt-2 font-semibold">No email domain yet</p>
          <p className="text-sm text-muted-foreground">
            Add your domain to send and receive as you@yourbusiness.com.
          </p>
          {canManage && (
            <Link
              className={cn(buttonVariants(), 'mt-4')}
              to={wsPath(workspace, 'email/domains/new')}
            >
              Set up business email
            </Link>
          )}
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {q.data.domains.map((d) => (
            <Link
              key={d.id}
              to={wsPath(workspace, `email/domains/${d.id}`)}
              className="block min-w-0 rounded-xl focus-visible:outline-2"
            >
              <Card className="h-full p-5 hover:border-primary/50">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                    <Mail className="size-5" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{d.domain}</p>
                    <p className="text-sm text-muted-foreground">
                      {OPTIONS.find((o) => o.key === d.option)?.title ?? 'Choose an option'}
                    </p>
                  </div>
                  <DomainStatus domain={d} />
                </div>
                <p className="mt-3 text-sm text-muted-foreground">
                  {q.data.addresses.filter((a) => a.domainId === d.id).length} addresses
                  {d.dnsOk ? ' · DNS ✅' : ' · DNS not finished'}
                </p>
              </Card>
            </Link>
          ))}
        </div>
      )}
      {q.data && (
        <p className="mt-6 text-sm text-muted-foreground">
          Plan: {q.data.plan.addressesUsed} of {q.data.plan.addresses} addresses used ·{' '}
          {q.data.plan.perDay} emails a day ·{' '}
          {q.data.plan.storageMb >= 1024
            ? `${q.data.plan.storageMb / 1024} GB`
            : `${q.data.plan.storageMb} MB`}{' '}
          attachment storage
        </p>
      )}
    </div>
  );
}
