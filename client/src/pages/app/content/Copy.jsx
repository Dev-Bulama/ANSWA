import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { PenLine, Sparkles } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Select, Textarea } from '@/components/ui/form';
import { Alert, Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { CopyButton } from '@/pages/app/channels/common';
import { ContentTabs, useContentMeta } from './common';

export default function Copy() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const meta = useContentMeta(workspace);
  const [f, setF] = useState({ kind: 'caption', language: 'en', topic: '', n: 2 });
  const [items, setItems] = useState([]);
  const [refused, setRefused] = useState(null);
  const gen = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/content/copy`, f),
    onSuccess: (r) => {
      setRefused(null);
      setItems((x) => [...r.items, ...x]);
      qc.invalidateQueries({ queryKey: ['content-items', workspace.id] });
    },
    onError: (e) =>
      e.code === 'CONTENT_REFUSED'
        ? setRefused(e.message)
        : toast.error(Object.values(e.fields ?? {})[0] ?? e.message),
  });
  if (meta.error) return <ErrorState error={meta.error} onRetry={meta.refetch} />;
  const m = meta.data;
  const langLabel = (k) => m?.languages.find((l) => l.key === k)?.label ?? k;
  const kindLabel = (k) => m?.copyKinds.find((l) => l.key === k)?.label ?? k;
  return (
    <div>
      <PageHeader
        title="Content Studio"
        description="Captions, ads and product descriptions in your brand’s voice, in 7 languages."
      />
      <ContentTabs />
      {!m ? (
        <Skeleton className="h-80 rounded-xl" />
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]">
          <Card className="min-w-0 self-start">
            <CardHeader>
              <CardTitle>What do you need?</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Type">
                  {(p) => (
                    <Select
                      {...p}
                      value={f.kind}
                      onChange={(e) => setF({ ...f, kind: e.target.value })}
                    >
                      {m.copyKinds.map((k) => (
                        <option key={k.key} value={k.key}>
                          {k.label}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field label="Language">
                  {(p) => (
                    <Select
                      {...p}
                      value={f.language}
                      onChange={(e) => setF({ ...f, language: e.target.value })}
                    >
                      {m.languages.map((l) => (
                        <option key={l.key} value={l.key}>
                          {l.label}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              </div>
              <Field
                label="About"
                hint="The product, offer or occasion. Add details like price or dates."
              >
                {(p) => (
                  <Textarea
                    {...p}
                    rows={4}
                    value={f.topic}
                    onChange={(e) => setF({ ...f, topic: e.target.value })}
                    placeholder="Our new zobo drink, ₦1,500 a bottle, free delivery in Ikeja this weekend"
                  />
                )}
              </Field>
              <Field label="Versions">
                {(p) => (
                  <Select
                    {...p}
                    value={f.n}
                    onChange={(e) => setF({ ...f, n: Number(e.target.value) })}
                  >
                    {[1, 2, 3].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Button
                className="w-full"
                onClick={() => gen.mutate()}
                loading={gen.isPending}
                disabled={f.topic.trim().length < 3}
              >
                <Sparkles className="size-4" /> Write it
              </Button>
              <p className="text-xs text-muted-foreground">
                Tone comes from your brand kit ({m.brandKit.tone}). Writing copy doesn’t use image
                credits.
              </p>
            </CardContent>
          </Card>
          <div className="min-w-0 space-y-3">
            {refused && (
              <Alert variant="danger" title="We can’t write that">
                {refused}
              </Alert>
            )}
            {!items.length ? (
              <EmptyState
                icon={PenLine}
                title="Your copy appears here"
                description="Pick what you need and describe it. Everything you create is saved to the gallery."
              />
            ) : (
              items.map((i) => (
                <Card key={i.id} className="min-w-0">
                  <CardContent className="space-y-3 pt-5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="secondary">{kindLabel(i.preset)}</Badge>
                      <Badge variant="secondary">{langLabel(i.language)}</Badge>
                      <CopyButton text={i.body} className="ml-auto" />
                    </div>
                    <p className="text-sm whitespace-pre-wrap break-words">{i.body}</p>
                  </CardContent>
                </Card>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
