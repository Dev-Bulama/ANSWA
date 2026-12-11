import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ImageUp, Plus, Trash2, X } from 'lucide-react';
import { api, uploadRaw } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Switch } from '@/components/ui/form';
import { ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { ContentTabs, useContentMeta } from './common';

const TONE_HINT = {
  friendly: 'Warm and chatty',
  professional: 'Clear and polished',
  playful: 'Fun, light, a little cheeky',
  luxury: 'Refined and understated',
  bold: 'Confident and punchy',
};
const FONT_CLASS = { inter: 'font-sans font-bold', serif: 'font-serif font-bold' };

export default function BrandKit() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const meta = useContentMeta(workspace);
  const [k, setK] = useState(null);
  const file = useRef(null);
  useEffect(() => {
    if (meta.data) setK(meta.data.brandKit);
  }, [meta.data]);
  const refresh = (r) => {
    setK(r.brandKit);
    qc.invalidateQueries({ queryKey: ['content-meta', workspace.id] });
  };
  const save = useMutation({
    mutationFn: () =>
      api.put(`/w/${workspace.id}/content/brand-kit`, {
        colors: k.colors,
        font: k.font,
        tone: k.tone,
        applyLogo: k.applyLogo,
        logoPosition: k.logoPosition,
        tagline: k.tagline,
        phone: k.phone ?? '',
        location: k.location ?? '',
      }),
    onSuccess: (r) => {
      refresh(r);
      toast.success('Brand kit saved');
    },
    onError: (e) => toast.error(Object.values(e.fields ?? {})[0] ?? e.message),
  });
  const upload = useMutation({
    mutationFn: (f) => uploadRaw(`/w/${workspace.id}/content/brand-kit/logo`, f),
    onSuccess: refresh,
    onError: (e) => toast.error(e.message),
  });
  const removeLogo = useMutation({
    mutationFn: () => api.del(`/w/${workspace.id}/content/brand-kit/logo`),
    onSuccess: refresh,
  });
  if (meta.error) return <ErrorState error={meta.error} onRetry={meta.refetch} />;
  const set = (p) => setK({ ...k, ...p });
  return (
    <div>
      <PageHeader
        title="Content Studio"
        description="Your logo, colours, font and voice, applied to everything you create."
      />
      <ContentTabs />
      {!k ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
          <div className="min-w-0 space-y-4">
            <Card>
              <CardHeader>
                <CardTitle>Logo</CardTitle>
                <CardDescription>PNG with a transparent background works best.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap items-center gap-4">
                <div className="grid size-24 shrink-0 place-items-center overflow-hidden rounded-xl border border-dashed border-border bg-muted/40">
                  {k.logoUrl ? (
                    <img
                      src={k.logoUrl}
                      alt="Your logo"
                      className="max-h-20 max-w-20 object-contain"
                    />
                  ) : (
                    <ImageUp className="size-6 text-muted-foreground" />
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <input
                    ref={file}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="sr-only"
                    aria-label="Upload logo"
                    onChange={(e) => e.target.files[0] && upload.mutate(e.target.files[0])}
                  />
                  <Button
                    variant="outline"
                    onClick={() => file.current.click()}
                    loading={upload.isPending}
                  >
                    {k.logoUrl ? 'Replace logo' : 'Upload logo'}
                  </Button>
                  {k.logoUrl && (
                    <Button
                      variant="ghost"
                      onClick={() => removeLogo.mutate()}
                      aria-label="Remove logo"
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  )}
                </div>
                <div className="flex w-full flex-wrap items-center gap-4">
                  <label className="flex items-center gap-2 text-sm">
                    <Switch
                      label="Add logo to images"
                      checked={k.applyLogo}
                      onChange={(v) => set({ applyLogo: v })}
                    />{' '}
                    Add logo to images
                  </label>
                  <Select
                    aria-label="Logo position"
                    className="w-40"
                    value={k.logoPosition}
                    onChange={(e) => set({ logoPosition: e.target.value })}
                    disabled={!k.applyLogo}
                  >
                    <option value="top-left">Top left</option>
                    <option value="top-right">Top right</option>
                    <option value="bottom-left">Bottom left</option>
                    <option value="bottom-right">Bottom right</option>
                  </Select>
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Colours</CardTitle>
                <CardDescription>
                  The first colour is used for text highlights on images.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap items-center gap-3">
                {k.colors.map((c, i) => (
                  <div
                    key={i}
                    className="flex items-center gap-1.5 rounded-lg border border-border p-1.5"
                  >
                    <input
                      type="color"
                      aria-label={`Colour ${i + 1}`}
                      value={c}
                      onChange={(e) =>
                        set({ colors: k.colors.map((x, j) => (j === i ? e.target.value : x)) })
                      }
                      className="size-8 cursor-pointer rounded border-0 bg-transparent p-0"
                    />
                    <Input
                      aria-label={`Colour ${i + 1} hex`}
                      className="h-8 w-24 font-mono text-xs"
                      value={c}
                      onChange={(e) =>
                        set({ colors: k.colors.map((x, j) => (j === i ? e.target.value : x)) })
                      }
                    />
                    {k.colors.length > 1 && (
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-7"
                        aria-label={`Remove colour ${i + 1}`}
                        onClick={() => set({ colors: k.colors.filter((_, j) => j !== i) })}
                      >
                        <X className="size-3.5" />
                      </Button>
                    )}
                  </div>
                ))}
                {k.colors.length < 5 && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => set({ colors: [...k.colors, '#ffffff'] })}
                  >
                    <Plus className="size-4" /> Add
                  </Button>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Font and voice</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-3 sm:grid-cols-2">
                <Field label="Headline font">
                  {(p) => (
                    <Select {...p} value={k.font} onChange={(e) => set({ font: e.target.value })}>
                      {meta.data.fonts.map((f) => (
                        <option key={f.key} value={f.key}>
                          {f.label}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field label="Tone of voice" hint={TONE_HINT[k.tone]}>
                  {(p) => (
                    <Select {...p} value={k.tone} onChange={(e) => set({ tone: e.target.value })}>
                      {meta.data.tones.map((t) => (
                        <option key={t} value={t}>
                          {t[0].toUpperCase() + t.slice(1)}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field label="Tagline" optional className="sm:col-span-2">
                  {(p) => (
                    <Input
                      {...p}
                      maxLength={80}
                      value={k.tagline}
                      onChange={(e) => set({ tagline: e.target.value })}
                      placeholder="Fresh from our kitchen to your door"
                    />
                  )}
                </Field>
                <Field label="Phone or WhatsApp for flyers" optional>
                  {(p) => (
                    <Input
                      {...p}
                      type="tel"
                      maxLength={40}
                      value={k.phone ?? ''}
                      onChange={(e) => set({ phone: e.target.value })}
                      placeholder="0803 000 0000"
                    />
                  )}
                </Field>
                <Field label="Location for flyers" optional>
                  {(p) => (
                    <Input
                      {...p}
                      maxLength={80}
                      value={k.location ?? ''}
                      onChange={(e) => set({ location: e.target.value })}
                      placeholder="Lekki Phase 1, Lagos"
                    />
                  )}
                </Field>
              </CardContent>
            </Card>
            <Button onClick={() => save.mutate()} loading={save.isPending}>
              Save brand kit
            </Button>
          </div>
          <Card className="min-w-0 self-start">
            <CardHeader>
              <CardTitle className="text-base">Preview</CardTitle>
            </CardHeader>
            <CardContent>
              <div
                className="relative aspect-[4/5] overflow-hidden rounded-xl"
                style={{
                  background: `linear-gradient(140deg, ${k.colors[0]}, ${k.colors[1] ?? k.colors[0]})`,
                }}
              >
                {k.applyLogo && k.logoUrl && (
                  <img
                    src={k.logoUrl}
                    alt=""
                    className={cn(
                      'absolute size-12 object-contain',
                      {
                        'top-left': 'left-3 top-3',
                        'top-right': 'right-3 top-3',
                        'bottom-left': 'bottom-3 left-3',
                        'bottom-right': 'bottom-3 right-3',
                      }[k.logoPosition],
                    )}
                  />
                )}
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent p-4 pt-16 text-white">
                  <p className={cn('text-2xl leading-tight', FONT_CLASS[k.font] ?? 'font-bold')}>
                    Weekend special
                  </p>
                  <p className="text-sm opacity-90">{k.tagline || workspace.name}</p>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
