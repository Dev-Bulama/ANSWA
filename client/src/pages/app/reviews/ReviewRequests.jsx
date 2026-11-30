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
  const list = useQuery({
    queryKey: ['contacts-pick', workspace.id, q],
    queryFn: () =>
      api.get(`/w/${workspace.id}/contacts?per=20${q ? `&q=${encodeURIComponent(q)}` : ''}`),
  });
  const send = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/review-requests`, { contactIds: picked }),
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
          <Button onClick={() => send.mutate()} loading={send.isPending} disabled={!picked.length}>
            Send to {picked.length}
          </Button>
        </>
      }
    >
      <Input
        aria-label="Search contacts"
        placeholder="Search by name, phone or email"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <ul className="mt-3 max-h-72 divide-y divide-border overflow-y-auto rounded-lg border border-border">
        {list.data?.contacts.map((c) => (
          <li key={c.id}>
            <label className="flex items-center gap-3 px-3 py-2 text-sm">
              <input
                type="checkbox"
                checked={picked.includes(c.id)}
                onChange={(e) =>
                  setPicked(e.target.checked ? [...picked, c.id] : picked.filter((x) => x !== c.id))
                }
              />
              <span className="min-w-0 flex-1 truncate">{c.name || c.phone || c.email}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{c.phone || c.email}</span>
            </label>
          </li>
        ))}
      </ul>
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
