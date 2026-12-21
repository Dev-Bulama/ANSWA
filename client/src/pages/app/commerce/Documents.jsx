import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FilePlus2, FileSignature, FileText } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate, formatMoney } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { EmptyState, ErrorState, PageHeader, Stat } from '@/components/ui/misc';
import { Table, TableSkeleton, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { CommerceTabs, DocStatus } from './common';

/** Quotes and invoices (D-179): list with what customers owe, then open one to edit and send. */
export default function Documents() {
  const { workspace } = useWorkspace();
  const navigate = useNavigate();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const params = new URLSearchParams();
  if (kind) params.set('kind', kind);
  if (status) params.set('status', status);
  if (q.trim()) params.set('q', q.trim());
  const query = useQuery({
    queryKey: ['documents', workspace.id, kind, status, q.trim()],
    queryFn: () => api.get(`/w/${workspace.id}/documents?${params}`),
  });
  const create = async (k) => {
    setBusy(true);
    try {
      const r = await api.post(`/w/${workspace.id}/documents`, { kind: k });
      navigate(wsPath(workspace, `orders/documents/${r.document.id}`));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  const stats = Object.entries(query.data?.stats ?? {});
  return (
    <div>
      <PageHeader
        title="Orders & Products"
        description="Quotes your customers sign online, and invoices they pay by card or bank transfer."
        actions={
          canManage && (
            <>
              <Button variant="outline" disabled={busy} onClick={() => create('quote')}>
                <FileSignature className="size-4" /> New quote
              </Button>
              <Button disabled={busy} onClick={() => create('invoice')}>
                <FilePlus2 className="size-4" /> New invoice
              </Button>
            </>
          )
        }
      />
      <CommerceTabs />
      {stats.map(([cur, s]) => (
        <div key={cur} className="mb-4 grid gap-3 sm:grid-cols-3">
          <Stat label={`Customers owe you (${cur})`} value={formatMoney(s.outstanding, cur)} />
          <Stat label="Overdue" value={formatMoney(s.overdue, cur)} />
          <Stat label="Paid" value={formatMoney(s.paid, cur)} />
        </div>
      ))}
      <div className="mb-3 flex flex-wrap gap-2">
        <Select
          aria-label="Type"
          value={kind}
          onChange={(e) => setKind(e.target.value)}
          className="w-36"
        >
          <option value="">All types</option>
          <option value="quote">Quotes</option>
          <option value="invoice">Invoices</option>
        </Select>
        <Select
          aria-label="Status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="w-40"
        >
          <option value="">Any status</option>
          <option value="unpaid">Unpaid</option>
          <option value="overdue">Overdue</option>
          <option value="draft">Draft</option>
          <option value="sent">Sent</option>
          <option value="viewed">Viewed</option>
          <option value="accepted">Accepted</option>
          <option value="declined">Declined</option>
          <option value="paid">Paid</option>
          <option value="void">Void</option>
        </Select>
        <Input
          aria-label="Search"
          placeholder="Search number, customer or title"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className="min-w-0 flex-1 sm:max-w-xs"
        />
      </div>
      {query.error ? (
        <ErrorState error={query.error} onRetry={query.refetch} />
      ) : (
        <Card className="overflow-hidden">
          {query.isLoading ? (
            <TableSkeleton cols={5} />
          ) : !query.data.documents.length ? (
            <EmptyState
              icon={FileText}
              title={kind || status || q ? 'Nothing matches' : 'No quotes or invoices yet'}
              description="Send a quote the customer signs online, then turn it into an invoice they can pay from the same link."
              className="border-0"
            />
          ) : (
            <Table>
              <THead>
                <TR>
                  <TH>Number</TH>
                  <TH>Customer</TH>
                  <TH className="hidden md:table-cell">Date</TH>
                  <TH className="text-right">Total</TH>
                  <TH>Status</TH>
                </TR>
              </THead>
              <TBody>
                {query.data.documents.map((d) => (
                  <TR key={d.id}>
                    <TD className="font-medium">
                      <Link
                        className="hover:underline"
                        to={wsPath(workspace, `orders/documents/${d.id}`)}
                      >
                        {d.number}
                      </Link>
                      {d.title && (
                        <p className="max-w-48 truncate text-xs text-muted-foreground">{d.title}</p>
                      )}
                    </TD>
                    <TD className="max-w-40 truncate">{d.customer.name || '—'}</TD>
                    <TD className="hidden md:table-cell">
                      {formatDate(d.issueDate)}
                      {d.kind === 'invoice' && d.dueDate && (
                        <p className="text-xs text-muted-foreground">Due {formatDate(d.dueDate)}</p>
                      )}
                    </TD>
                    <TD className="text-right tabular-nums">
                      {formatMoney(d.total, d.currency)}
                      {d.amountPaid > 0 && d.balance > 0 && (
                        <p className="text-xs text-muted-foreground">
                          {formatMoney(d.balance, d.currency)} left
                        </p>
                      )}
                    </TD>
                    <TD>
                      <DocStatus status={d.status} />
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
      )}
      {canManage && <InvoicingSettings />}
    </div>
  );
}

/** Default terms for new documents and automatic overdue reminders. */
function InvoicingSettings() {
  const { workspace } = useWorkspace();
  const q = useQuery({
    queryKey: ['invoicing-settings', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/invoicing/settings`),
  });
  const [terms, setTerms] = useState(null);
  const [busy, setBusy] = useState(false);
  if (!q.data) return null;
  const s = q.data.settings;
  const save = async (patch) => {
    setBusy(true);
    try {
      await api.put(`/w/${workspace.id}/invoicing/settings`, patch);
      await q.refetch();
      setTerms(null);
      toast.success('Saved');
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>Settings</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <Switch
          checked={s.reminders !== false}
          disabled={busy}
          onChange={(v) => save({ reminders: v })}
          label="Remind customers about overdue invoices (every 3 days, up to 3 times)"
        />
        <Field label="Default terms" optional hint="Added to every new quote and invoice.">
          {(p) => (
            <Textarea
              {...p}
              rows={3}
              value={terms ?? s.defaultTerms ?? ''}
              onChange={(e) => setTerms(e.target.value)}
            />
          )}
        </Field>
        {terms !== null && (
          <Button size="sm" disabled={busy} onClick={() => save({ defaultTerms: terms })}>
            Save terms
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
