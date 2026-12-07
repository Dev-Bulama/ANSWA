import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Globe, Plus, ShieldCheck } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/form';
import { Alert, Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Score, ToolkitTabs } from './common';

function AddSite({ onClose }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [url, setUrl] = useState(workspace.websiteUrl ?? '');
  const [error, setError] = useState(null);
  const add = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/toolkit/sites`, { url }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['toolkit', workspace.id] });
      nav(wsPath(workspace, `toolkit/sites/${r.site.id}`));
    },
    onError: (e) => setError(e.fields?.url ?? e.message),
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Add your website"
      description="We’ll check its SEO straight away. To monitor it and run security checks, you’ll prove you own it in the next step."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => add.mutate()} loading={add.isPending} disabled={!url.trim()}>
            Add website
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <Field label="Website address" error={error} hint="For example yourbusiness.com">
          {(p) => (
            <Input
              {...p}
              autoFocus
              inputMode="url"
              placeholder="yourbusiness.com"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          )}
        </Field>
      </form>
    </Dialog>
  );
}

export default function Toolkit() {
  const { workspace } = useWorkspace();
  const [adding, setAdding] = useState(false);
  const q = useQuery({
    queryKey: ['toolkit', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/toolkit`),
  });
  const d = q.data;
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Website Toolkit"
        description="Find and fix SEO problems, know the moment your website goes down, and check it’s safe."
        actions={
          <Button onClick={() => setAdding(true)}>
            <Plus className="size-4" /> Add website
          </Button>
        }
      />
      <ToolkitTabs />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !d ? (
        <Skeleton className="h-48" />
      ) : (
        <>
          {d.openIncidents > 0 && (
            <Alert
              variant="danger"
              title={`${d.openIncidents} monitor${d.openIncidents > 1 ? 's are' : ' is'} down right now`}
              className="mb-4"
              action={
                <Link
                  className={buttonVariants({ variant: 'outline', size: 'sm' })}
                  to={wsPath(workspace, 'toolkit/incidents')}
                >
                  See incidents
                </Link>
              }
            />
          )}
          {!d.sites.length ? (
            <EmptyState
              icon={Globe}
              title="Add your website"
              description="Get an SEO score with fixes in plain English, uptime and SSL alerts, and a security check, all in one place."
              action={
                <Button onClick={() => setAdding(true)}>
                  <Plus className="size-4" /> Add website
                </Button>
              }
            />
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {d.sites.map((s) => (
                <Card key={s.id} className="min-w-0 p-5">
                  <Link
                    to={wsPath(workspace, `toolkit/sites/${s.id}`)}
                    className="flex min-w-0 items-center gap-3 rounded-md focus-visible:outline-2"
                  >
                    <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                      <Globe className="size-5" aria-hidden />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold">{s.domain}</p>
                      <p className="text-sm text-muted-foreground">
                        {s.verified ? (
                          <span className="inline-flex items-center gap-1 text-success">
                            <ShieldCheck className="size-4" aria-hidden /> Verified
                          </span>
                        ) : (
                          'Not verified yet'
                        )}
                      </p>
                    </div>
                  </Link>
                  <div className="mt-4 grid grid-cols-3 gap-2">
                    <Score value={s.seoScore} label="SEO" />
                    <Score value={s.securityScore} label="Security" />
                    <div className="flex flex-col items-center justify-center gap-1">
                      {s.monitors.total ? (
                        <Badge variant={s.monitors.down ? 'danger' : 'success'}>
                          {s.monitors.down ? `${s.monitors.down} down` : 'All up'}
                        </Badge>
                      ) : (
                        <Badge variant="secondary">No monitors</Badge>
                      )}
                      <span className="text-xs text-muted-foreground">Uptime</span>
                    </div>
                  </div>
                </Card>
              ))}
            </div>
          )}
          {d.limits.monitors != null && (
            <p className="mt-4 text-sm text-muted-foreground">
              {d.limits.monitorsUsed} of {d.limits.monitors} monitors used · checks as often as
              every {d.limits.minIntervalMin} min on your plan.
            </p>
          )}
        </>
      )}
      {adding && <AddSite onClose={() => setAdding(false)} />}
    </div>
  );
}
