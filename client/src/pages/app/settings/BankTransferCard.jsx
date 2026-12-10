import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Landmark, Plus, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Alert, Badge, Skeleton } from '@/components/ui/misc';

const EMPTY = { bankName: '', accountNumber: '', accountName: '' };

/** Bank transfer for orders and booking deposits (D-114). */
export default function BankTransferCard({ canManage }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['transfer-settings', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/payments/transfer`),
  });
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (q.data && !form) setForm(q.data.settings);
  }, [q.data, form]);
  if (q.isLoading || !form) return <Skeleton className="h-64 rounded-xl" />;
  const { gateways, demo, counts } = q.data;
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setAcct = (i, patch) =>
    set({ accounts: form.accounts.map((a, j) => (j === i ? { ...a, ...patch } : a)) });
  const save = async (patch = {}) => {
    setBusy(true);
    setError(null);
    const next = { ...form, ...patch };
    try {
      const r = await api.put(`/w/${workspace.id}/payments/transfer`, {
        enabled: next.enabled,
        accounts: next.accounts.filter((a) => a.bankName || a.accountNumber || a.accountName),
        instructions: next.instructions,
        automatic: next.automatic,
        expireHours: Number(next.expireHours) || 24,
        aiCheck: next.aiCheck,
      });
      setForm(r.settings);
      qc.setQueryData(['transfer-settings', workspace.id], r);
      toast.success('Bank transfer settings saved');
    } catch (err) {
      setError(err.message);
      if (patch.enabled !== undefined) set({ enabled: !patch.enabled });
    } finally {
      setBusy(false);
    }
  };
  const autoOptions = [
    ['off', 'Off: customers pay into my own account'],
    [
      'paystack',
      `Paystack${gateways.includes('paystack') ? '' : demo ? ' (demo)' : ' (connect it above first)'}`,
    ],
    [
      'flutterwave',
      `Flutterwave${gateways.includes('flutterwave') ? '' : demo ? ' (demo)' : ' (connect it above first)'}`,
    ],
  ];
  return (
    <Card>
      <CardHeader className="flex-row items-start gap-3 space-y-0">
        <Landmark className="mt-0.5 size-5 shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <CardTitle className="flex flex-wrap items-center gap-2">
            Bank transfer
            {q.data.available ? (
              <Badge variant="success">On</Badge>
            ) : (
              <Badge variant="secondary">Off</Badge>
            )}
            {counts.claimed > 0 && (
              <Link to={wsPath(workspace, 'orders/transfers')}>
                <Badge variant="warning">{counts.claimed} to confirm</Badge>
              </Link>
            )}
          </CardTitle>
          <CardDescription>
            Let customers pay orders and booking deposits by bank transfer. They tell us when
            they’ve paid (with a receipt if they have one), we check the receipt, and you confirm
            once you see the money.
          </CardDescription>
        </div>
        <Switch
          label="Accept bank transfers"
          checked={Boolean(form.enabled)}
          disabled={!canManage || busy}
          onChange={(v) => {
            set({ enabled: v });
            save({ enabled: v });
          }}
        />
      </CardHeader>
      <CardContent className="space-y-4">
        {error && <Alert variant="danger" title={error} />}
        <fieldset className="min-w-0 space-y-3" disabled={!canManage}>
          <legend className="mb-1 text-sm font-medium">Your bank accounts (up to 3)</legend>
          {form.accounts.map((a, i) => (
            <div
              key={i}
              className="grid min-w-0 gap-3 rounded-lg border border-border p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.3fr)_auto] sm:items-end"
            >
              <Field label="Bank">
                {(x) => (
                  <Input
                    {...x}
                    value={a.bankName}
                    placeholder="GTBank"
                    onChange={(e) => setAcct(i, { bankName: e.target.value })}
                  />
                )}
              </Field>
              <Field label="Account number">
                {(x) => (
                  <Input
                    {...x}
                    inputMode="numeric"
                    value={a.accountNumber}
                    placeholder="0123456789"
                    onChange={(e) => setAcct(i, { accountNumber: e.target.value })}
                  />
                )}
              </Field>
              <Field label="Account name">
                {(x) => (
                  <Input
                    {...x}
                    value={a.accountName}
                    placeholder={workspace.name}
                    onChange={(e) => setAcct(i, { accountName: e.target.value })}
                  />
                )}
              </Field>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Remove account ${i + 1}`}
                onClick={() => set({ accounts: form.accounts.filter((_, j) => j !== i) })}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
          ))}
          {form.accounts.length < 3 && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => set({ accounts: [...form.accounts, { ...EMPTY }] })}
            >
              <Plus className="size-4" /> Add a bank account
            </Button>
          )}
          <Field
            label="Instructions for customers"
            optional
            hint="Shown under your account details, e.g. “We confirm transfers within 30 minutes, 8am–8pm.”"
          >
            {(x) => (
              <Textarea
                {...x}
                rows={2}
                maxLength={600}
                value={form.instructions}
                onChange={(e) => set({ instructions: e.target.value })}
              />
            )}
          </Field>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <Field
              label="One-time account number per payment"
              hint="Paystack or Flutterwave gives each payment its own account number and confirms it automatically: no receipts to check. Paystack must enable Pay with Transfer on your account first."
            >
              {(x) => (
                <Select
                  {...x}
                  value={form.automatic}
                  onChange={(e) => set({ automatic: e.target.value })}
                >
                  {autoOptions.map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Unpaid requests expire after (hours)">
              {(x) => (
                <Input
                  {...x}
                  type="number"
                  min={1}
                  max={168}
                  value={form.expireHours}
                  onChange={(e) => set({ expireHours: e.target.value })}
                />
              )}
            </Field>
          </div>
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm font-medium">Read receipts with AI</p>
              <p className="text-sm text-muted-foreground">
                Checks the amount, your account number, the date and the reference on each receipt
                (uses your AI messages). Duplicate receipts are always caught.
              </p>
            </div>
            <Switch
              label="Read receipts with AI"
              checked={Boolean(form.aiCheck)}
              onChange={(v) => set({ aiCheck: v })}
            />
          </div>
        </fieldset>
        {canManage && (
          <Button onClick={() => save()} loading={busy}>
            Save bank transfer settings
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
