// D-206: the business's own Growth Agent emails (Pro and up), previewed and approved before use.
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, Eye, Lock } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Badge, ErrorState, Skeleton } from '@/components/ui/misc';

const MODES = {
  ai: 'Let the AI write each email (no template)',
  template: 'Send my template as written (words like {first_name} filled in)',
  guide: 'Use my template, and let the AI personalise it for each business',
};
const STEP_LABEL = (n) => (n === 1 ? 'First email' : `Follow-up ${n - 1}`);
const errorToast = (e) => toast.error(Object.values(e.fields ?? {})[0] ?? e.message);

export default function EmailTemplates({ base, steps = 4 }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const key = ['growth-templates', workspace.id];
  const q = useQuery({ queryKey: key, queryFn: () => api.get(`${base}/templates`) });
  const [draft, setDraft] = useState(null);
  const [preview, setPreview] = useState(null);
  const focused = useRef({ step: '1', el: null });

  const saved = q.data;
  const form = draft ?? (saved ? { mode: saved.mode, steps: saved.steps } : null);
  const dirty = Boolean(draft);
  const after = (r) => {
    qc.setQueryData(key, r);
    qc.invalidateQueries({ queryKey: ['growth', workspace.id] });
    setDraft(null);
  };
  const save = useMutation({
    mutationFn: () => api.put(`${base}/templates`, form),
    onSuccess: (r) => {
      after(r);
      toast.success(
        r.needsReview ? 'Saved. Preview and approve it so the agent can use it.' : 'Saved',
      );
    },
    onError: errorToast,
  });
  const look = useMutation({
    mutationFn: () => api.post(`${base}/templates/preview`, form),
    onSuccess: setPreview,
    onError: errorToast,
  });
  const approve = useMutation({
    mutationFn: async () => {
      if (dirty) await api.put(`${base}/templates`, form);
      return api.post(`${base}/templates/approve`);
    },
    onSuccess: (r) => {
      after(r);
      setPreview(null);
      toast.success('Approved. The agent now writes with your template.');
    },
    onError: errorToast,
  });

  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!saved) return <Skeleton className="h-64 rounded-xl" />;

  if (!saved.allowed)
    return (
      <Card data-testid="templates-locked">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Lock className="size-4" /> Your own email templates <Badge>Pro</Badge>
          </CardTitle>
          <CardDescription>
            Write the emails the agent sends in your own words, preview them on real prospects and
            approve them before anything goes out. Part of the Pro plan and up
            {saved.plan ? ` (you're on ${saved.plan})` : ''}.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Link
            to={`/app/w/${workspace.id}/billing/plans`}
            className={buttonVariants({ size: 'sm' })}
          >
            See plans
          </Link>
        </CardContent>
      </Card>
    );

  const set = (patch) => setDraft({ ...form, ...patch });
  const setStep = (n, patch) =>
    set({ steps: { ...form.steps, [n]: { subject: '', body: '', ...form.steps[n], ...patch } } });
  const insert = (word) => {
    const n = focused.current.step;
    const el = focused.current.el;
    const body = form.steps[n]?.body ?? '';
    const at = el && el.selectionStart != null ? el.selectionStart : body.length;
    setStep(n, { body: `${body.slice(0, at)}{${word}}${body.slice(at)}` });
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.setSelectionRange(at + word.length + 2, at + word.length + 2);
    });
  };
  const on = form.mode !== 'ai';

  return (
    <div className="space-y-4">
      {saved.needsReview && !dirty && (
        <Alert variant="warning" title="Waiting for your review">
          The agent won't send new first emails until you preview this template and approve it.
        </Alert>
      )}
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            Your own email templates <Badge variant="secondary">Pro</Badge>
            {saved.mode !== 'ai' && !dirty && (
              <Badge variant={saved.reviewed ? 'success' : 'warning'}>
                {saved.reviewed ? 'Approved' : 'Needs review'}
              </Badge>
            )}
          </CardTitle>
          <CardDescription>
            Write what the agent sends, then preview it on a real prospect. Nothing written from a
            template goes out until you approve it, and every change needs a new approval.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Field label="How the agent writes">
            <Select value={form.mode} onChange={(e) => set({ mode: e.target.value })}>
              {Object.entries(MODES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
          {on && (
            <>
              <div className="space-y-1.5">
                <p className="text-sm font-medium">Words you can use (click to add)</p>
                <div className="flex flex-wrap gap-1.5">
                  {Object.entries(saved.variables).map(([k, hint]) => (
                    <button
                      key={k}
                      type="button"
                      title={hint}
                      onClick={() => insert(k)}
                      className="rounded-md border bg-muted/40 px-2 py-0.5 font-mono text-xs hover:bg-muted"
                    >
                      {`{${k}}`}
                    </button>
                  ))}
                </div>
              </div>
              {Array.from({ length: steps }, (_, i) => String(i + 1)).map((n) => (
                <fieldset key={n} className="min-w-0 space-y-2 rounded-lg border p-3">
                  <legend className="px-1 text-sm font-medium">{STEP_LABEL(Number(n))}</legend>
                  {n === '1' ? (
                    <Field label="Subject">
                      <Input
                        value={form.steps[n]?.subject ?? ''}
                        maxLength={200}
                        placeholder="A quick idea for {business}"
                        onChange={(e) => setStep(n, { subject: e.target.value })}
                      />
                    </Field>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      Follow-ups reply in the same thread (“Re: …”). Leave empty and the agent
                      writes this one itself.
                    </p>
                  )}
                  <Field
                    label="Email"
                    hint={
                      n === '1'
                        ? 'Your link is added at the end if you leave {link} out.'
                        : undefined
                    }
                  >
                    <Textarea
                      rows={n === '1' ? 8 : 5}
                      maxLength={5000}
                      value={form.steps[n]?.body ?? ''}
                      placeholder={
                        n === '1'
                          ? '{greeting}\n\nI came across {business} in {city}…\n\nSee how it works: {link}\n\n{sender}'
                          : '{greeting}\n\nJust following up on my note…'
                      }
                      onFocus={(e) => (focused.current = { step: n, el: e.target })}
                      onChange={(e) => setStep(n, { body: e.target.value })}
                    />
                  </Field>
                </fieldset>
              ))}
            </>
          )}
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => save.mutate()} loading={save.isPending} disabled={!dirty}>
              Save
            </Button>
            {on && (
              <Button variant="outline" onClick={() => look.mutate()} loading={look.isPending}>
                <Eye className="size-4" /> Preview and approve
              </Button>
            )}
            {dirty && (
              <Button variant="ghost" onClick={() => setDraft(null)}>
                Discard changes
              </Button>
            )}
          </div>
          {saved.reviewed && saved.reviewedAt && !dirty && on && (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <CheckCircle2 className="size-3.5 text-success" /> Approved{' '}
              {new Date(saved.reviewedAt).toLocaleString()}
            </p>
          )}
        </CardContent>
      </Card>
      {preview && (
        <Dialog
          open
          size="lg"
          onClose={() => setPreview(null)}
          title="What the agent will send"
          description={
            preview.prospect.sample
              ? 'Shown for an example business. Real prospects get their own details.'
              : `Shown for ${preview.prospect.name}${preview.prospect.city ? `, ${preview.prospect.city}` : ''}, one of your prospects.`
          }
          footer={
            <>
              <Button variant="ghost" onClick={() => setPreview(null)}>
                Keep editing
              </Button>
              <Button onClick={() => approve.mutate()} loading={approve.isPending}>
                <CheckCircle2 className="size-4" /> Approve and use
              </Button>
            </>
          }
        >
          <div className="space-y-3" data-testid="template-preview">
            {preview.emails.map((m) => (
              <div key={m.step} className="min-w-0 rounded-lg border p-3">
                <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">{STEP_LABEL(m.step)}</span>
                  <Badge variant={m.fromTemplate ? 'secondary' : 'outline'}>
                    {m.fromTemplate ? 'Your template' : 'Written by the agent'}
                  </Badge>
                </div>
                <p className="text-sm font-medium break-words">{m.subject}</p>
                <p className="mt-1 text-sm whitespace-pre-wrap break-words">{m.body}</p>
              </div>
            ))}
          </div>
        </Dialog>
      )}
    </div>
  );
}
