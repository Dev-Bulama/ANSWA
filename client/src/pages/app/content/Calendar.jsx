import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Download,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Badge, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Menu, MenuItem } from '@/components/ui/menu';
import { CopyButton } from '@/pages/app/channels/common';
import { ContentTabs, useContentMeta } from './common';

const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const STATUS = {
  idea: ['secondary', 'Idea'],
  draft: ['warning', 'Draft'],
  ready: ['success', 'Ready'],
  published: ['default', 'Posted'],
};
const PCOLOR = {
  instagram: 'bg-pink-500',
  facebook: 'bg-blue-600',
  whatsapp_status: 'bg-green-600',
  tiktok: 'bg-zinc-800 dark:bg-zinc-300',
  x: 'bg-zinc-600',
  linkedin: 'bg-sky-700',
};
const pad = (n) => String(n).padStart(2, '0');
const monthKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;

function PostDialog({ post, workspace, meta, onClose }) {
  const qc = useQueryClient();
  const [p, setP] = useState(post);
  const imgs = useQuery({
    queryKey: ['content-items', workspace.id, 'image', 1],
    queryFn: () => api.get(`/w/${workspace.id}/content/items?kind=image`),
  });
  const done = () => {
    qc.invalidateQueries({ queryKey: ['content-posts', workspace.id] });
    onClose();
  };
  const save = useMutation({
    mutationFn: () => {
      const body = {
        date: p.date,
        time: p.time || null,
        platform: p.platform,
        caption: p.caption || null,
        hashtags: p.hashtags || null,
        imageId: p.image?.id ?? null,
        status: p.status,
      };
      return p.id
        ? api.put(`/w/${workspace.id}/content/posts/${p.id}`, body)
        : api.post(`/w/${workspace.id}/content/posts`, body);
    },
    onSuccess: done,
    onError: (e) => toast.error(Object.values(e.fields ?? {})[0] ?? e.message),
  });
  const del = useMutation({
    mutationFn: () => api.del(`/w/${workspace.id}/content/posts/${p.id}`),
    onSuccess: done,
  });
  return (
    <Dialog
      open
      size="lg"
      onClose={onClose}
      title={p.id ? 'Post' : 'New post'}
      footer={
        <>
          {p.id && (
            <Button
              variant="ghost"
              className="mr-auto"
              onClick={() => del.mutate()}
              loading={del.isPending}
              aria-label="Delete post"
            >
              <Trash2 className="size-4" />
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Date" className="sm:col-span-2">
            {(f) => (
              <Input
                {...f}
                type="date"
                value={p.date}
                onChange={(e) => setP({ ...p, date: e.target.value })}
              />
            )}
          </Field>
          <Field label="Time" optional className="sm:col-span-2">
            {(f) => (
              <Input
                {...f}
                type="time"
                value={p.time ?? ''}
                onChange={(e) => setP({ ...p, time: e.target.value })}
              />
            )}
          </Field>
          <Field label="Platform" className="sm:col-span-2">
            {(f) => (
              <Select
                {...f}
                value={p.platform}
                onChange={(e) => setP({ ...p, platform: e.target.value })}
              >
                {meta.platforms.map((x) => (
                  <option key={x.key} value={x.key}>
                    {x.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Status" className="sm:col-span-2">
            {(f) => (
              <Select
                {...f}
                value={p.status}
                onChange={(e) => setP({ ...p, status: e.target.value })}
              >
                {Object.entries(STATUS).map(([k, [, l]]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <Field label="Caption">
          {(f) => (
            <Textarea
              {...f}
              rows={5}
              value={p.caption ?? ''}
              onChange={(e) => setP({ ...p, caption: e.target.value })}
            />
          )}
        </Field>
        <Field label="Hashtags" optional>
          {(f) => (
            <Input
              {...f}
              value={p.hashtags ?? ''}
              onChange={(e) => setP({ ...p, hashtags: e.target.value })}
              placeholder="#lagosfood #smallchops"
            />
          )}
        </Field>
        {p.caption && (
          <CopyButton
            text={[p.caption, p.hashtags].filter(Boolean).join('\n\n')}
            label="Copy caption + hashtags"
          />
        )}
        <fieldset className="min-w-0">
          <legend className="mb-1.5 text-sm font-medium">Image</legend>
          <div className="flex gap-2 overflow-x-auto pb-1">
            <button
              type="button"
              onClick={() => setP({ ...p, image: null })}
              aria-pressed={!p.image}
              className={cn(
                'grid size-16 shrink-0 place-items-center rounded-lg border text-xs text-muted-foreground',
                !p.image ? 'border-primary' : 'border-border',
              )}
            >
              None
            </button>
            {imgs.data?.items.map((i) => (
              <button
                key={i.id}
                type="button"
                onClick={() => setP({ ...p, image: { id: i.id, url: i.url } })}
                aria-pressed={p.image?.id === i.id}
                aria-label={`Use image: ${i.prompt}`}
                className={cn(
                  'size-16 shrink-0 overflow-hidden rounded-lg border-2',
                  p.image?.id === i.id ? 'border-primary' : 'border-transparent',
                )}
              >
                <img src={i.url} alt="" className="size-full object-cover" />
              </button>
            ))}
          </div>
        </fieldset>
      </div>
    </Dialog>
  );
}

function GenerateDialog({ month, workspace, meta, onClose }) {
  const qc = useQueryClient();
  const [g, setG] = useState({
    platforms: ['instagram'],
    weekdays: [1, 3, 5],
    language: 'en',
    time: '10:00',
  });
  const gen = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/content/posts/generate-month`, { month, ...g }),
    onSuccess: (r) => {
      toast.success(`${r.posts.length} posts planned`);
      qc.invalidateQueries({ queryKey: ['content-posts', workspace.id] });
      onClose();
    },
    onError: (e) => toast.error(Object.values(e.fields ?? {})[0] ?? e.message),
  });
  const toggle = (k, v) =>
    setG({ ...g, [k]: g[k].includes(v) ? g[k].filter((x) => x !== v) : [...g[k], v] });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Plan the whole month"
      description="We draft a post for each chosen day: a mix of products, tips, offers and behind-the-scenes, with captions in your brand voice."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => gen.mutate()}
            loading={gen.isPending}
            disabled={!g.platforms.length || !g.weekdays.length}
          >
            <Sparkles className="size-4" /> Generate
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <fieldset className="min-w-0">
          <legend className="mb-1.5 text-sm font-medium">Platforms</legend>
          <div className="flex flex-wrap gap-2">
            {meta.platforms.map((x) => (
              <label key={x.key} className="flex items-center gap-1.5 text-sm">
                <input
                  type="checkbox"
                  checked={g.platforms.includes(x.key)}
                  onChange={() => toggle('platforms', x.key)}
                  disabled={!g.platforms.includes(x.key) && g.platforms.length >= 4}
                />{' '}
                {x.label}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="min-w-0">
          <legend className="mb-1.5 text-sm font-medium">Post on</legend>
          <div className="flex flex-wrap gap-1.5">
            {DOW.map((d, i) => {
              const n = (i + 1) % 7;
              return (
                <button
                  key={d}
                  type="button"
                  aria-pressed={g.weekdays.includes(n)}
                  onClick={() => toggle('weekdays', n)}
                  className={cn(
                    'rounded-full border px-3 py-1 text-sm',
                    g.weekdays.includes(n)
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border',
                  )}
                >
                  {d}
                </button>
              );
            })}
          </div>
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Language">
            {(f) => (
              <Select
                {...f}
                value={g.language}
                onChange={(e) => setG({ ...g, language: e.target.value })}
              >
                {meta.languages.map((l) => (
                  <option key={l.key} value={l.key}>
                    {l.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Time">
            {(f) => (
              <Input
                {...f}
                type="time"
                value={g.time}
                onChange={(e) => setG({ ...g, time: e.target.value })}
              />
            )}
          </Field>
        </div>
      </div>
    </Dialog>
  );
}

export default function Calendar() {
  const { workspace } = useWorkspace();
  const meta = useContentMeta(workspace);
  const [cursor, setCursor] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [editing, setEditing] = useState(null);
  const [generating, setGenerating] = useState(false);
  const month = monthKey(cursor);
  const q = useQuery({
    queryKey: ['content-posts', workspace.id, month],
    queryFn: () => api.get(`/w/${workspace.id}/content/posts?month=${month}`),
  });
  const days = useMemo(() => {
    const first = (cursor.getDay() + 6) % 7;
    const n = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0).getDate();
    return [
      ...Array(first).fill(null),
      ...Array.from({ length: n }, (_, i) => `${month}-${pad(i + 1)}`),
    ];
  }, [cursor, month]);
  if (meta.error || q.error)
    return <ErrorState error={meta.error ?? q.error} onRetry={q.refetch} />;
  const posts = q.data?.posts ?? [];
  const byDay = (d) => posts.filter((p) => p.date === d);
  const today = new Date().toISOString().slice(0, 10);
  const label = cursor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const move = (n) => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + n, 1));
  const newPost = (date) =>
    setEditing({
      date,
      time: '10:00',
      platform: 'instagram',
      caption: '',
      hashtags: '',
      status: 'draft',
      image: null,
    });
  const Chip = ({ p }) => (
    <button
      type="button"
      onClick={() => setEditing(p)}
      className="flex w-full min-w-0 items-center gap-1.5 rounded-md bg-muted/70 px-1.5 py-1 text-left text-xs hover:bg-muted"
    >
      <span className={cn('size-2 shrink-0 rounded-full', PCOLOR[p.platform])} aria-hidden />
      <span className="min-w-0 truncate">{p.caption || 'Untitled'}</span>
    </button>
  );
  return (
    <div>
      <PageHeader
        title="Content Studio"
        description="Plan what to post and when. Export to your scheduling tool or calendar."
        actions={
          <div className="flex flex-wrap gap-2">
            <Menu
              label="Export"
              trigger={({ toggle, open: _open, ...p }) => (
                <Button variant="outline" onClick={toggle} {...p}>
                  <Download className="size-4" /> Export
                </Button>
              )}
            >
              <MenuItem
                as="a"
                href={`/api/w/${workspace.id}/content/posts/export?month=${month}&format=csv`}
              >
                Spreadsheet (CSV)
              </MenuItem>
              <MenuItem
                as="a"
                href={`/api/w/${workspace.id}/content/posts/export?month=${month}&format=ics`}
              >
                Calendar (.ics)
              </MenuItem>
            </Menu>
            <Button onClick={() => setGenerating(true)} disabled={!meta.data}>
              <Sparkles className="size-4" /> Plan this month
            </Button>
          </div>
        }
      />
      <ContentTabs />
      <Alert className="mb-4" title="Direct publishing to Facebook and Instagram is coming soon">
        For now, copy captions or export the plan to your scheduling tool.
      </Alert>
      <div className="mb-3 flex items-center gap-2">
        <Button variant="outline" size="icon" aria-label="Previous month" onClick={() => move(-1)}>
          <ChevronLeft className="size-4" />
        </Button>
        <h2 className="min-w-40 text-center text-lg font-semibold">{label}</h2>
        <Button variant="outline" size="icon" aria-label="Next month" onClick={() => move(1)}>
          <ChevronRight className="size-4" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto"
          onClick={() => newPost(month === monthKey(new Date()) ? today : `${month}-01`)}
        >
          <Plus className="size-4" /> Add post
        </Button>
      </div>
      {!q.data || !meta.data ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <>
          <div className="hidden overflow-hidden rounded-xl border border-border md:block">
            <div className="grid grid-cols-7 border-b border-border bg-muted/40 text-xs font-medium text-muted-foreground">
              {DOW.map((d) => (
                <div key={d} className="px-2 py-1.5">
                  {d}
                </div>
              ))}
            </div>
            <div className="grid grid-cols-7">
              {days.map((d, i) => (
                <div
                  key={d ?? `x${i}`}
                  className={cn(
                    'group min-h-28 min-w-0 border-b border-r border-border p-1.5',
                    !d && 'bg-muted/20',
                  )}
                >
                  {d && (
                    <>
                      <div className="mb-1 flex items-center justify-between">
                        <span
                          className={cn(
                            'grid size-6 place-items-center rounded-full text-xs',
                            d === today && 'bg-primary text-primary-foreground',
                          )}
                        >
                          {Number(d.slice(8))}
                        </span>
                        <button
                          type="button"
                          onClick={() => newPost(d)}
                          aria-label={`Add post on ${d}`}
                          className="rounded p-0.5 text-muted-foreground opacity-0 group-hover:opacity-100 focus:opacity-100"
                        >
                          <Plus className="size-3.5" />
                        </button>
                      </div>
                      <div className="space-y-1">
                        {byDay(d).map((p) => (
                          <Chip key={p.id} p={p} />
                        ))}
                      </div>
                    </>
                  )}
                </div>
              ))}
            </div>
          </div>
          <div className="space-y-2 md:hidden">
            {!posts.length && (
              <Card>
                <CardContent className="py-10 text-center text-sm text-muted-foreground">
                  <CalendarDays className="mx-auto mb-2 size-6" />
                  Nothing planned this month yet.
                </CardContent>
              </Card>
            )}
            {days
              .filter((d) => d && byDay(d).length)
              .map((d) => (
                <Card key={d}>
                  <CardContent className="space-y-2 pt-4">
                    <p className="text-sm font-semibold">
                      {new Date(`${d}T12:00:00`).toLocaleDateString(undefined, {
                        weekday: 'long',
                        day: 'numeric',
                        month: 'short',
                      })}
                    </p>
                    {byDay(d).map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setEditing(p)}
                        className="flex w-full min-w-0 items-center gap-3 text-left"
                      >
                        {p.image?.url ? (
                          <img
                            src={p.image.url}
                            alt=""
                            className="size-12 shrink-0 rounded-md object-cover"
                          />
                        ) : (
                          <span
                            className={cn('size-3 shrink-0 rounded-full', PCOLOR[p.platform])}
                          />
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm">{p.caption || 'Untitled'}</span>
                          <span className="text-xs text-muted-foreground">
                            {meta.data.platforms.find((x) => x.key === p.platform)?.label} ·{' '}
                            {p.time}
                          </span>
                        </span>
                        <Badge variant={STATUS[p.status][0]} className="shrink-0">
                          {STATUS[p.status][1]}
                        </Badge>
                      </button>
                    ))}
                  </CardContent>
                </Card>
              ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-3 text-xs text-muted-foreground">
            {meta.data.platforms.map((x) => (
              <span key={x.key} className="flex items-center gap-1.5">
                <span className={cn('size-2 rounded-full', PCOLOR[x.key])} />
                {x.label}
              </span>
            ))}
          </div>
        </>
      )}
      {editing && (
        <PostDialog
          post={editing}
          workspace={workspace}
          meta={meta.data}
          onClose={() => setEditing(null)}
        />
      )}
      {generating && (
        <GenerateDialog
          month={month}
          workspace={workspace}
          meta={meta.data}
          onClose={() => setGenerating(false)}
        />
      )}
    </div>
  );
}
