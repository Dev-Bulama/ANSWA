import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { cn, timeAgo } from '@/lib/utils';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Button } from '@/components/ui/button';
import { Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { useGroup } from './Settings';

const STATUS = {
  open: ['Needs reply', 'warning'],
  waiting: ['Waiting on customer', 'default'],
  solved: ['Solved', 'success'],
};

function TicketPane({ id, onChanged }) {
  const qc = useQueryClient();
  const key = ['admin-ticket', id];
  const q = useQuery({ queryKey: key, queryFn: () => api.get(`/admin/support/tickets/${id}`) });
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async (payload) => {
    setBusy(true);
    try {
      const r = await api.post(`/admin/support/tickets/${id}/replies`, payload);
      qc.setQueryData(key, r);
      setBody('');
      onChanged();
      toast.success(payload.body ? 'Reply sent' : 'Status updated');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  if (q.isError) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (q.isLoading) return <Skeleton className="h-80" />;
  const t = q.data.ticket;
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>
          #{t.number} · {t.subject}
        </CardTitle>
        <CardDescription>
          {t.workspace?.name} · {t.user?.name} ({t.user?.email}) · {t.category}
          {t.priority === 'high' && ' · urgent'}
          {t.page && ` · from ${t.page}`}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {t.messages.map((m) => (
          <div
            key={m.id}
            className={cn(
              'rounded-lg border p-3',
              m.author === 'staff' ? 'border-primary/30 bg-primary/5' : '',
            )}
          >
            <p className="mb-1 text-xs text-muted-foreground">
              {m.author === 'staff' ? `Staff · ${m.name ?? ''}` : (m.name ?? 'Customer')} ·{' '}
              {timeAgo(m.createdAt)}
            </p>
            <p className="whitespace-pre-wrap break-words text-sm">{m.body}</p>
          </div>
        ))}
        <Textarea
          rows={4}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Write a reply. The customer gets it by email and in their dashboard."
          aria-label="Reply"
        />
      </CardContent>
      <CardFooter className="flex flex-wrap gap-2">
        <Button disabled={busy || !body.trim()} onClick={() => send({ body, status: 'waiting' })}>
          Reply
        </Button>
        <Button
          variant="outline"
          disabled={busy || !body.trim()}
          onClick={() => send({ body, status: 'solved' })}
        >
          Reply and mark solved
        </Button>
        {t.status !== 'solved' ? (
          <Button variant="ghost" disabled={busy} onClick={() => send({ status: 'solved' })}>
            Mark solved
          </Button>
        ) : (
          <Button variant="ghost" disabled={busy} onClick={() => send({ status: 'open' })}>
            Reopen
          </Button>
        )}
      </CardFooter>
    </Card>
  );
}

function TicketsTab() {
  const [status, setStatus] = useState('');
  const [open, setOpen] = useState(null);
  const q = useQuery({
    queryKey: ['admin-tickets', status],
    queryFn: () => api.get(`/admin/support/tickets${status ? `?status=${status}` : ''}`),
  });
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <Card className="min-w-0">
        <CardHeader className="flex-row items-center gap-3">
          <CardTitle className="min-w-0 flex-1">Tickets</CardTitle>
          <Select
            className="w-auto shrink-0"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            aria-label="Filter by status"
          >
            <option value="">All</option>
            <option value="open">Needs reply</option>
            <option value="waiting">Waiting on customer</option>
            <option value="solved">Solved</option>
          </Select>
        </CardHeader>
        <CardContent>
          {q.isError ? (
            <ErrorState error={q.error} onRetry={q.refetch} />
          ) : q.isLoading ? (
            <Skeleton className="h-40" />
          ) : !q.data.tickets.length ? (
            <EmptyState title="No tickets" description="Customers open tickets from Help." />
          ) : (
            <ul className="divide-y">
              {q.data.tickets.map((t) => (
                <li key={t.id}>
                  <button
                    type="button"
                    onClick={() => setOpen(t.id)}
                    className={cn(
                      'flex w-full items-center gap-3 px-2 py-3 text-left hover:bg-muted/40',
                      open === t.id && 'bg-muted/60',
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">
                        #{t.number} · {t.subject}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {t.workspace?.name} · {timeAgo(t.lastReplyAt ?? t.createdAt)}
                      </span>
                    </span>
                    {t.priority === 'high' && (
                      <Badge variant="danger" className="shrink-0">
                        Urgent
                      </Badge>
                    )}
                    <Badge variant={STATUS[t.status][1]} className="shrink-0">
                      {STATUS[t.status][0]}
                    </Badge>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      {open ? (
        <TicketPane key={open} id={open} onChanged={() => q.refetch()} />
      ) : (
        <EmptyState title="Pick a ticket" description="Replies are emailed to the customer." />
      )}
    </div>
  );
}

function HelpTab({ settings }) {
  const initial = useMemo(
    () => ({ videos: {}, supportEmail: '', ticketsEnabled: true, ...(settings.help ?? {}) }),
    [settings.help],
  );
  const g = useGroup('help', initial);
  const articles = useQuery({
    queryKey: ['admin-help-articles'],
    queryFn: () => api.get('/admin/help/articles'),
  });
  return (
    <Card>
      <form onSubmit={g.save}>
        <CardHeader>
          <CardTitle>Help & guides</CardTitle>
          <CardDescription>
            Add a short screen recording to any guide (YouTube, Vimeo or a direct .mp4 link). It
            plays at the top of the guide in the dashboard and on the public /guide pages.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <span className="text-sm font-medium">Let customers open support tickets</span>
            <Switch
              checked={g.values.ticketsEnabled !== false}
              onChange={(v) => g.setPath('ticketsEnabled', v)}
              label="Support tickets"
            />
          </div>
          <Field
            label="Support email"
            optional
            hint="New tickets are emailed here. Empty: they go to every platform staff member."
            error={g.errors.supportEmail}
          >
            {(a) => <Input {...a} type="email" {...g.bind('supportEmail')} />}
          </Field>
          <div className="space-y-3">
            <p className="text-sm font-medium">Guide videos</p>
            {articles.isLoading ? (
              <Skeleton className="h-40" />
            ) : (
              articles.data?.articles
                .filter((a) => a.video)
                .map((a) => (
                  <Field
                    key={a.slug}
                    label={a.title}
                    optional
                    error={g.errors[`videos.${a.video}`]}
                  >
                    {(f) => (
                      <Input
                        {...f}
                        value={g.values.videos?.[a.video] ?? ''}
                        onChange={(e) => g.setPath(`videos.${a.video}`, e.target.value.trim())}
                        placeholder="https://www.youtube.com/watch?v=…"
                      />
                    )}
                  </Field>
                ))
            )}
          </div>
        </CardContent>
        <CardFooter>
          <Button type="submit" loading={g.saving}>
            Save
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

/** Admin → Support (Phase 11): tickets and guide videos. Domains & Hosting has its own page (D-116). */
export default function AdminSupport() {
  const [tab, setTab] = useState('tickets');
  const s = useQuery({ queryKey: ['admin-settings'], queryFn: () => api.get('/admin/settings') });
  return (
    <div>
      <PageHeader
        title="Support & help"
        description="Answer customer tickets and manage the guides."
      />
      <Tabs
        className="mb-6"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'tickets', label: 'Tickets' },
          { value: 'help', label: 'Guides & videos' },
        ]}
      />
      {tab === 'tickets' ? (
        <TicketsTab />
      ) : s.isError ? (
        <ErrorState error={s.error} onRetry={s.refetch} />
      ) : s.isLoading ? (
        <Skeleton className="h-96" />
      ) : (
        <HelpTab settings={s.data.settings} />
      )}
    </div>
  );
}
