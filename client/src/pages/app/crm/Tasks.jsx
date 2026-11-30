import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckSquare, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { cn, formatDate } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/form';
import { EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { CrmTabs } from './CrmTabs';

function groupOf(t) {
  if (t.completedAt) return 'Done';
  if (!t.dueAt) return 'No due date';
  const d = new Date(t.dueAt);
  const end = new Date();
  end.setHours(23, 59, 59, 999);
  if (d < new Date()) return 'Overdue';
  if (d <= end) return 'Today';
  return 'Upcoming';
}

export default function Tasks() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const canWrite = ['owner', 'admin', 'agent'].includes(workspace.role);
  const [tab, setTab] = useState('open');
  const [v, setV] = useState({ title: '', dueAt: '' });
  const status = tab === 'done' ? 'done' : 'open';
  const key = ['tasks', workspace.id, tab];
  const q = useQuery({
    queryKey: key,
    queryFn: () =>
      api.get(`/w/${workspace.id}/tasks?status=${status}${tab === 'mine' ? '&mine=1' : ''}`),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['tasks', workspace.id] });
  const act = async (fn, msg) => {
    try {
      await fn();
      refresh();
      if (msg) toast.success(msg);
    } catch (err) {
      toast.error(err.message);
    }
  };
  const groups = ['Overdue', 'Today', 'Upcoming', 'No due date', 'Done'];
  const tasks = q.data?.tasks ?? [];

  return (
    <div>
      <PageHeader
        title="Contacts & Leads"
        description="Follow-ups and reminders for your team. Reminders arrive as notifications (and by email or push if you choose)."
      />
      <CrmTabs />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'open', label: 'Open' },
          { value: 'mine', label: 'Mine' },
          { value: 'done', label: 'Done' },
        ]}
      />
      {canWrite && tab !== 'done' && (
        <form
          className="mb-5 flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (!v.title.trim()) return;
            act(
              () =>
                api.post(`/w/${workspace.id}/tasks`, {
                  title: v.title.trim(),
                  ...(v.dueAt
                    ? {
                        dueAt: new Date(v.dueAt).toISOString(),
                        remindAt: new Date(v.dueAt).toISOString(),
                      }
                    : {}),
                }),
              'Task added',
            ).then(() => setV({ title: '', dueAt: '' }));
          }}
        >
          <Input
            aria-label="New task"
            placeholder="Add a task, e.g. “Call Mrs Okafor about the wedding order”"
            value={v.title}
            onChange={(e) => setV({ ...v, title: e.target.value })}
            className="flex-1"
          />
          <Input
            aria-label="Due date and reminder"
            type="datetime-local"
            value={v.dueAt}
            onChange={(e) => setV({ ...v, dueAt: e.target.value })}
            className="sm:w-56"
          />
          <Button type="submit" disabled={!v.title.trim()}>
            Add task
          </Button>
        </form>
      )}
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : q.isLoading ? (
        <Skeleton className="h-48" />
      ) : !tasks.length ? (
        <EmptyState
          icon={CheckSquare}
          title={tab === 'done' ? 'Nothing done yet' : 'No open tasks'}
          description="Add follow-ups here, or from a contact or conversation."
        />
      ) : (
        <div className="space-y-6">
          {groups.map((g) => {
            const list = tasks.filter((t) => groupOf(t) === g);
            if (!list.length) return null;
            return (
              <section key={g}>
                <h2
                  className={cn(
                    'mb-2 text-xs font-semibold uppercase tracking-wide',
                    g === 'Overdue' ? 'text-danger' : 'text-muted-foreground',
                  )}
                >
                  {g} · {list.length}
                </h2>
                <Card className="divide-y divide-border">
                  {list.map((t) => (
                    <div key={t.id} className="flex items-start gap-3 px-4 py-3">
                      <input
                        type="checkbox"
                        className="mt-1 size-4 accent-[var(--color-primary)]"
                        checked={Boolean(t.completedAt)}
                        disabled={!canWrite}
                        aria-label={`Mark “${t.title}” ${t.completedAt ? 'not done' : 'done'}`}
                        onChange={(e) =>
                          act(
                            () =>
                              api.patch(`/w/${workspace.id}/tasks/${t.id}`, {
                                completed: e.target.checked,
                              }),
                            e.target.checked ? 'Done!' : null,
                          )
                        }
                      />
                      <div className="min-w-0 flex-1">
                        <p
                          className={cn(
                            'text-sm',
                            t.completedAt && 'text-muted-foreground line-through',
                          )}
                        >
                          {t.title}
                        </p>
                        <p className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                          {t.dueAt && (
                            <span className={cn(t.overdue && 'text-danger')}>
                              Due {formatDate(t.dueAt, { time: true })}
                            </span>
                          )}
                          {t.contact && (
                            <Link
                              to={wsPath(workspace, `contacts/${t.contact.id}`)}
                              className="hover:text-foreground"
                            >
                              {t.contact.name || 'Contact'}
                            </Link>
                          )}
                          {t.deal && <span>Deal: {t.deal.title}</span>}
                          {t.assignee && <span>{t.assignee.name}</span>}
                        </p>
                      </div>
                      {canWrite && (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Delete ${t.title}`}
                          onClick={() =>
                            act(() => api.del(`/w/${workspace.id}/tasks/${t.id}`), 'Task deleted')
                          }
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      )}
                    </div>
                  ))}
                </Card>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
