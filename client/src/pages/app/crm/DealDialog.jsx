import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert } from '@/components/ui/misc';

/** Create or edit a deal. `initial` may carry title, contactId, conversationId, stageId. */
export function DealDialog({ open, onClose, initial = {}, deal, onSaved }) {
  const { workspace } = useWorkspace();
  const pipes = useQuery({
    queryKey: ['pipelines', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/pipelines`),
  });
  const firstStage = pipes.data?.pipelines[0]?.stages[0]?.id;
  const [v, setV] = useState({
    title: deal?.title ?? initial.title ?? '',
    value: deal ? String(deal.value / 100) : '',
    stageId: deal?.stageId ?? initial.stageId ?? '',
    expectedCloseAt: deal?.expectedCloseAt?.slice(0, 10) ?? '',
  });
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    setErrors({});
    setError(null);
    const body = {
      title: v.title,
      value: Math.round(Number(String(v.value).replace(/[^\d.]/g, '') || 0) * 100),
      stageId: v.stageId || firstStage,
      expectedCloseAt: v.expectedCloseAt || null,
    };
    try {
      const r = deal
        ? await api.patch(`/w/${workspace.id}/deals/${deal.id}`, body)
        : await api.post(`/w/${workspace.id}/deals`, {
            ...body,
            ...(initial.contactId ? { contactId: initial.contactId } : {}),
            ...(initial.conversationId ? { conversationId: initial.conversationId } : {}),
          });
      toast.success(deal ? 'Deal updated' : 'Deal created');
      onSaved?.(r.deal);
      onClose();
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) setError(err.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={deal ? 'Edit deal' : 'New deal'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="deal-form" loading={saving}>
            {deal ? 'Save' : 'Create deal'}
          </Button>
        </>
      }
    >
      <form id="deal-form" onSubmit={save} className="space-y-4" noValidate>
        {error && <Alert variant="danger" title={error} />}
        <Field label="What’s the deal?" error={errors.title}>
          {(a) => (
            <Input
              {...a}
              autoFocus
              value={v.title}
              onChange={(e) => setV({ ...v, title: e.target.value })}
              placeholder="Wedding catering, 200 guests"
            />
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={`Value (${workspace.currency})`} error={errors.value}>
            {(a) => (
              <Input
                {...a}
                inputMode="decimal"
                value={v.value}
                onChange={(e) => setV({ ...v, value: e.target.value })}
                placeholder="450000"
              />
            )}
          </Field>
          <Field label="Expected close" optional error={errors.expectedCloseAt}>
            {(a) => (
              <Input
                {...a}
                type="date"
                value={v.expectedCloseAt}
                onChange={(e) => setV({ ...v, expectedCloseAt: e.target.value })}
              />
            )}
          </Field>
        </div>
        <Field label="Stage" error={errors.stageId}>
          {(a) => (
            <Select
              {...a}
              value={v.stageId || firstStage || ''}
              onChange={(e) => setV({ ...v, stageId: e.target.value })}
            >
              {(pipes.data?.pipelines ?? []).map((p) => (
                <optgroup key={p.id} label={p.name}>
                  {p.stages.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
          )}
        </Field>
      </form>
    </Dialog>
  );
}
