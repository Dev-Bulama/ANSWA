import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Send } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/form';
import { Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { ReviewTabs, SOURCES } from './common';

const STATUS = {
  scheduled: ['secondary', 'Scheduled'],
  sent: ['default', 'Sent'],
  opened: ['warning', 'Opened'],
  clicked: ['success', 'Clicked'],
  skipped: ['secondary', 'Skipped'],
  failed: ['danger', 'Failed'],
};
const FROM = { order: 'After an order', booking: 'After an appointment', manual: 'Sent by you' };

function AskDialog({ onClose, workspace }) {
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState([]);
  // Customers who aren't in Contacts yet (D-193).
  const [people, setPeople] = useState([]);
  const [draft, setDraft] = useState({ name: '', contact: '' });
  const list = useQuery({
    queryKey: ['contacts-pick', workspace.id, q],
    queryFn: () =>
      api.get(`/w/${workspace.id}/contacts?per=50${q ? `&q=${encodeURIComponent(q)}` : ''}`),
  });
  // Only people we can reach: chat visitors who never left a phone or email can't be asked.
  const all = list.data?.contacts ?? [];
  const reachable = all.filter((c) => c.phone || c.email);
  const hidden = all.length - reachable.length;
  const total = picked.length + people.length;
  const addPerson = () => {
    const v = draft.contact.trim();
    if (!v) return toast.error('Type their phone number or email.');
    const isEmail = v.includes('@');
    if (!isEmail && v.replace(/\D/g, '').length < 7)
      return toast.error('That doesn’t look like a phone number or an email.');
    setPeople([
      ...people,
      { name: draft.name.trim() || undefined, ...(isEmail ? { email: v } : { phone: v }) },
    ]);
    setDraft({ name: '', contact: '' });
  };
  const send = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/review-requests`, { contactIds: picked, people }),
    onSuccess: (r) => {
      toast.success(`Asked ${r.requested} customer${r.requested === 1 ? '' : 's'}`);
      qc.invalidateQueries({ queryKey: ['review-requests', workspace.id] });
      onClose();
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Ask for reviews"
      description="Send your review request to customers now, for example past clients."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => send.mutate()} loading={send.isPending} disabled={!total}>
            Send to {total}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="space-y-2">
          <p className="text-sm font-medium">Type a customer in</p>
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_auto]">
            <Input
              aria-label="Their name"
              placeholder="Name (optional)"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
            <Input
              aria-label="Their phone or email"
              placeholder="Phone or email"
              value={draft.contact}
              onChange={(e) => setDraft({ ...draft, contact: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addPerson();
                }
              }}
            />
            <Button variant="outline" onClick={addPerson}>
              Add
            </Button>
          </div>
          {people.length > 0 && (
            <ul className="space-y-1">
              {people.map((p, i) => (
                <li
                  key={`${p.phone ?? p.email}-${i}`}
                  className="flex items-center gap-2 rounded-md bg-muted px-3 py-1.5 text-sm"
                >
                  <span className="min-w-0 flex-1 truncate">
                    {p.name ? `${p.name} · ` : ''}
                    {p.phone ?? p.email}
                  </span>
                  <button
                    type="button"
                    className="shrink-0 text-xs text-muted-foreground hover:text-foreground"
                    onClick={() => setPeople(people.filter((_, j) => j !== i))}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-muted-foreground">They’re saved to your Contacts too.</p>
        </div>
        <div className="space-y-2">
          <p className="text-sm font-medium">Or pick from your contacts</p>
          <Input
            aria-label="Search contacts"
            placeholder="Search by name, phone or email"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {list.isLoading ? (
            <Skeleton className="h-24" />
          ) : !reachable.length ? (
            <p className="rounded-lg border border-dashed border-border px-3 py-4 text-sm text-muted-foreground">
              {q
                ? 'No contact with a phone or email matches that.'
                : 'No contacts with a phone number or email yet. Type a customer in above, or import your customer list in Contacts.'}
              {hidden > 0 &&
                ` ${hidden} chat visitor${hidden === 1 ? '' : 's'} without a phone or email can’t be asked.`}
            </p>
          ) : (
            <>
              <ul className="max-h-72 divide-y divide-border overflow-y-auto rounded-lg border border-border">
                {reachable.map((c) => (
                  <li key={c.id}>
                    <label className="flex items-center gap-3 px-3 py-2 text-sm">
                      <input
                        type="checkbox"
                        checked={picked.includes(c.id)}
                        onChange={(e) =>
                          setPicked(
                            e.target.checked ? [...picked, c.id] : picked.filter((x) => x !== c.id),
                          )
                        }
                      />
                      <span className="min-w-0 flex-1 truncate">
                        {c.name || c.phone || c.email}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {c.phone || c.email}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              {hidden > 0 && (
                <p className="text-xs text-muted-foreground">
                  {hidden} chat visitor{hidden === 1 ? '' : 's'} without a phone or email{' '}
                  {hidden === 1 ? 'is' : 'are'} hidden: they can’t be asked.
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}

export default function ReviewRequests() {
  const { workspace } = useWorkspace();
  const [asking, setAsking] = useState(false);
  const q = useQuery({
    queryKey: ['review-requests', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/review-requests`),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  return (
    <div>
      <PageHeader
        title="Reviews"
        description="Requests go out automatically after delivered orders and completed appointments."
        actions={
          <Button onClick={() => setAsking(true)}>
            <Send className="size-4" /> Ask customers now
          </Button>
        }
      />
      <ReviewTabs />
      {!q.data ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : !q.data.requests.length ? (
        <EmptyState
          icon={Send}
          title="No review requests yet"
          description="Turn on automatic requests in Settings and they’ll appear here."
        />
      ) : (
        <Card>
          <CardContent className="pt-2">
            <Table>
              <THead>
                <TR>
                  <TH>Customer</TH>
                  <TH>Status</TH>
                  <TH className="hidden md:table-cell">Why</TH>
                  <TH className="hidden sm:table-cell">When</TH>
                </TR>
              </THead>
              <TBody>
                {q.data.requests.map((r) => {
                  const [v, l] = STATUS[r.status] ?? ['secondary', r.status];
                  return (
                    <TR key={r.id}>
                      <TD className="max-w-48">
                        {r.contact ? (
                          <Link
                            to={wsPath(workspace, `contacts/${r.contact.id}`)}
                            className="block truncate font-medium hover:underline"
                          >
                            {r.contact.name || 'Customer'}
                          </Link>
                        ) : (
                          '—'
                        )}
                        {r.channel && (
                          <span className="text-xs text-muted-foreground">
                            by{' '}
                            {r.channel === 'sms'
                              ? 'SMS'
                              : r.channel === 'whatsapp'
                                ? 'WhatsApp'
                                : r.channel}
                          </span>
                        )}
                      </TD>
                      <TD>
                        <Badge variant={v}>{l}</Badge>
                        {r.clickedSite && (
                          <span className="mt-0.5 block text-xs text-muted-foreground">
                            to {SOURCES[r.clickedSite]}
                          </span>
                        )}
                        {r.detail && (
                          <span className="mt-0.5 block text-xs text-muted-foreground">
                            {r.detail}
                          </span>
                        )}
                      </TD>
                      <TD className="hidden text-sm md:table-cell">{FROM[r.source]}</TD>
                      <TD className="hidden text-sm text-muted-foreground sm:table-cell">
                        {formatDate(r.sentAt ?? r.sendAt, { time: true })}
                      </TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          </CardContent>
        </Card>
      )}
      {asking && <AskDialog workspace={workspace} onClose={() => setAsking(false)} />}
    </div>
  );
}
