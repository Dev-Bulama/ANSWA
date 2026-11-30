import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Plus, Tag, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Switch } from '@/components/ui/form';
import { EmptyState, ErrorState, PageHeader } from '@/components/ui/misc';
import { Table, TableSkeleton, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { CommerceTabs, toMinor } from './common';

export default function Coupons() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ['coupons', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/coupons`),
  });
  const toggle = async (c, active) => {
    await api.patch(`/w/${workspace.id}/coupons/${c.id}`, { active });
    qc.invalidateQueries({ queryKey: ['coupons', workspace.id] });
  };
  const remove = async (c) => {
    await api.del(`/w/${workspace.id}/coupons/${c.id}`);
    qc.invalidateQueries({ queryKey: ['coupons', workspace.id] });
    toast.success(`${c.code} deleted`);
  };
  return (
    <div>
      <PageHeader
        title="Orders & Products"
        description="Discount codes customers enter at checkout, or that you share in chat and campaigns."
        actions={
          canManage && (
            <Button onClick={() => setOpen(true)}>
              <Plus className="size-4" /> New code
            </Button>
          )
        }
      />
      <CommerceTabs />
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : (
        <Card className="overflow-hidden">
          {q.isLoading ? (
            <TableSkeleton cols={5} />
          ) : !q.data.coupons.length ? (
            <EmptyState
              icon={Tag}
              title="No discount codes yet"
              description="Create a code like WELCOME10 for 10% off a first order, or FREEDEL for free delivery."
              className="border-0"
            />
          ) : (
            <Table>
              <THead>
                <TR>
                  <TH>Code</TH>
                  <TH>Discount</TH>
                  <TH className="hidden sm:table-cell">Used</TH>
                  <TH className="hidden md:table-cell">Expires</TH>
                  <TH>Active</TH>
                  <TH />
                </TR>
              </THead>
              <TBody>
                {q.data.coupons.map((c) => (
                  <TR key={c.id}>
                    <TD className="font-mono font-medium">{c.code}</TD>
                    <TD>{c.label}</TD>
                    <TD className="hidden sm:table-cell">
                      {c.used}
                      {c.maxUses ? ` / ${c.maxUses}` : ''}
                    </TD>
                    <TD className="hidden md:table-cell">
                      {c.expiresAt ? formatDate(c.expiresAt) : 'Never'}
                    </TD>
                    <TD>
                      <Switch
                        label={`${c.code} active`}
                        checked={c.active}
                        disabled={!canManage}
                        onChange={(on) => toggle(c, on)}
                      />
                    </TD>
                    <TD className="text-right">
                      {canManage && (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Delete ${c.code}`}
                          onClick={() => remove(c)}
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      )}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
      )}
      {open && <CouponDialog onClose={() => setOpen(false)} />}
    </div>
  );
}

function CouponDialog({ onClose }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [v, setV] = useState({
    code: '',
    type: 'percent',
    value: '10',
    minOrder: '',
    maxUses: '',
    expiresAt: '',
  });
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      await api.post(`/w/${workspace.id}/coupons`, {
        code: v.code,
        type: v.type,
        value: v.type === 'percent' ? Number(v.value) : v.type === 'fixed' ? toMinor(v.value) : 0,
        minOrder: v.minOrder ? toMinor(v.minOrder) : 0,
        maxUses: v.maxUses ? Number(v.maxUses) : null,
        expiresAt: v.expiresAt ? new Date(`${v.expiresAt}T23:59:59`).toISOString() : null,
      });
      qc.invalidateQueries({ queryKey: ['coupons', workspace.id] });
      toast.success('Discount code created');
      onClose();
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };
  const set = (k) => (e) => setV((s) => ({ ...s, [k]: e.target.value }));
  return (
    <Dialog
      open
      onClose={onClose}
      title="New discount code"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} loading={saving} disabled={!v.code}>
            Create
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Code" error={errors.code} className="sm:col-span-2">
          {(a) => (
            <Input
              {...a}
              value={v.code}
              onChange={(e) =>
                setV((s) => ({ ...s, code: e.target.value.toUpperCase().replace(/\s/g, '') }))
              }
              placeholder="WELCOME10"
              autoFocus
            />
          )}
        </Field>
        <Field label="Type">
          {(a) => (
            <Select {...a} value={v.type} onChange={set('type')}>
              <option value="percent">Percentage off</option>
              <option value="fixed">Amount off</option>
              <option value="free_delivery">Free delivery</option>
            </Select>
          )}
        </Field>
        {v.type !== 'free_delivery' && (
          <Field
            label={v.type === 'percent' ? 'Percent' : `Amount (${workspace.currency ?? 'NGN'})`}
            error={errors.value}
          >
            {(a) => <Input {...a} inputMode="decimal" value={v.value} onChange={set('value')} />}
          </Field>
        )}
        <Field label="Minimum order" optional>
          {(a) => (
            <Input {...a} inputMode="decimal" value={v.minOrder} onChange={set('minOrder')} />
          )}
        </Field>
        <Field label="Use limit" optional>
          {(a) => (
            <Input
              {...a}
              inputMode="numeric"
              value={v.maxUses}
              onChange={set('maxUses')}
              placeholder="Unlimited"
            />
          )}
        </Field>
        <Field label="Expires" optional>
          {(a) => <Input {...a} type="date" value={v.expiresAt} onChange={set('expiresAt')} />}
        </Field>
      </div>
    </Dialog>
  );
}
