import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Ban, CheckCircle2, KeyRound, Send, ShieldCheck, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, ErrorState, PageHeader, Skeleton, Stat } from '@/components/ui/misc';
import { formatDate } from '@/lib/utils';
import { AddressList } from './Addresses';
import { ConnectedMailboxes } from './ConnectedMailboxes';
import { CopyValue, EmailTabs } from './common';

function Deliverability() {
  const { workspace } = useWorkspace();
  const q = useQuery({
    queryKey: ['email', workspace.id, 'stats'],
    queryFn: () => api.get(`/w/${workspace.id}/email/stats`),
  });
  if (!q.data) return <Skeleton className="h-32" />;
  const s = q.data;
  const rate = (n) => (s.sent ? `${((n / s.sent) * 100).toFixed(1)}%` : '0%');
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sending health</CardTitle>
        <CardDescription>
          Last 30 days. High bounce or spam rates pause sending to protect your domain.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Sent" value={s.sent} />
          <Stat label="Received" value={s.received} />
          <Stat label="Bounced" value={rate(s.bounced)} hint={`${s.bounced} emails`} />
          <Stat label="Marked as spam" value={rate(s.complained)} hint={`${s.complained} emails`} />
        </div>
        {s.caps.map((c) => (
          <div key={c.domain} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium">{c.domain}</span>
            {c.paused ? (
              <Badge variant="danger">Paused</Badge>
            ) : (
              <span className="text-muted-foreground">
                {s.sentToday} of {c.daily} emails today · up to {c.hourly} an hour
                {c.warmingUp && ` · warming up (day ${c.warmupDay}): the limit grows daily`}
              </span>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function SendAs({ domains, canManage }) {
  const { workspace } = useWorkspace();
  const ready = domains.filter((d) => d.sendingVerified && d.option !== 'mailbox');
  const [domainId, setDomainId] = useState(ready[0]?.id ?? '');
  const [creds, setCreds] = useState(null);
  const gen = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/email/domains/${domainId}/smtp`),
    onSuccess: (r) => setCreds(r.smtp),
    onError: (e) => toast.error(e.message),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Send as your domain from Gmail or Outlook</CardTitle>
        <CardDescription>
          Your Business Inbox lives here, not in phone mail apps (there’s no IMAP). If you also want
          to send from Gmail, forward a copy to Gmail (edit an address above) and add “Send mail as”
          with these SMTP details.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
          <li>
            In Gmail open Settings → See all settings → Accounts and Import → “Send mail as” → Add
            another email address.
          </li>
          <li>
            Enter your name and address (like info@yourbusiness.com) and untick “Treat as an alias”
            if it’s a shared address.
          </li>
          <li>Use the SMTP server, port, username and password below, with TLS.</li>
          <li>
            Gmail emails a code to that address. Find it in your Business Inbox here and paste it
            into Gmail.
          </li>
        </ol>
        {!ready.length ? (
          <Alert variant="info">Finish the DNS step for a domain first.</Alert>
        ) : canManage ? (
          <div className="flex flex-wrap items-end gap-2">
            {ready.length > 1 && (
              <Field label="Domain" className="w-60">
                {(p) => (
                  <Select {...p} value={domainId} onChange={(e) => setDomainId(e.target.value)}>
                    {ready.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.domain}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            )}
            <Button variant="outline" onClick={() => gen.mutate()} loading={gen.isPending}>
              <KeyRound /> {creds ? 'Create new password' : 'Show SMTP details'}
            </Button>
          </div>
        ) : (
          <Alert variant="info">Ask an owner or admin for the SMTP details.</Alert>
        )}
        {creds && (
          <dl className="grid gap-2 rounded-lg border border-border p-3 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
            <dt className="text-muted-foreground">Server</dt>
            <dd>
              <CopyValue value={creds.host} label="SMTP server" />
            </dd>
            <dt className="text-muted-foreground">Port</dt>
            <dd>
              <CopyValue value={creds.port} label="SMTP port" />
            </dd>
            <dt className="text-muted-foreground">Username</dt>
            <dd>
              <CopyValue value={creds.username} label="SMTP username" />
            </dd>
            <dt className="text-muted-foreground">Password</dt>
            <dd>
              <CopyValue value={creds.password} label="SMTP password" />
              <p className="mt-1 text-xs text-warning">
                Shown once. Creating a new one replaces it.
              </p>
            </dd>
          </dl>
        )}
      </CardContent>
    </Card>
  );
}

function Rules({ canManage }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [kind, setKind] = useState('block');
  const [pattern, setPattern] = useState('');
  const [error, setError] = useState(null);
  const q = useQuery({
    queryKey: ['email', workspace.id, 'rules'],
    queryFn: () => api.get(`/w/${workspace.id}/email/rules`),
  });
  const add = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/email/rules`, { kind, pattern }),
    onSuccess: () => {
      setPattern('');
      setError(null);
      qc.invalidateQueries({ queryKey: ['email', workspace.id, 'rules'] });
    },
    onError: (e) => setError(e.fields?.pattern ?? e.message),
  });
  const del = useMutation({
    mutationFn: (id) => api.del(`/w/${workspace.id}/email/rules/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['email', workspace.id, 'rules'] }),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Blocked and trusted senders</CardTitle>
        <CardDescription>
          Blocked senders are dropped silently. Trusted senders never go to spam. Use
          name@example.com or a whole domain like @example.com.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {canManage && (
          <form
            className="flex flex-wrap items-start gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              add.mutate();
            }}
          >
            <Select
              aria-label="Rule"
              value={kind}
              onChange={(e) => setKind(e.target.value)}
              className="w-32"
            >
              <option value="block">Block</option>
              <option value="allow">Trust</option>
            </Select>
            <Field error={error} className="min-w-0 flex-1">
              {(p) => (
                <Input
                  {...p}
                  aria-label="Sender or domain"
                  placeholder="@spammy.example"
                  value={pattern}
                  onChange={(e) => setPattern(e.target.value)}
                />
              )}
            </Field>
            <Button type="submit" loading={add.isPending} disabled={!pattern.trim()}>
              Add
            </Button>
          </form>
        )}
        {q.data?.rules.length ? (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {q.data.rules.map((r) => (
              <li key={r.id} className="flex min-w-0 items-center gap-2 px-3 py-2 text-sm">
                {r.kind === 'block' ? (
                  <Ban className="size-4 shrink-0 text-danger" aria-label="Blocked" />
                ) : (
                  <CheckCircle2 className="size-4 shrink-0 text-success" aria-label="Trusted" />
                )}
                <span className="min-w-0 flex-1 truncate">{r.pattern}</span>
                {canManage && (
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`Remove ${r.pattern}`}
                    onClick={() => del.mutate(r.id)}
                  >
                    <Trash2 />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">
            No rules yet. “Report spam” and “Not spam” in your inbox add them too.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function Suppressions({ canManage }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['email', workspace.id, 'suppressions'],
    queryFn: () => api.get(`/w/${workspace.id}/email/suppressions`),
  });
  const remove = useMutation({
    mutationFn: (address) =>
      api.post(`/w/${workspace.id}/email/suppressions`, { address, remove: true }),
    onSuccess: () => {
      toast.success('Removed. We’ll send to this address again.');
      qc.invalidateQueries({ queryKey: ['email', workspace.id, 'suppressions'] });
    },
  });
  const REASON = { bounce: 'Bounced', complaint: 'Marked as spam', manual: 'Added by you' };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Addresses we won’t email</CardTitle>
        <CardDescription>
          Addresses that bounced or reported you as spam. Sending to them again hurts your domain’s
          reputation.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!q.data ? (
          <Skeleton className="h-16" />
        ) : !q.data.suppressions.length ? (
          <p className="text-sm text-muted-foreground">None. Great!</p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {q.data.suppressions.map((s) => (
              <li
                key={s.address}
                className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2 text-sm"
              >
                <span className="min-w-0 flex-1 truncate">{s.address}</span>
                <Badge variant={s.reason === 'complaint' ? 'danger' : 'secondary'}>
                  {REASON[s.reason]}
                </Badge>
                <span className="text-xs text-muted-foreground">{formatDate(s.at)}</span>
                {canManage && s.reason !== 'complaint' && (
                  <Button size="sm" variant="ghost" onClick={() => remove.mutate(s.address)}>
                    Remove
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export default function EmailSettings() {
  const { workspace } = useWorkspace();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const q = useQuery({
    queryKey: ['email', workspace.id, 'overview'],
    queryFn: () => api.get(`/w/${workspace.id}/email`),
  });
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Email settings"
        description="Addresses, signatures, auto-replies, forwarding, spam rules and sending health."
      />
      <EmailTabs />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !q.data ? (
        <Skeleton className="h-96" />
      ) : (
        <div className="space-y-6">
          {q.data.demo && (
            <Alert variant="info" title="Demo Mode">
              Emails aren’t really sent or received. Everything else works, so you can try it end to
              end.
            </Alert>
          )}
          {q.data.domains
            .filter((d) => d.option && d.option !== 'mailbox')
            .map((d) => (
              <Card key={d.id}>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <ShieldCheck className="size-5 text-primary" aria-hidden /> Addresses on{' '}
                    {d.domain}
                  </CardTitle>
                  <CardDescription>
                    Shared addresses appear for the whole team (and in the unified inbox). Personal
                    ones are private to their owner.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <AddressList domain={d} addresses={q.data.addresses} canManage={canManage} />
                </CardContent>
              </Card>
            ))}
          {q.data.domains
            .filter((d) => d.option === 'mailbox')
            .map((d) => (
              <ConnectedMailboxes
                key={d.id}
                d={d}
                addresses={q.data.addresses.filter((a) => a.domainId === d.id)}
                provider={q.data.mailboxProviders?.find((p) => p.key === d.mailboxProvider)}
                title={`Connected mailboxes on ${d.domain}`}
              />
            ))}
          {!q.data.domains.some((d) => d.option) && (
            <Alert variant="info" title="No Business Inbox domain yet">
              Set up a domain with the Business Inbox or forwarding option to create addresses.
            </Alert>
          )}
          <Deliverability />
          <SendAs domains={q.data.domains} canManage={canManage} />
          <Rules canManage={canManage} />
          <Suppressions canManage={canManage} />
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Send className="size-3.5" aria-hidden /> Business email is for one-to-one email. For
            newsletters and promotions, use Campaigns.
          </p>
        </div>
      )}
    </div>
  );
}
