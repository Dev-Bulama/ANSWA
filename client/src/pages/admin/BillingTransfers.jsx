import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Landmark, Plus, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { TransferReview } from '@/components/TransferReview';

export const MANUAL_METHODS = {
  transfer: 'Bank transfer',
  cash: 'Cash',
  cheque: 'Cheque',
  pos: 'POS / card terminal',
  mobile_money: 'Mobile money',
  other: 'Other',
};

/** Admin → Billing → Bank transfers: the queue of invoice transfers to confirm, and the accounts. */
export function BankTransfers({ settings }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState('open');
  const q = useQuery({
    queryKey: ['admin-transfers', status],
    queryFn: () => api.get(`/admin/billing/transfers?status=${status}`),
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['admin-transfers'] });
    qc.invalidateQueries({ queryKey: ['admin-invoices'] });
  };
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Transfers to confirm</CardTitle>
          <CardDescription>
            Workspaces that paid an invoice into your bank account. Check your bank statement, then
            confirm: the invoice is marked paid and the plan or add-on applies straight away.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Tabs
            className="mb-4"
            value={status}
            onChange={setStatus}
            tabs={[
              { value: 'open', label: 'To confirm', count: q.data?.claimed || undefined },
              { value: 'awaiting', label: 'Waiting for payment' },
              { value: 'confirmed', label: 'Confirmed' },
              { value: 'rejected', label: 'Not received' },
              { value: 'all', label: 'All' },
            ]}
          />
          {q.error ? (
            <ErrorState error={q.error} onRetry={q.refetch} />
          ) : !q.data ? (
            <Skeleton className="h-40" />
          ) : !q.data.transfers.length ? (
            <EmptyState
              icon={Landmark}
              title="Nothing here"
              description="When a workspace pays an invoice by bank transfer it shows up here."
              className="border-0"
            />
          ) : (
            <div className="grid gap-4 lg:grid-cols-2">
              {q.data.transfers.map((t) => (
                <div key={t.id} className="min-w-0 rounded-lg border border-border p-4">
                  <TransferReview
                    transfer={t}
                    compact
                    onConfirm={async () => {
                      await api.post(`/admin/billing/transfers/${t.id}/confirm`);
                      toast.success(`${t.amountLabel} confirmed: invoice paid`);
                      refresh();
                    }}
                    onReject={async (reason) => {
                      await api.post(`/admin/billing/transfers/${t.id}/reject`, { reason });
                      toast.success('Marked as not received. The workspace owner has been told.');
                      refresh();
                    }}
                  />
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
      {settings ? (
        <PlatformAccounts initial={settings.billing.bankTransfer} />
      ) : (
        <Skeleton className="h-60" />
      )}
    </div>
  );
}

const EMPTY = { bankName: '', accountNumber: '', accountName: '', currency: 'NGN' };

function PlatformAccounts({ initial }) {
  const qc = useQueryClient();
  const [v, setV] = useState(initial);
  const [saving, setSaving] = useState(false);
  useEffect(() => setV(initial), [initial]);
  const set = (patch) => setV((x) => ({ ...x, ...patch }));
  const setAcct = (i, patch) =>
    set({ accounts: v.accounts.map((a, j) => (j === i ? { ...a, ...patch } : a)) });
  const save = async (e) => {
    e?.preventDefault();
    setSaving(true);
    try {
      await api.put('/admin/settings/billing', {
        bankTransfer: {
          enabled: v.enabled,
          accounts: v.accounts.filter((a) => a.bankName || a.accountNumber),
          instructions: v.instructions,
          claimGraceDays: Number(v.claimGraceDays) || 0,
        },
      });
      toast.success('Bank transfer settings saved');
      qc.invalidateQueries({ queryKey: ['admin-settings'] });
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Card>
      <CardHeader className="flex-row items-start gap-3 space-y-0">
        <div className="min-w-0 flex-1">
          <CardTitle>Your bank accounts</CardTitle>
          <CardDescription>
            Workspaces can pay invoices by transfer to these accounts (the account for the invoice’s
            currency is shown). Card payments keep working alongside.
          </CardDescription>
        </div>
        <Switch
          label="Accept bank transfers for invoices"
          checked={Boolean(v.enabled)}
          onChange={(x) => set({ enabled: x })}
        />
      </CardHeader>
      <CardContent>
        <form onSubmit={save} className="space-y-3">
          {v.accounts.map((a, i) => (
            <div
              key={i}
              className="grid min-w-0 gap-3 rounded-lg border border-border p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.3fr)_6rem_auto] sm:items-end"
            >
              <Field label="Bank">
                {(p) => (
                  <Input
                    {...p}
                    value={a.bankName}
                    onChange={(e) => setAcct(i, { bankName: e.target.value })}
                  />
                )}
              </Field>
              <Field label="Account number">
                {(p) => (
                  <Input
                    {...p}
                    value={a.accountNumber}
                    onChange={(e) => setAcct(i, { accountNumber: e.target.value })}
                  />
                )}
              </Field>
              <Field label="Account name">
                {(p) => (
                  <Input
                    {...p}
                    value={a.accountName}
                    onChange={(e) => setAcct(i, { accountName: e.target.value })}
                  />
                )}
              </Field>
              <Field label="Currency">
                {(p) => (
                  <Select
                    {...p}
                    value={a.currency ?? 'NGN'}
                    onChange={(e) => setAcct(i, { currency: e.target.value })}
                  >
                    <option value="NGN">NGN</option>
                    <option value="USD">USD</option>
                  </Select>
                )}
              </Field>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Remove account ${i + 1}`}
                onClick={() => set({ accounts: v.accounts.filter((_, j) => j !== i) })}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
          ))}
          {v.accounts.length < 4 && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => set({ accounts: [...v.accounts, { ...EMPTY }] })}
            >
              <Plus className="size-4" /> Add a bank account
            </Button>
          )}
          <Field
            label="Instructions"
            optional
            hint="Shown on the payment page under the account details."
          >
            {(p) => (
              <Textarea
                {...p}
                rows={2}
                maxLength={600}
                value={v.instructions}
                onChange={(e) => set({ instructions: e.target.value })}
              />
            )}
          </Field>
          <Field
            label="Extra days before downgrading while a transfer is being checked"
            hint="If a workspace says it paid, its plan isn’t downgraded at the end of the grace period until you’ve confirmed or rejected the transfer (up to this many days)."
          >
            {(p) => (
              <Input
                {...p}
                type="number"
                min={0}
                max={14}
                className="w-28"
                value={v.claimGraceDays}
                onChange={(e) => set({ claimGraceDays: e.target.value })}
              />
            )}
          </Field>
          <Button type="submit" loading={saving}>
            Save
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

/** Admin → Billing → Invoices → Record payment: money received outside the gateways. */
export function RecordPaymentDialog({ invoice, onClose }) {
  const qc = useQueryClient();
  const [method, setMethod] = useState('transfer');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [paidAt, setPaidAt] = useState(new Date().toISOString().slice(0, 10));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/admin/billing/invoices/${invoice.id}/record-payment`, {
        method,
        reference: reference.trim() || null,
        note: note.trim() || null,
        paidAt,
      });
      toast.success(`${invoice.number} marked paid (${MANUAL_METHODS[method]})`);
      qc.invalidateQueries({ queryKey: ['admin-invoices'] });
      qc.invalidateQueries({ queryKey: ['admin-transfers'] });
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Record a payment for ${invoice.number}`}
      description={`${invoice.totalLabel} from ${invoice.workspace?.name ?? 'this workspace'}. The invoice is marked paid and whatever it was for (plan, add-on, top-up) applies straight away.`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={busy}>
            Mark paid
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {error && <p className="text-sm text-danger">{error}</p>}
        <Field label="How they paid">
          {(p) => (
            <Select {...p} value={method} onChange={(e) => setMethod(e.target.value)}>
              {Object.entries(MANUAL_METHODS).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Reference" optional hint="Bank reference, receipt or cheque number.">
          {(p) => (
            <Input
              {...p}
              maxLength={90}
              value={reference}
              onChange={(e) => setReference(e.target.value)}
            />
          )}
        </Field>
        <Field label="Date received">
          {(p) => (
            <Input {...p} type="date" value={paidAt} onChange={(e) => setPaidAt(e.target.value)} />
          )}
        </Field>
        <Field label="Note" optional>
          {(p) => (
            <Textarea
              {...p}
              rows={2}
              maxLength={300}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          )}
        </Field>
      </div>
    </Dialog>
  );
}
