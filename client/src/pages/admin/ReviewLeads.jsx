import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ExternalLink, Mail, Phone, Search, Star } from 'lucide-react';
import { api } from '@/lib/api';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Dialog } from '@/components/ui/dialog';
import { Alert, Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';

const errorToast = (e) => toast.error(Object.values(e.fields ?? {})[0] ?? e.message);
const LINK = '{{link}}';

/** Admin → Review leads (D-187): low-rated businesses on Google and an email offering help. */
export default function AdminReviewLeads() {
  const qc = useQueryClient();
  const [status, setStatus] = useState('new');
  const [query, setQuery] = useState('');
  const [maxRating, setMaxRating] = useState('3.9');
  const [minReviews, setMinReviews] = useState('5');
  const [open, setOpen] = useState(null);
  const key = ['admin-review-leads', status];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/admin/growth/review-leads${status ? `?status=${status}` : ''}`),
    refetchInterval: (query) =>
      query.state.data?.leads?.some((l) => l.emailStatus === 'checking') ? 4000 : false,
  });
  const search = useMutation({
    mutationFn: () =>
      api.post('/admin/growth/review-leads/search', {
        query,
        maxRating: Number(maxRating),
        minReviews: Number(minReviews),
      }),
    onSuccess: (r) => {
      toast.success(
        `${r.leads.length} of ${r.scanned} businesses found have a low rating${r.demo ? ' (demo data: add a Places key to search Google)' : ''}.`,
      );
      setStatus('new');
      qc.invalidateQueries({ queryKey: ['admin-review-leads'] });
    },
    onError: errorToast,
  });
  const act = useMutation({
    mutationFn: ({ id, action }) => api.post(`/admin/growth/review-leads/${id}/${action}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-review-leads'] }),
    onError: errorToast,
  });
  const sender = q.data?.sender;
  return (
    <div>
      <PageHeader
        title="Review leads"
        description="Businesses on Google with a low rating and unhappy reviews: their public contacts, and an email offering help with their reviews."
      />
      {sender && !sender.ready && (
        <Alert variant="warning" title="Emails can't be sent yet" className="mb-4">
          {sender.missing.join('. ')}. Emails go out from the house workspace&apos;s Growth Agent (
          <Link className="underline" to="/app/admin/growth">
            Growth Agent
          </Link>
          ).
        </Alert>
      )}
      <Card className="mb-4">
        <CardContent className="pt-5">
          <form
            className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem_8rem_auto] sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              search.mutate();
            }}
          >
            <Field label="Find businesses" hint="A kind of business and a place">
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="restaurants in Ikeja"
                required
                minLength={3}
              />
            </Field>
            <Field label="Rating up to">
              <Select value={maxRating} onChange={(e) => setMaxRating(e.target.value)}>
                {['2.5', '3', '3.5', '3.9', '4.2'].map((r) => (
                  <option key={r} value={r}>
                    {r}★
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Min. reviews">
              <Input
                type="number"
                min={0}
                value={minReviews}
                onChange={(e) => setMinReviews(e.target.value)}
              />
            </Field>
            <Button type="submit" loading={search.isPending}>
              <Search className="size-4" /> Search Google
            </Button>
          </form>
          <p className="mt-2 text-xs text-muted-foreground">
            Each search is one Google Places request (up to 20 businesses). Emails are only the ones
            a business publishes on its own website.
          </p>
        </CardContent>
      </Card>
      <div className="mb-3 flex flex-wrap gap-2" data-tour="tabs">
        {[
          ['new', 'To contact'],
          ['emailed', 'Emailed'],
          ['skipped', 'Skipped'],
          ['', 'All'],
        ].map(([v, label]) => (
          <Button
            key={v || 'all'}
            size="sm"
            variant={status === v ? 'default' : 'outline'}
            onClick={() => setStatus(v)}
          >
            {label}
          </Button>
        ))}
      </div>
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !q.data ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : !q.data.leads.length ? (
        <EmptyState
          icon={Star}
          title="No businesses here yet"
          description="Search Google above, for example “hotels in Abuja” or “dentists in Lekki”."
        />
      ) : (
        <div className="space-y-3">
          {q.data.leads.map((l) => (
            <LeadCard
              key={l.id}
              lead={l}
              onEmail={() => setOpen(l)}
              onAction={(action) => act.mutate({ id: l.id, action })}
              busy={act.isPending}
            />
          ))}
        </div>
      )}
      {open && (
        <EmailDialog
          lead={open}
          canSend={sender?.ready}
          onClose={() => setOpen(null)}
          onSent={() => {
            setOpen(null);
            qc.invalidateQueries({ queryKey: ['admin-review-leads'] });
          }}
        />
      )}
    </div>
  );
}

function LeadCard({ lead: l, onEmail, onAction, busy }) {
  return (
    <Card className="min-w-0">
      <CardContent className="space-y-2 pt-5">
        <div className="flex flex-wrap items-start gap-2">
          <div className="min-w-0 flex-1">
            <p className="font-medium">
              {l.name}{' '}
              {l.demo && (
                <Badge variant="outline" className="ml-1">
                  Demo
                </Badge>
              )}
            </p>
            <p className="truncate text-sm text-muted-foreground">{l.address}</p>
          </div>
          <Badge variant={l.rating < 3 ? 'danger' : 'warning'} className="shrink-0">
            {l.rating?.toFixed(1)}★ · {l.total} reviews
          </Badge>
          {l.status !== 'new' && (
            <Badge variant="outline" className="shrink-0">
              {l.status === 'emailed' ? 'Emailed' : 'Skipped'}
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {l.website && (
            <a
              className="inline-flex min-w-0 items-center gap-1 text-primary underline"
              href={l.website}
              target="_blank"
              rel="noreferrer noopener"
            >
              <ExternalLink className="size-3.5 shrink-0" />
              <span className="truncate">{l.website.replace(/^https?:\/\//, '')}</span>
            </a>
          )}
          {l.phone && (
            <a
              className="inline-flex items-center gap-1"
              href={`tel:${l.phone.replace(/\s/g, '')}`}
            >
              <Phone className="size-3.5" /> {l.phone}
            </a>
          )}
          <span className="inline-flex min-w-0 items-center gap-1">
            <Mail className="size-3.5 shrink-0" />
            <span className="truncate">
              {l.email ??
                (l.emailStatus === 'checking'
                  ? 'Looking on their website…'
                  : l.website
                    ? 'No email on their website'
                    : 'No website')}
            </span>
          </span>
          {l.mapsUrl && (
            <a className="underline" href={l.mapsUrl} target="_blank" rel="noreferrer noopener">
              Google Maps
            </a>
          )}
        </div>
        {l.badReviews.length > 0 && (
          <ul className="space-y-1 rounded-lg bg-muted/50 p-2 text-sm">
            {l.badReviews.slice(0, 3).map((r, i) => (
              <li key={i} className="line-clamp-2">
                <span className="font-medium">{r.rating}★</span> “{r.body}”
              </li>
            ))}
          </ul>
        )}
        {l.lastError && <p className="text-sm text-danger">Last try: {l.lastError}</p>}
        {l.status !== 'emailed' && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={onEmail}>
              <Mail className="size-4" /> Email them
            </Button>
            {l.website && l.emailStatus !== 'checking' && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => onAction('find-email')}
              >
                Look for email again
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => onAction(l.status === 'skipped' ? 'restore' : 'skip')}
            >
              {l.status === 'skipped' ? 'Move back' : 'Skip'}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function EmailDialog({ lead, canSend, onClose, onSent }) {
  const [email, setEmail] = useState(lead.email ?? '');
  const [mail, setMail] = useState(null);
  const draft = useQuery({
    queryKey: ['review-lead-draft', lead.id],
    queryFn: async () => {
      const d = await api.get(`/admin/growth/review-leads/${lead.id}/draft`);
      setMail((m) => m ?? { subject: d.subject, body: d.body });
      return d;
    },
    staleTime: Infinity,
  });
  const send = useMutation({
    mutationFn: () =>
      api.post(`/admin/growth/review-leads/${lead.id}/send`, { ...mail, email: email || null }),
    onSuccess: () => {
      toast.success(`Email sent to ${lead.name}. Replies arrive in the house workspace's email.`);
      onSent();
    },
    onError: errorToast,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={`Email ${lead.name}`}
      description="Sent from your Growth Agent's address with a tracked link and an unsubscribe line. The agent follows up a few times unless they reply."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={send.isPending}
            disabled={!mail || !email || !canSend}
            onClick={() => send.mutate()}
          >
            Send email
          </Button>
        </>
      }
    >
      {!mail ? (
        draft.error ? (
          <ErrorState error={draft.error} onRetry={draft.refetch} />
        ) : (
          <Skeleton className="h-48" />
        )
      ) : (
        <div className="space-y-3">
          <Field
            label="To"
            hint={lead.email ? 'Found on their website' : 'Add their email address'}
          >
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="Subject">
            <Input
              value={mail.subject}
              onChange={(e) => setMail({ ...mail, subject: e.target.value })}
            />
          </Field>
          <Field
            label="Message"
            hint={`${LINK} becomes the link to try it. ${draft.data?.aiWritten ? 'Written by AI from their reviews: check it before sending.' : ''}`}
          >
            <Textarea
              rows={12}
              value={mail.body}
              onChange={(e) => setMail({ ...mail, body: e.target.value })}
            />
          </Field>
        </div>
      )}
    </Dialog>
  );
}
