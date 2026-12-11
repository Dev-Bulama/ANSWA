import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ImagePlus, Sparkles, Upload, X } from 'lucide-react';
import { uploadRaw } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Select, Switch, Textarea } from '@/components/ui/form';
import { Alert, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import {
  ContentTabs,
  CreditsBadge,
  FORMAT_LABELS,
  STYLE_LABELS,
  runImageJob,
  useContentMeta,
} from './common';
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
    useLogo: false,
    contact: true,
  });
  // Reference images: { id, url, name, kind: 'product' | 'style' }.
  const [refs, setRefs] = useState([]);
  const addRef = useMutation({
    mutationFn: (file) => uploadRaw(`/w/${workspace.id}/content/references`, file),
    // The server pre-selects "Logo" for pictures that look like one (transparent or flat).
    onSuccess: (r) =>
      setRefs((x) => [...x, { ...r.file, kind: r.file.kind ?? 'product' }].slice(0, 4)),
    onError: (e) => toast.error(e.message),
  });
  const [results, setResults] = useState([]);
  const [error, setError] = useState(null);
  const gen = useMutation({
    mutationFn: () =>
      runImageJob(workspace, '/content/images', {
        ...f,
        contact: designed ? f.contact : undefined,
        overlay: cleanOverlay(f.overlay),
        references: refs.map((r) => ({ id: r.id, kind: r.kind })),
      }),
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
  const designed = Boolean(m?.presets?.find((p) => p.key === f.preset)?.designed);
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
              <fieldset className="min-w-0 space-y-2 rounded-lg border border-border p-3">
                <legend className="px-1 text-sm font-medium">
                  Your logo and photos (optional)
                </legend>
                <p className="text-xs text-muted-foreground">
                  Add your product photos or other pictures and the AI designs around them.
                </p>
                {m.brandKit?.logoUrl && (
                  <div className="flex items-center justify-between gap-3">
                    <span className="flex min-w-0 items-center gap-2 text-sm">
                      <img
                        src={m.brandKit.logoUrl}
                        alt=""
                        className="size-8 shrink-0 rounded object-contain"
                      />
                      Put my logo in the design
                    </span>
                    <Switch
                      checked={f.useLogo}
                      onChange={(v) => setF({ ...f, useLogo: v })}
                      label="Put my logo in the design"
                    />
                  </div>
                )}
                {refs.length > 0 && (
                  <ul className="grid grid-cols-2 gap-2">
                    {refs.map((r, i) => (
                      <li key={r.id} className="min-w-0 rounded-lg border border-border p-1.5">
                        <div className="relative">
                          <img
                            src={r.url}
                            alt={r.name}
                            className="aspect-square w-full rounded-md object-cover"
                          />
                          <button
                            type="button"
                            aria-label={`Remove ${r.name}`}
                            onClick={() => setRefs((x) => x.filter((y) => y.id !== r.id))}
                            className="absolute right-1 top-1 grid size-6 place-items-center rounded-full bg-black/60 text-white"
                          >
                            <X className="size-3.5" />
                          </button>
                        </div>
                        <Select
                          aria-label={`How to use ${r.name}`}
                          className="mt-1.5 h-8 text-xs"
                          value={r.kind}
                          onChange={(e) =>
                            setRefs((x) =>
                              x.map((y, k) => (k === i ? { ...y, kind: e.target.value } : y)),
                            )
                          }
                        >
                          <option value="product">Show it</option>
                          <option value="logo">Logo</option>
                          <option value="style">Style only</option>
                        </Select>
                      </li>
                    ))}
                  </ul>
                )}
                {refs.length < 4 && (
                  <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-border px-3 py-2 text-sm text-muted-foreground hover:bg-muted">
                    <Upload className="size-4" />
                    {addRef.isPending ? 'Uploading…' : 'Upload a photo (PNG, JPG, WebP)'}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="sr-only"
                      disabled={addRef.isPending}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) addRef.mutate(file);
                      }}
                    />
                  </label>
                )}
              </fieldset>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Type">
                  {(p) => (
                    <Select
                      {...p}
                      value={f.preset}
                      onChange={(e) => {
                        const preset = e.target.value;
                        // Flyers are portrait and statuses full-screen, like the ones people post.
                        const format =
                          f.format !== '1:1'
                            ? f.format
                            : preset === 'flyer'
                              ? '4:5'
                              : preset === 'whatsapp_status'
                                ? '9:16'
                                : f.format;
                        setF({ ...f, preset, format });
                      }}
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
              {designed && (
                <div className="flex items-start justify-between gap-3 rounded-lg border border-border p-3">
                  <span className="min-w-0 text-sm">
                    Put my contact details on it
                    <span className="block break-words text-xs text-muted-foreground">
                      {m.contactLine ? (
                        m.contactLine
                      ) : (
                        <>
                          Add your phone and location in your{' '}
                          <Link className="underline" to={wsPath(workspace, 'content/brand')}>
                            brand kit
                          </Link>{' '}
                          first.
                        </>
                      )}
                    </span>
                  </span>
                  <Switch
                    checked={f.contact}
                    onChange={(v) => setF({ ...f, contact: v })}
                    label="Put my contact details on it"
                  />
                </div>
              )}
              <details className="rounded-lg border border-border p-3">
                <summary className="cursor-pointer text-sm font-medium">
                  {designed ? 'Your own headline (optional)' : 'Add text to the image'}
                </summary>
                {designed && (
                  <p className="mt-2 text-xs text-muted-foreground">
                    The AI writes the headline, services and call to action for you. Add a headline
                    here to use your own words instead.
                  </p>
                )}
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
              {gen.isPending && (
                <p role="status" className="text-center text-xs text-muted-foreground">
                  Designing your images… Detailed flyers can take up to 2 minutes. You can keep this
                  page open or come back later: finished images also appear in the Gallery.
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                Uses your{' '}
                <Link className="underline" to={wsPath(workspace, 'content/brand')}>
                  brand kit
                </Link>{' '}
                colours, font and logo. A short description is enough: the AI turns it into a full
                professional design brief. Put exact words in quotes (e.g. "50% OFF") to have them
                written in the image. Prompts are checked against our content policy.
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
