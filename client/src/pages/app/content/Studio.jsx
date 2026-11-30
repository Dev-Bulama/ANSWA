import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ImagePlus, Sparkles } from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Select, Textarea } from '@/components/ui/form';
import { Alert, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { ContentTabs, CreditsBadge, FORMAT_LABELS, STYLE_LABELS, useContentMeta } from './common';
import { cleanOverlay, ImageCard, OverlayFields } from './ImageCard';

const IDEAS = [
  'Jollof rice in a clay pot, steam rising, festive table',
  'A pair of handmade leather sandals on a wooden bench',
  'Bright salon chair with fresh flowers, morning light',
];

export default function Studio() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const meta = useContentMeta(workspace);
  const [f, setF] = useState({
    prompt: '',
    preset: 'social_post',
    style: 'photo',
    format: '1:1',
    n: 2,
    overlay: { position: 'bottom' },
  });
  const [results, setResults] = useState([]);
  const [error, setError] = useState(null);
  const gen = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/content/images`, { ...f, overlay: cleanOverlay(f.overlay) }),
    onSuccess: (r) => {
      setError(null);
      setResults((x) => [...r.items, ...x]);
      qc.invalidateQueries({ queryKey: ['content-meta', workspace.id] });
      qc.invalidateQueries({ queryKey: ['content-items', workspace.id] });
    },
    onError: (e) =>
      e.code === 'CONTENT_REFUSED' || e.code === 'PLAN_LIMIT' || e.code === 'NEEDS_OPENAI'
        ? setError(e)
        : toast.error(Object.values(e.fields ?? {})[0] ?? e.message),
  });
  const onNew = (items, replaces) =>
    setResults((x) =>
      replaces ? x.map((i) => (i.id === replaces ? items[0] : i)) : [...items, ...x],
    );
  if (meta.error) return <ErrorState error={meta.error} onRetry={meta.refetch} />;
  const m = meta.data;
  return (
    <div>
      <PageHeader
        title="Content Studio"
        description="Create on-brand images and posts for social media, flyers and ads."
        actions={<CreditsBadge credits={m?.credits} />}
      />
      <ContentTabs />
      {!m ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]">
          <Card className="min-w-0 self-start">
            <CardHeader>
              <CardTitle>Describe your image</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {m.imageSource === 'mock' && (
                <Alert title="Demo images">
                  Sample artwork while no image provider is connected.
                </Alert>
              )}
              <Field label="What should it show?">
                {(p) => (
                  <Textarea
                    {...p}
                    rows={4}
                    value={f.prompt}
                    onChange={(e) => setF({ ...f, prompt: e.target.value })}
                    placeholder={IDEAS[0]}
                  />
                )}
              </Field>
              <div className="flex flex-wrap gap-1.5">
                {IDEAS.map((i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => setF({ ...f, prompt: i })}
                    className="max-w-full truncate rounded-full border border-border px-2.5 py-1 text-xs text-muted-foreground hover:bg-muted"
                  >
                    {i}
                  </button>
                ))}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Type">
                  {(p) => (
                    <Select
                      {...p}
                      value={f.preset}
                      onChange={(e) => setF({ ...f, preset: e.target.value })}
                    >
                      {m.presets.map((x) => (
                        <option key={x.key} value={x.key}>
                          {x.label}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field label="Style">
                  {(p) => (
                    <Select
                      {...p}
                      value={f.style}
                      onChange={(e) => setF({ ...f, style: e.target.value })}
                    >
                      {m.styles.map((s) => (
                        <option key={s} value={s}>
                          {STYLE_LABELS[s] ?? s}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              </div>
              <fieldset className="min-w-0">
                <legend className="mb-1.5 text-sm font-medium">Size</legend>
                <div className="grid grid-cols-2 gap-2">
                  {m.formats.map((x) => (
                    <button
                      key={x}
                      type="button"
                      aria-pressed={f.format === x}
                      onClick={() => setF({ ...f, format: x })}
                      className={cn(
                        'rounded-lg border px-2 py-1.5 text-sm',
                        f.format === x ? 'border-primary bg-primary/5' : 'border-border',
                      )}
                    >
                      {FORMAT_LABELS[x]}
                    </button>
                  ))}
                </div>
              </fieldset>
              <details className="rounded-lg border border-border p-3">
                <summary className="cursor-pointer text-sm font-medium">
                  Add text to the image
                </summary>
                <div className="mt-3">
                  <OverlayFields
                    value={f.overlay}
                    onChange={(o) => setF({ ...f, overlay: o })}
                    fonts={m.fonts}
                  />
                </div>
              </details>
              <Field label="How many">
                {(p) => (
                  <Select
                    {...p}
                    value={f.n}
                    onChange={(e) => setF({ ...f, n: Number(e.target.value) })}
                  >
                    {[1, 2, 3, 4].map((n) => (
                      <option key={n} value={n}>
                        {n} image{n > 1 ? 's' : ''} ({n} credit{n > 1 ? 's' : ''})
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Button
                className="w-full"
                onClick={() => gen.mutate()}
                loading={gen.isPending}
                disabled={f.prompt.trim().length < 3}
              >
                <Sparkles className="size-4" /> Create images
              </Button>
              <p className="text-xs text-muted-foreground">
                Uses your{' '}
                <Link className="underline" to={wsPath(workspace, 'content/brand')}>
                  brand kit
                </Link>{' '}
                colours, font and logo. Prompts are checked against our content policy.
              </p>
            </CardContent>
          </Card>
          <div className="min-w-0">
            {error && (
              <Alert
                variant={error.code === 'CONTENT_REFUSED' ? 'danger' : 'warning'}
                className="mb-4"
                title={
                  error.code === 'CONTENT_REFUSED'
                    ? 'We can’t create that'
                    : error.code === 'PLAN_LIMIT'
                      ? 'Out of image credits'
                      : 'Connect an image provider'
                }
              >
                {error.message}
              </Alert>
            )}
            {gen.isPending && (
              <div className="mb-4 grid grid-cols-2 gap-3">
                {Array.from({ length: f.n }, (_, i) => (
                  <Skeleton key={i} className="aspect-square rounded-xl" />
                ))}
              </div>
            )}
            {!results.length && !gen.isPending ? (
              <EmptyState
                icon={ImagePlus}
                title="Your images appear here"
                description="Describe what you want, pick a size for where you’ll post it, and add a headline if you like."
              />
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {results.map((i) => (
                  <ImageCard key={i.id} item={i} workspace={workspace} meta={m} onNew={onNew} />
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
