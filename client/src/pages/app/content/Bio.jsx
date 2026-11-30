import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowDown,
  ArrowUp,
  Calendar,
  ExternalLink,
  MessageCircle,
  MessagesSquare,
  Phone,
  Plus,
  QrCode,
  ShoppingBag,
  Trash2,
} from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Alert, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { CopyButton } from '@/pages/app/channels/common';
import { ContentTabs } from './common';

const ACTIONS = [
  ['whatsapp', 'Chat on WhatsApp', MessageCircle],
  ['shop', 'Shop', ShoppingBag],
  ['booking', 'Book an appointment', Calendar],
  ['call', 'Call us', Phone],
  ['chat', 'Ask our assistant', MessagesSquare],
];
const newId = () =>
  Math.random()
    .toString(36)
    .slice(2, 10)
    .replace(/[^a-z0-9]/g, 'a')
    .padEnd(8, '0');

function Preview({ p, available }) {
  const color = p.theme.color;
  const btn = (key, label, Icon) => (
    <span
      key={key}
      className={cn(
        'flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-medium',
        p.theme.style === 'outline' && 'border-2 bg-transparent',
        p.theme.style === 'soft' &&
          'bg-white/80 text-slate-900 shadow-sm dark:bg-white/10 dark:text-white',
      )}
      style={
        p.theme.style === 'solid'
          ? { background: color, color: '#fff' }
          : p.theme.style === 'outline'
            ? { borderColor: color, color }
            : undefined
      }
    >
      {Icon && <Icon className="size-4" />} {label}
    </span>
  );
  return (
    <div
      className={cn(
        'mx-auto w-full max-w-xs overflow-hidden rounded-[2rem] border-8 border-zinc-900 dark:border-zinc-700',
        p.theme.dark ? 'dark' : '',
      )}
    >
      <div
        className={cn(
          'min-h-[30rem] space-y-3 p-5 text-center',
          p.theme.dark ? 'bg-zinc-900 text-white' : 'bg-slate-50 text-slate-900',
        )}
        style={{ backgroundImage: `linear-gradient(180deg, ${color}22, transparent 40%)` }}
      >
        <div
          className="mx-auto grid size-16 place-items-center rounded-full text-xl font-bold text-white"
          style={{ background: color }}
        >
          {(p.title || '?').slice(0, 1).toUpperCase()}
        </div>
        <p className="text-lg font-bold">{p.title || 'Your business'}</p>
        {p.bio && <p className="text-sm opacity-75">{p.bio}</p>}
        <div className="space-y-2 pt-2">
          {ACTIONS.filter(([k]) => p.actions[k] && available[k]).map(([k, l, I]) => btn(k, l, I))}
          {p.links.filter((l) => l.label).map((l) => btn(l.id, l.label))}
        </div>
      </div>
    </div>
  );
}

export default function Bio() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['bio', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/content/bio`),
  });
  const [p, setP] = useState(null);
  const [errors, setErrors] = useState({});
  useEffect(() => {
    if (!q.data) return;
    setP(
      q.data.page ?? {
        slug: q.data.suggestedSlug,
        title: workspace.name,
        bio: '',
        theme: { color: '#4f46e5', style: 'soft', dark: false },
        actions: { whatsapp: true, booking: true, shop: true, call: false, chat: true },
        links: [],
        published: true,
      },
    );
  }, [q.data, workspace.name]);
  const save = useMutation({
    mutationFn: () =>
      api.put(`/w/${workspace.id}/content/bio`, {
        ...p,
        bio: p.bio || null,
        links: p.links.filter((l) => l.label || l.url),
      }),
    onSuccess: (r) => {
      setErrors({});
      qc.setQueryData(['bio', workspace.id], (old) => ({ ...old, ...r }));
      toast.success('Page saved');
    },
    onError: (e) => {
      setErrors(e.fields ?? {});
      toast.error(Object.values(e.fields ?? {})[0] ?? e.message);
    },
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!p)
    return (
      <div>
        <PageHeader title="Content Studio" />
        <ContentTabs />
        <Skeleton className="h-96 rounded-xl" />
      </div>
    );
  const available = q.data.available;
  const saved = q.data.page;
  const set = (x) => setP({ ...p, ...x });
  const setLink = (i, x) => set({ links: p.links.map((l, j) => (j === i ? { ...l, ...x } : l)) });
  const moveLink = (i, d) => {
    const ls = [...p.links];
    [ls[i], ls[i + d]] = [ls[i + d], ls[i]];
    set({ links: ls });
  };
  const totalClicks = Object.values(saved?.clicks ?? {}).reduce((s, n) => s + n, 0);
  return (
    <div>
      <PageHeader
        title="Content Studio"
        description="One link for your Instagram, TikTok or WhatsApp bio, with everything customers need."
      />
      <ContentTabs />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div className="min-w-0 space-y-4">
          {saved && (
            <Card>
              <CardContent className="flex flex-wrap items-center gap-3 pt-5">
                <img
                  src={`${saved.url}/qr.svg`}
                  alt="QR code for your page"
                  className="size-24 shrink-0 rounded-lg border border-border bg-white p-1"
                />
                <div className="min-w-0 flex-1">
                  <a
                    href={saved.url}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-1 break-all font-medium text-primary hover:underline"
                  >
                    {saved.url.replace(/^https?:\/\//, '')}{' '}
                    <ExternalLink className="size-3.5 shrink-0" />
                  </a>
                  <p className="text-sm text-muted-foreground">
                    {saved.views} views · {totalClicks} clicks{saved.published ? '' : ' · Hidden'}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <CopyButton text={saved.url} label="Copy link" />
                    <a
                      href={`${saved.url}/qr.png`}
                      download="qr-code.png"
                      className={buttonVariants({ size: 'sm', variant: 'outline' })}
                    >
                      <QrCode className="size-4" /> Download QR
                    </a>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle>Page</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <Field label="Address" error={errors.slug}>
                {(f) => (
                  <div className="flex min-w-0 items-center rounded-lg border border-input focus-within:ring-2 focus-within:ring-ring">
                    <span className="shrink-0 pl-3 text-sm text-muted-foreground">
                      {location.host}/l/
                    </span>
                    <input
                      {...f}
                      className="min-w-0 flex-1 bg-transparent py-2 pr-3 text-sm outline-none"
                      value={p.slug}
                      onChange={(e) =>
                        set({ slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })
                      }
                    />
                  </div>
                )}
              </Field>
              <Field label="Title" error={errors.title}>
                {(f) => (
                  <Input {...f} value={p.title} onChange={(e) => set({ title: e.target.value })} />
                )}
              </Field>
              <Field label="Short bio" optional>
                {(f) => (
                  <Textarea
                    {...f}
                    rows={2}
                    maxLength={300}
                    value={p.bio ?? ''}
                    onChange={(e) => set({ bio: e.target.value })}
                    placeholder="Small chops & party trays in Lekki. Order by 6pm for next-day delivery."
                  />
                )}
              </Field>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Colour">
                  {(f) => (
                    <input
                      {...f}
                      type="color"
                      value={p.theme.color}
                      onChange={(e) => set({ theme: { ...p.theme, color: e.target.value } })}
                      className="h-10 w-full cursor-pointer rounded-lg border border-input bg-transparent p-1"
                    />
                  )}
                </Field>
                <Field label="Buttons">
                  {(f) => (
                    <Select
                      {...f}
                      value={p.theme.style}
                      onChange={(e) => set({ theme: { ...p.theme, style: e.target.value } })}
                    >
                      <option value="soft">Soft</option>
                      <option value="solid">Solid</option>
                      <option value="outline">Outline</option>
                    </Select>
                  )}
                </Field>
                <div className="flex items-end gap-2 pb-2 text-sm">
                  <Switch
                    label="Dark background"
                    checked={p.theme.dark}
                    onChange={(v) => set({ theme: { ...p.theme, dark: v } })}
                  />{' '}
                  Dark
                </div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Buttons</CardTitle>
              <CardDescription>Built from what you’ve set up. Turn each on or off.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {ACTIONS.map(([k, l, Icon]) => (
                <div key={k} className="flex items-center gap-3">
                  <Icon className="size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{l}</p>
                    {!available[k] && (
                      <p className="text-xs text-muted-foreground">
                        {
                          {
                            whatsapp: 'Connect WhatsApp first',
                            shop: 'Add a product first',
                            booking: 'Add a bookable service first',
                            call: 'Get an AI phone line first',
                            chat: 'Create an assistant first',
                          }[k]
                        }
                      </p>
                    )}
                  </div>
                  <Switch
                    label={l}
                    checked={Boolean(p.actions[k] && available[k])}
                    disabled={!available[k]}
                    onChange={(v) => set({ actions: { ...p.actions, [k]: v } })}
                  />
                </div>
              ))}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Your links</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {p.links.map((l, i) => (
                <div
                  key={l.id}
                  className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 rounded-lg border border-border p-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto]"
                >
                  <Input
                    aria-label={`Link ${i + 1} label`}
                    placeholder="Label"
                    value={l.label}
                    onChange={(e) => setLink(i, { label: e.target.value })}
                  />
                  <Input
                    aria-label={`Link ${i + 1} URL`}
                    placeholder="https://"
                    type="url"
                    className="col-span-2 row-start-2 sm:col-span-1 sm:row-start-auto"
                    value={l.url}
                    onChange={(e) => setLink(i, { url: e.target.value })}
                  />
                  <div className="flex shrink-0">
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label="Move up"
                      disabled={!i}
                      onClick={() => moveLink(i, -1)}
                    >
                      <ArrowUp className="size-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label="Move down"
                      disabled={i === p.links.length - 1}
                      onClick={() => moveLink(i, 1)}
                    >
                      <ArrowDown className="size-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Remove link ${i + 1}`}
                      onClick={() => set({ links: p.links.filter((_, j) => j !== i) })}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                </div>
              ))}
              {Object.keys(errors).some((k) => k.startsWith('links')) && (
                <Alert
                  variant="danger"
                  title="Check your links: each needs a label and a full https:// address."
                />
              )}
              {p.links.length < 20 && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => set({ links: [...p.links, { id: newId(), label: '', url: '' }] })}
                >
                  <Plus className="size-4" /> Add link
                </Button>
              )}
            </CardContent>
          </Card>
          <div className="flex flex-wrap items-center gap-4">
            <Button onClick={() => save.mutate()} loading={save.isPending}>
              {saved ? 'Save changes' : 'Publish page'}
            </Button>
            <label className="flex items-center gap-2 text-sm">
              <Switch
                label="Page is live"
                checked={p.published}
                onChange={(v) => set({ published: v })}
              />{' '}
              Page is live
            </label>
          </div>
        </div>
        <div className="min-w-0 lg:sticky lg:top-4 lg:self-start">
          <p className="mb-2 text-center text-sm text-muted-foreground">Preview</p>
          <Preview p={p} available={available} />
        </div>
      </div>
    </div>
  );
}
