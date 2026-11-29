import { useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, EyeOff, MessageCircleQuestion, Reply } from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { useForm } from '@/hooks/useForm';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Textarea, Input } from '@/components/ui/form';
import { Badge, EmptyState } from '@/components/ui/misc';
import { Dialog } from '@/components/ui/dialog';
import { Tabs } from '@/components/ui/tabs';
import { TableSkeleton } from '@/components/ui/table';

function AnswerDialog({ base, item, onClose }) {
  const qc = useQueryClient();
  const form = useForm(
    { question: item.question, answer: '' },
    (v) => api.post(`${base}/unanswered/${item.id}/answer`, v),
    {
      successMessage: 'Added to your knowledge. Your assistant will answer this next time.',
      onSuccess: () => {
        qc.invalidateQueries({ queryKey: ['unanswered'] });
        qc.invalidateQueries({ queryKey: ['bot'] });
        onClose();
      },
    },
  );
  return (
    <Dialog
      open
      onClose={onClose}
      title="Add the answer"
      description="This becomes a Q&A pair your assistant uses right away."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="ans-form" loading={form.submitting}>
            Add to knowledge
          </Button>
        </>
      }
    >
      <form id="ans-form" onSubmit={form.onSubmit} className="space-y-4" noValidate>
        <Field label="Question" error={form.errors.question}>
          {(a) => <Input {...a} {...form.bind('question')} />}
        </Field>
        <Field label="Answer" error={form.errors.answer}>
          {(a) => <Textarea {...a} {...form.bind('answer')} rows={5} autoFocus />}
        </Field>
      </form>
    </Dialog>
  );
}

export default function Unanswered() {
  const { workspace } = useWorkspace();
  const { bot } = useOutletContext();
  const base = `/w/${workspace.id}/bots/${bot.id}`;
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const qc = useQueryClient();
  const [status, setStatus] = useState('open');
  const [answering, setAnswering] = useState(null);
  const { data, isLoading } = useQuery({
    queryKey: ['unanswered', workspace.id, bot.id, status],
    queryFn: () => api.get(`${base}/unanswered?status=${status}`),
  });
  const counts = data?.counts ?? {};
  const setQStatus = async (item, s) => {
    await api.patch(`${base}/unanswered/${item.id}`, { status: s });
    toast.success(s === 'ignored' ? 'Ignored' : 'Moved back to open');
    qc.invalidateQueries({ queryKey: ['unanswered'] });
    qc.invalidateQueries({ queryKey: ['bot'] });
  };
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Questions your assistant couldn’t answer confidently. Add the answer once and it will know
        it from then on.
      </p>
      <Tabs
        value={status}
        onChange={setStatus}
        tabs={[
          { value: 'open', label: 'Needs an answer', count: counts.open ?? 0 },
          { value: 'answered', label: 'Answered', count: counts.answered ?? 0 },
          { value: 'ignored', label: 'Ignored', count: counts.ignored ?? 0 },
        ]}
      />
      <Card>
        {isLoading ? (
          <TableSkeleton rows={4} cols={2} />
        ) : (data?.questions ?? []).length === 0 ? (
          <div className="p-4">
            <EmptyState
              icon={status === 'open' ? CheckCircle2 : MessageCircleQuestion}
              title={status === 'open' ? 'Nothing waiting' : 'Nothing here'}
              description={
                status === 'open'
                  ? 'Your assistant has answered everything it was asked so far.'
                  : undefined
              }
            />
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {data.questions.map((q) => (
              <li key={q.id} className="flex flex-col gap-2 px-4 py-4 sm:flex-row sm:items-start">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">“{q.question}”</p>
                  {q.answerGiven && (
                    <p className="mt-1 text-sm text-muted-foreground">
                      Answered with low confidence: {q.answerGiven}
                    </p>
                  )}
                  <p className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <Badge variant={q.timesAsked > 2 ? 'warning' : 'secondary'}>
                      Asked {q.timesAsked}×
                    </Badge>
                    <span className="capitalize">{q.channel}</span> · last {timeAgo(q.lastAskedAt)}
                    {q.confidence != null && <> · confidence {Math.round(q.confidence * 100)}%</>}
                  </p>
                </div>
                {canManage && status === 'open' && (
                  <div className="flex shrink-0 gap-1">
                    <Button size="sm" onClick={() => setAnswering(q)}>
                      <Reply /> Add answer
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setQStatus(q, 'ignored')}>
                      <EyeOff /> Ignore
                    </Button>
                  </div>
                )}
                {canManage && status === 'ignored' && (
                  <Button size="sm" variant="outline" onClick={() => setQStatus(q, 'open')}>
                    Reopen
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {answering && (
        <AnswerDialog base={base} item={answering} onClose={() => setAnswering(null)} />
      )}
    </div>
  );
}
