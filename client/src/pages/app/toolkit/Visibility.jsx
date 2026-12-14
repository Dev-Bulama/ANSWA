import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Sparkles, X } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Alert, Badge, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Score, ToolkitTabs } from './common';

function CheckForm({ defaults, status, onStarted }) {
  const { workspace } = useWorkspace();
  const [form, setForm] = useState(defaults);
  const [errors, setErrors] = useState({});
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const run = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/toolkit/visibility`, form),
    onSuccess: (r) => onStarted(r.check),
    onError: (e) => setErrors(e.fields ?? { business: e.message }),
  });
  return (
    <Card className="min-w-0 p-5">
      <h2 className="font-semibold">Does AI recommend you?</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        More customers ask ChatGPT-style assistants “what’s the best salon in Ikeja?”. We ask the
        same questions and show who gets named, and what to do about it.
      </p>
      <form
        className="mt-4 grid min-w-0 gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          run.mutate();
        }}
      >
        <Field label="Business name" error={errors.business}>
          {(p) => <Input {...p} value={form.business} onChange={set('business')} />}
        </Field>
        <Field
          label="What you are"
          hint="For example salon, pharmacy, hotel"
          error={errors.category}
        >
          {(p) => <Input {...p} value={form.category} onChange={set('category')} />}
        </Field>
        <Field label="City or area" error={errors.city}>
          {(p) => (
            <Input {...p} placeholder="Ikeja, Lagos" value={form.city} onChange={set('city')} />
          )}
        </Field>
        <Field label="Website" optional error={errors.website}>
          {(p) => (
            <Input
              {...p}
              inputMode="url"
              placeholder="yourbusiness.com"
              value={form.website}
              onChange={set('website')}
            />
          )}
        </Field>
        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
          <Button
            type="submit"
            loading={run.isPending}
            disabled={!status.left || !form.business.trim() || !form.city.trim()}
          >
            <Sparkles className="size-4" /> Run the check
          </Button>
          <span className="text-sm text-muted-foreground">
            {status.left} of {status.monthlyChecks} checks left this month
          </span>
        </div>
      </form>
    </Card>
  );
}

function Result({ check }) {
  const { workspace } = useWorkspace();
  if (check.status === 'failed')
    return <Alert variant="danger" title="The check didn’t finish" children={check.error} />;
  if (check.status !== 'done')
    return (
      <Card className="p-5" aria-live="polite">
        <p className="font-medium">Asking the AI about {check.business}…</p>
        <p className="mt-1 text-sm text-muted-foreground">This usually takes under a minute.</p>
        <Skeleton className="mt-4 h-24" />
      </Card>
    );
  const named = check.questions.filter((q) => q.mentioned).length;
  return (
    <div className="grid min-w-0 gap-4">
      {check.demo && (
        <Alert title="Sample answers">
          AI isn’t set up for this workspace yet, so these answers are simulated. Add an AI key to
          run the real check.
        </Alert>
      )}
      <Card className="flex min-w-0 flex-col items-center gap-4 p-5 sm:flex-row">
        <Score value={check.score} label="AI visibility" size="lg" />
        <div className="min-w-0 text-center sm:text-left">
          <p className="text-lg font-semibold">
            {named === 0
              ? `AI assistants don’t mention ${check.business} yet`
              : `Named in ${named} of ${check.questions.length} answers`}
          </p>
          <p className="text-sm text-muted-foreground">
            {check.category} in {check.city} ·{' '}
            {new Date(check.finishedAt ?? check.createdAt).toLocaleDateString()}
          </p>
        </div>
      </Card>

      <Card className="min-w-0 p-5">
        <h3 className="font-semibold">What the AI said</h3>
        <ul className="mt-3 divide-y">
          {check.questions.map((q) => (
            <li key={q.q} className="min-w-0 py-3">
              <p className="flex items-start gap-2 font-medium">
                {q.mentioned ? (
                  <Check className="mt-0.5 size-4 shrink-0 text-success" aria-label="Named" />
                ) : (
                  <X className="mt-0.5 size-4 shrink-0 text-danger" aria-label="Not named" />
                )}
                <span className="min-w-0">“{q.q}”</span>
              </p>
              <p className="mt-1 pl-6 text-sm break-words text-muted-foreground">
                {q.names.length ? q.names.join(' · ') : 'No businesses named'}
                {q.mentioned ? ` (you are #${q.position})` : ''}
              </p>
            </li>
          ))}
        </ul>
      </Card>

      {check.competitors.length > 0 && (
        <Card className="min-w-0 p-5">
          <h3 className="font-semibold">Named instead of you</h3>
          <div className="mt-3 flex flex-wrap gap-2">
            {check.competitors.map((c) => (
              <Badge key={c.name} variant="outline">
                {c.name} · {c.count}×
              </Badge>
            ))}
          </div>
        </Card>
      )}

      <Card className="min-w-0 p-5">
        <h3 className="font-semibold">How to get recommended</h3>
        <ol className="mt-3 grid gap-3">
          {check.fixes.map((f, i) => (
            <li key={f.key} className="flex min-w-0 gap-3">
              <span className="grid size-6 shrink-0 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
                {i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-medium">{f.title}</p>
                <p className="text-sm text-muted-foreground">{f.why}</p>
              </div>
              {f.cta && (
                <Link
                  to={wsPath(workspace, f.cta.to)}
                  className={buttonVariants({
                    variant: 'outline',
                    size: 'sm',
                    className: 'shrink-0',
                  })}
                >
                  {f.cta.label}
                </Link>
              )}
            </li>
          ))}
        </ol>
      </Card>
    </div>
  );
}

export default function Visibility() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [selected, setSelected] = useState(null);
  const q = useQuery({
    queryKey: ['visibility', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/toolkit/visibility`),
  });
  const current = selected ?? q.data?.checks[0]?.id ?? null;
  const detail = useQuery({
    queryKey: ['visibility', workspace.id, current],
    queryFn: () => api.get(`/w/${workspace.id}/toolkit/visibility/${current}`),
    enabled: Boolean(current),
    refetchInterval: (query) =>
      ['pending', 'running'].includes(query.state.data?.check.status) ? 2500 : false,
  });
  const check = detail.data?.check;
  useEffect(() => {
    if (check?.status === 'done')
      qc.invalidateQueries({ queryKey: ['visibility', workspace.id], exact: true });
  }, [check?.status, qc, workspace.id]);
  const d = q.data;
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="AI search visibility"
        description="See whether AI assistants recommend your business when customers ask, and how to get named."
      />
      <ToolkitTabs />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !d ? (
        <Skeleton className="h-48" />
      ) : (
        <div className="grid min-w-0 gap-4">
          {d.status.enabled ? (
            <CheckForm
              defaults={d.defaults}
              status={d.status}
              onStarted={(c) => {
                setSelected(c.id);
                qc.invalidateQueries({ queryKey: ['visibility', workspace.id], exact: true });
              }}
            />
          ) : (
            <Alert title="AI visibility checks are turned off on this platform." />
          )}
          {check && <Result check={check} />}
          {d.checks.length > 1 && (
            <Card className="min-w-0 p-5">
              <h3 className="font-semibold">Earlier checks</h3>
              <ul className="mt-2 divide-y">
                {d.checks.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => setSelected(c.id)}
                      className="flex w-full min-w-0 items-center justify-between gap-3 py-2 text-left text-sm"
                    >
                      <span className="min-w-0 truncate">
                        {c.business} · {c.city} · {new Date(c.createdAt).toLocaleDateString()}
                      </span>
                      <span className="shrink-0 font-semibold tabular-nums">{c.score ?? '…'}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
