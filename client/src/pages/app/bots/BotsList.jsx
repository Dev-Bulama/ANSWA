import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, BookOpen, HelpCircle, Loader2, MessageCircleQuestion, Plus } from 'lucide-react';
import { api } from '@/lib/api';
import { useForm } from '@/hooks/useForm';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Alert, Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Dialog } from '@/components/ui/dialog';

function NewBotDialog({ open, onClose }) {
  const { workspace } = useWorkspace();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const form = useForm(
    { name: `${workspace.name} Assistant` },
    (v) => api.post(`/w/${workspace.id}/bots`, v),
    {
      onSuccess: (r) => {
        qc.invalidateQueries({ queryKey: ['bots', workspace.id] });
        navigate(wsPath(workspace, `bots/${r.bot.id}`));
      },
    },
  );
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="New AI assistant"
      description="Give it a name your customers will see. You’ll teach it about your business next."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="new-bot" loading={form.submitting}>
            Create assistant
          </Button>
        </>
      }
    >
      <form id="new-bot" onSubmit={form.onSubmit} className="space-y-4" noValidate>
        {form.formError && (
          <Alert
            variant={form.formError.code === 'PLAN_LIMIT' ? 'warning' : 'danger'}
            title={form.formError.message}
          />
        )}
        <Field label="Assistant name" error={form.errors.name}>
          {(a) => <Input {...a} {...form.bind('name')} autoFocus />}
        </Field>
      </form>
    </Dialog>
  );
}

export default function BotsList() {
  const { workspace } = useWorkspace();
  const [open, setOpen] = useState(false);
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['bots', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/bots`),
  });
  const bots = data?.bots ?? [];
  return (
    <div>
      <PageHeader
        title="Bots & Training"
        description="Your AI assistants and everything they know about your business."
        actions={
          canManage &&
          bots.length > 0 && (
            <Button onClick={() => setOpen(true)}>
              <Plus /> New assistant
            </Button>
          )
        }
      />
      {error ? (
        <ErrorState error={error} onRetry={refetch} />
      ) : isLoading ? (
        <div className="grid gap-4 md:grid-cols-2">
          {[1, 2].map((i) => (
            <Skeleton key={i} className="h-44 rounded-xl" />
          ))}
        </div>
      ) : bots.length === 0 ? (
        <EmptyState
          icon={Bot}
          title="Create your first AI assistant"
          description="It learns your website, documents and FAQs, then answers customers on every channel, 24/7."
          action={
            canManage ? (
              <Button onClick={() => setOpen(true)}>
                <Plus /> Create assistant
              </Button>
            ) : (
              <p className="text-sm text-muted-foreground">Ask an owner or admin to create one.</p>
            )
          }
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {bots.map((b) => (
            <Link key={b.id} to={wsPath(workspace, `bots/${b.id}`)} className="group">
              <Card className="h-full p-5 transition group-hover:border-primary/40 group-hover:shadow-md">
                <div className="flex items-start gap-3">
                  <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                    <Bot className="size-5" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="truncate font-semibold">{b.name}</h2>
                      <Badge
                        variant={b.status === 'active' ? 'success' : 'secondary'}
                        className="capitalize"
                      >
                        {b.status}
                      </Badge>
                      {b.processing > 0 && (
                        <Badge>
                          <Loader2 className="size-3 animate-spin" /> Learning
                        </Badge>
                      )}
                    </div>
                    <p className="mt-0.5 truncate text-sm text-muted-foreground">{b.model}</p>
                  </div>
                </div>
                <dl className="mt-5 grid grid-cols-3 gap-3 text-center">
                  <div className="rounded-lg bg-muted/60 p-2.5">
                    <dt className="flex items-center justify-center gap-1 text-xs text-muted-foreground">
                      <BookOpen className="size-3" />
                      Sources
                    </dt>
                    <dd className="mt-1 text-lg font-semibold">{b.sources}</dd>
                  </div>
                  <div className="rounded-lg bg-muted/60 p-2.5">
                    <dt className="flex items-center justify-center gap-1 text-xs text-muted-foreground">
                      <HelpCircle className="size-3" />
                      Q&amp;A
                    </dt>
                    <dd className="mt-1 text-lg font-semibold">{b.qaPairs}</dd>
                  </div>
                  <div className="rounded-lg bg-muted/60 p-2.5">
                    <dt className="flex items-center justify-center gap-1 text-xs text-muted-foreground">
                      <MessageCircleQuestion className="size-3" />
                      Unanswered
                    </dt>
                    <dd
                      className={`mt-1 text-lg font-semibold ${b.unanswered ? 'text-warning' : ''}`}
                    >
                      {b.unanswered}
                    </dd>
                  </div>
                </dl>
              </Card>
            </Link>
          ))}
        </div>
      )}
      {data?.limit != null && bots.length > 0 && (
        <p className="mt-4 text-sm text-muted-foreground">
          {bots.length} of {data.limit} assistants on your plan.
        </p>
      )}
      <NewBotDialog open={open} onClose={() => setOpen(false)} />
    </div>
  );
}
