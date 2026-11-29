import { useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, HelpCircle, Pencil, Plus, Search, Sparkles, Trash2, X } from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { useForm } from '@/hooks/useForm';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Textarea } from '@/components/ui/form';
import { Badge, EmptyState } from '@/components/ui/misc';
import { Dialog } from '@/components/ui/dialog';
import { Tabs } from '@/components/ui/tabs';
import { TableSkeleton } from '@/components/ui/table';

const ORIGIN = {
  manual: 'Added by you',
  suggested: 'AI suggestion',
  correction: 'Correction',
  unanswered: 'From unanswered',
};

function QaDialog({ base, pair, onClose }) {
  const qc = useQueryClient();
  const form = useForm(
    { question: pair?.question ?? '', answer: pair?.answer ?? '' },
    (v) =>
      pair?.id
        ? api.patch(`${base}/qa/${pair.id}`, {
            ...v,
            ...(pair.status === 'suggested' ? { status: 'active' } : {}),
          })
        : api.post(`${base}/qa`, v),
    {
      successMessage: pair?.id ? 'Saved' : 'Q&A added',
      onSuccess: () => {
        qc.invalidateQueries({ queryKey: ['qa'] });
        qc.invalidateQueries({ queryKey: ['bot'] });
        onClose();
      },
    },
  );
  return (
    <Dialog
      open
      onClose={onClose}
      title={
        pair?.id ? (pair.status === 'suggested' ? 'Review suggestion' : 'Edit Q&A') : 'Add Q&A'
      }
      description="Q&A answers are used before other sources when a customer asks something similar."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="qa-form" loading={form.submitting}>
            {pair?.status === 'suggested' ? 'Approve' : 'Save'}
          </Button>
        </>
      }
    >
      <form id="qa-form" onSubmit={form.onSubmit} className="space-y-4" noValidate>
        <Field label="Question" error={form.errors.question}>
          {(a) => (
            <Input
              {...a}
              {...form.bind('question')}
              placeholder="Do you deliver on Sundays?"
              autoFocus
            />
          )}
        </Field>
        <Field label="Answer" error={form.errors.answer}>
          {(a) => <Textarea {...a} {...form.bind('answer')} rows={5} />}
        </Field>
      </form>
    </Dialog>
  );
}

export default function Qa() {
  const { workspace } = useWorkspace();
  const { bot } = useOutletContext();
  const base = `/w/${workspace.id}/bots/${bot.id}`;
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const qc = useQueryClient();
  const [status, setStatus] = useState('active');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState(null);
  const [suggesting, setSuggesting] = useState(false);
  const { data, isLoading } = useQuery({
    queryKey: ['qa', workspace.id, bot.id, status, q],
    queryFn: () => api.get(`${base}/qa?status=${status}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
  });
  const counts = data?.counts ?? {};
  const update = async (pair, body, msg) => {
    try {
      await api.patch(`${base}/qa/${pair.id}`, body);
      toast.success(msg);
      qc.invalidateQueries({ queryKey: ['qa'] });
      qc.invalidateQueries({ queryKey: ['bot'] });
    } catch (e) {
      toast.error(e.message);
    }
  };
  const remove = async (pair) => {
    await api.del(`${base}/qa/${pair.id}`);
    toast.success('Deleted');
    qc.invalidateQueries({ queryKey: ['qa'] });
  };
  const suggest = async () => {
    setSuggesting(true);
    try {
      await api.post(`${base}/qa/suggest`);
      toast.success(
        'Writing FAQ suggestions from your knowledge… we’ll notify you when they’re ready.',
      );
      setStatus('suggested');
      setTimeout(() => qc.invalidateQueries({ queryKey: ['qa'] }), 2500);
    } catch (e) {
      toast.error(e.message);
    } finally {
      setSuggesting(false);
    }
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Tabs
          className="border-0"
          value={status}
          onChange={setStatus}
          tabs={[
            { value: 'active', label: 'Active', count: counts.active ?? 0 },
            { value: 'suggested', label: 'AI suggestions', count: counts.suggested ?? 0 },
            { value: 'dismissed', label: 'Dismissed', count: counts.dismissed ?? 0 },
          ]}
        />
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={suggest} loading={suggesting}>
              <Sparkles /> Suggest FAQs with AI
            </Button>
            <Button onClick={() => setEditing({})}>
              <Plus /> Add Q&amp;A
            </Button>
          </div>
        )}
      </div>
      <div className="relative sm:w-80">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search questions and answers"
          className="pl-9"
          aria-label="Search Q&A"
        />
      </div>
      <Card>
        {isLoading ? (
          <TableSkeleton rows={4} cols={2} />
        ) : (data?.pairs ?? []).length === 0 ? (
          <div className="p-4">
            <EmptyState
              icon={HelpCircle}
              title={status === 'suggested' ? 'No suggestions waiting' : 'No Q&A yet'}
              description={
                status === 'suggested'
                  ? 'Click “Suggest FAQs with AI” and we’ll draft questions customers are likely to ask, using what your assistant already knows.'
                  : 'Add the questions customers ask most, with the exact answer you want them to get.'
              }
            />
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {data.pairs.map((p) => (
              <li key={p.id} className="flex flex-col gap-2 px-4 py-4 sm:flex-row sm:items-start">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{p.question}</p>
                  <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">
                    {p.answer}
                  </p>
                  <p className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <Badge variant={p.origin === 'correction' ? 'warning' : 'secondary'}>
                      {ORIGIN[p.origin]}
                    </Badge>
                    {p.priority >= 3 && <Badge>High priority</Badge>}
                    updated {timeAgo(p.updatedAt)}
                  </p>
                </div>
                {canManage && (
                  <div className="flex shrink-0 gap-1">
                    {p.status === 'suggested' ? (
                      <>
                        <Button
                          size="sm"
                          onClick={() => update(p, { status: 'active' }, 'Added to your knowledge')}
                        >
                          <Check /> Approve
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setEditing(p)}>
                          <Pencil /> Edit
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => update(p, { status: 'dismissed' }, 'Dismissed')}
                        >
                          <X /> Dismiss
                        </Button>
                      </>
                    ) : (
                      <>
                        {p.status === 'dismissed' && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => update(p, { status: 'active' }, 'Restored')}
                          >
                            Restore
                          </Button>
                        )}
                        <Button
                          size="icon"
                          variant="ghost"
                          onClick={() => setEditing(p)}
                          aria-label="Edit"
                        >
                          <Pencil />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          onClick={() => remove(p)}
                          aria-label="Delete"
                        >
                          <Trash2 />
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {editing && (
        <QaDialog base={base} pair={editing.id ? editing : null} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}
