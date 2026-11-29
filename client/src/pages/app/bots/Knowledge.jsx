import { useRef, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  BookOpen,
  ExternalLink,
  FileUp,
  Globe,
  MoreVertical,
  Package,
  PlaySquare,
  Plus,
  RefreshCw,
  Trash2,
  Type,
  UploadCloud,
  HardDrive,
} from 'lucide-react';
import { api, uploadRaw } from '@/lib/api';
import { cn, formatDate, formatNumber, timeAgo } from '@/lib/utils';
import { useForm } from '@/hooks/useForm';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Badge, EmptyState, ErrorState } from '@/components/ui/misc';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Menu, MenuItem } from '@/components/ui/menu';
import { TableSkeleton } from '@/components/ui/table';
import { SOURCE_ICONS, SourceStatus } from './common';

const KINDS = [
  { key: 'website', label: 'Website', icon: Globe, hint: 'A page or your whole site' },
  { key: 'files', label: 'Files', icon: FileUp, hint: 'PDF, Word, Excel, PowerPoint, CSV, TXT' },
  { key: 'text', label: 'Text', icon: Type, hint: 'Paste anything' },
  { key: 'catalog', label: 'Products & services', icon: Package, hint: 'CSV or Excel price list' },
  { key: 'youtube', label: 'YouTube', icon: PlaySquare, hint: 'Uses the video’s captions' },
  {
    key: 'drive',
    label: 'Google Drive / Notion',
    icon: HardDrive,
    hint: 'Coming soon',
    disabled: true,
  },
];

function WebsiteForm({ onDone, base }) {
  const form = useForm(
    { url: '', mode: 'crawl', maxPages: 50, resync: 'weekly' },
    (v) =>
      api.post(
        `${base}/sources`,
        v.mode === 'url'
          ? { type: 'url', url: v.url, resync: v.resync }
          : { type: v.mode, url: v.url, maxPages: Number(v.maxPages), resync: v.resync },
      ),
    {
      onSuccess: onDone,
      successMessage: 'Reading your website. This usually takes a minute or two.',
    },
  );
  return (
    <form id="add-source" onSubmit={form.onSubmit} className="space-y-4" noValidate>
      {form.formError && <Alert variant="danger" title={form.formError.message} />}
      <Field label="Website address" error={form.errors.url}>
        {(a) => (
          <Input
            {...a}
            {...form.bind('url')}
            type="url"
            placeholder="https://yourbusiness.com"
            autoFocus
          />
        )}
      </Field>
      <fieldset className="grid gap-2 sm:grid-cols-3">
        <legend className="mb-1.5 text-sm font-medium">What should we read?</legend>
        {[
          ['crawl', 'Whole website', 'Follows your sitemap and links'],
          ['sitemap', 'Sitemap only', 'Just the pages in sitemap.xml'],
          ['url', 'Just this page', 'One page'],
        ].map(([v, l, h]) => (
          <label
            key={v}
            className={cn(
              'cursor-pointer rounded-lg border p-3 text-sm',
              form.values.mode === v ? 'border-primary bg-primary/5' : 'border-border',
            )}
          >
            <input
              type="radio"
              name="mode"
              value={v}
              checked={form.values.mode === v}
              onChange={() => form.setValues((s) => ({ ...s, mode: v }))}
              className="sr-only"
            />
            <span className="block font-medium">{l}</span>
            <span className="text-xs text-muted-foreground">{h}</span>
          </label>
        ))}
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        {form.values.mode !== 'url' && (
          <Field label="Maximum pages" hint="Limited by your plan" error={form.errors.maxPages}>
            {(a) => <Input {...a} {...form.bind('maxPages')} type="number" min={1} max={1000} />}
          </Field>
        )}
        <Field label="Keep in sync" hint="Re-read automatically to pick up changes">
          {(a) => (
            <Select {...a} {...form.bind('resync')}>
              <option value="none">Don’t re-read</option>
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
            </Select>
          )}
        </Field>
      </div>
      <p className="text-xs text-muted-foreground">
        We respect robots.txt and only read pages on this website.
      </p>
    </form>
  );
}

function FilesForm({ onDone, base, kind = 'file' }) {
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState({});
  const inputRef = useRef(null);
  const accept = kind === 'catalog' ? '.csv,.xlsx' : '.pdf,.docx,.xlsx,.pptx,.csv,.txt,.md';
  const pick = (list) => setFiles((f) => [...f, ...Array.from(list ?? [])].slice(0, 20));
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    const errs = {};
    let ok = 0;
    for (const f of files) {
      try {
        await uploadRaw(`${base}/sources/upload?kind=${kind}`, f);
        ok++;
      } catch (err) {
        errs[f.name] = err.message;
      }
    }
    setErrors(errs);
    setBusy(false);
    if (ok) toast.success(`${ok} file${ok > 1 ? 's' : ''} uploaded. Reading now.`);
    if (!Object.keys(errs).length) onDone();
    else setFiles((fs) => fs.filter((f) => errs[f.name]));
  };
  return (
    <form id="add-source" onSubmit={submit} className="space-y-4">
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          pick(e.dataTransfer.files);
        }}
        className="flex w-full flex-col items-center gap-2 rounded-xl border-2 border-dashed border-border px-4 py-8 text-center hover:border-primary/50 hover:bg-primary/5"
      >
        <UploadCloud className="size-8 text-primary" aria-hidden />
        <span className="font-medium">Drop files here or click to choose</span>
        <span className="text-xs text-muted-foreground">
          {kind === 'catalog'
            ? 'CSV or Excel, first row = column names (Name, Price, Description…)'
            : 'PDF, DOCX, XLSX, PPTX, CSV, TXT or MD · up to 20 MB each'}
        </span>
      </button>
      <input
        ref={inputRef}
        type="file"
        multiple={kind !== 'catalog'}
        accept={accept}
        className="sr-only"
        onChange={(e) => pick(e.target.files)}
        aria-label="Choose files"
      />
      {files.length > 0 && (
        <ul className="divide-y divide-border rounded-lg border border-border text-sm">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="flex items-center gap-2 px-3 py-2">
              <FileUp className="size-4 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{f.name}</span>
              <span className="text-xs text-muted-foreground">
                {formatNumber(Math.ceil(f.size / 1024))} KB
              </span>
              {errors[f.name] && <span className="text-xs text-danger">{errors[f.name]}</span>}
              <button
                type="button"
                className="text-muted-foreground hover:text-danger"
                onClick={() => setFiles((fs) => fs.filter((_, j) => j !== i))}
                aria-label={`Remove ${f.name}`}
              >
                <Trash2 className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {busy && (
        <p className="text-sm text-muted-foreground" role="status">
          Uploading {files.length} file{files.length > 1 ? 's' : ''}…
        </p>
      )}
    </form>
  );
}

function TextForm({ onDone, base }) {
  const form = useForm(
    { title: '', text: '' },
    (v) => api.post(`${base}/sources`, { type: 'text', ...v }),
    { onSuccess: onDone, successMessage: 'Added. Your assistant is learning it now.' },
  );
  return (
    <form id="add-source" onSubmit={form.onSubmit} className="space-y-4" noValidate>
      <Field label="Title" error={form.errors.title}>
        {(a) => (
          <Input
            {...a}
            {...form.bind('title')}
            placeholder="e.g. Delivery and opening hours"
            autoFocus
          />
        )}
      </Field>
      <Field
        label="Text"
        error={form.errors.text}
        hint="Prices, policies, hours, directions: anything customers ask about."
      >
        {(a) => <Textarea {...a} {...form.bind('text')} rows={10} />}
      </Field>
    </form>
  );
}

function YoutubeForm({ onDone, base }) {
  const form = useForm(
    { url: '' },
    (v) => api.post(`${base}/sources`, { type: 'youtube', url: v.url }),
    { onSuccess: onDone, successMessage: 'Fetching the video’s captions.' },
  );
  return (
    <form id="add-source" onSubmit={form.onSubmit} className="space-y-4" noValidate>
      <Field
        label="YouTube video link"
        error={form.errors.url}
        hint="The video needs captions (auto-generated captions work)."
      >
        {(a) => (
          <Input
            {...a}
            {...form.bind('url')}
            placeholder="https://www.youtube.com/watch?v=…"
            autoFocus
          />
        )}
      </Field>
    </form>
  );
}

function AddKnowledgeDialog({ open, onClose, base }) {
  const [kind, setKind] = useState(null);
  const qc = useQueryClient();
  const { workspace } = useWorkspace();
  const close = () => {
    setKind(null);
    onClose();
  };
  const done = () => {
    qc.invalidateQueries({ queryKey: ['sources'] });
    qc.invalidateQueries({ queryKey: ['bot', workspace.id] });
    close();
  };
  const forms = {
    website: WebsiteForm,
    files: FilesForm,
    text: TextForm,
    youtube: YoutubeForm,
    catalog: (p) => <FilesForm {...p} kind="catalog" />,
  };
  const Form = kind ? forms[kind] : null;
  return (
    <Dialog
      open={open}
      onClose={close}
      size="lg"
      title={kind ? KINDS.find((k) => k.key === kind).label : 'Add knowledge'}
      description={kind ? undefined : 'Choose what your assistant should learn from.'}
      footer={
        kind && (
          <>
            <Button variant="outline" onClick={() => setKind(null)}>
              Back
            </Button>
            <Button type="submit" form="add-source">
              Add
            </Button>
          </>
        )
      }
    >
      {Form ? (
        <Form base={base} onDone={done} />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {KINDS.map((k) => (
            <button
              key={k.key}
              type="button"
              disabled={k.disabled}
              onClick={() => setKind(k.key)}
              className="flex items-start gap-3 rounded-xl border border-border p-4 text-left hover:border-primary/50 hover:bg-primary/5 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent"
            >
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                <k.icon className="size-5" aria-hidden />
              </span>
              <span>
                <span className="flex items-center gap-2 font-medium">
                  {k.label} {k.disabled && <Badge variant="secondary">Soon</Badge>}
                </span>
                <span className="text-sm text-muted-foreground">{k.hint}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </Dialog>
  );
}

function SourceDocuments({ base, source, onClose }) {
  const { data } = useQuery({
    queryKey: ['source', base, source?.id],
    queryFn: () => api.get(`${base}/sources/${source.id}`),
    enabled: Boolean(source),
  });
  return (
    <Dialog
      open={Boolean(source)}
      onClose={onClose}
      title={source?.title}
      description={
        source && `${source.typeLabel} · ${source.documents} documents · ${source.chunks} chunks`
      }
      size="lg"
    >
      {source?.error && (
        <Alert
          variant={source.status === 'failed' ? 'danger' : 'warning'}
          title={source.error}
          className="mb-4"
        />
      )}
      <ul className="divide-y divide-border rounded-lg border border-border text-sm">
        {(data?.documents ?? []).map((d, i) => (
          <li key={i} className="flex items-center gap-2 px-3 py-2">
            <span className="min-w-0 flex-1 truncate">{d.title || d.url}</span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {d.chunks} {d.chunks === 1 ? 'chunk' : 'chunks'}
            </span>
            {d.url && (
              <a
                href={d.url}
                target="_blank"
                rel="noreferrer noopener"
                className="text-muted-foreground hover:text-primary"
                aria-label="Open page"
              >
                <ExternalLink className="size-4" />
              </a>
            )}
          </li>
        ))}
        {data && data.documents.length === 0 && (
          <li className="px-3 py-6 text-center text-muted-foreground">No documents yet.</li>
        )}
      </ul>
    </Dialog>
  );
}

export default function Knowledge() {
  const { workspace } = useWorkspace();
  const { bot, limits } = useOutletContext();
  const base = `/w/${workspace.id}/bots/${bot.id}`;
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [viewing, setViewing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const query = useQuery({
    queryKey: ['sources', workspace.id, bot.id],
    queryFn: () => api.get(`${base}/sources`),
    refetchInterval: (q) =>
      q.state.data?.sources?.some((s) => ['queued', 'processing'].includes(s.status))
        ? 2500
        : false,
  });
  const sources = query.data?.sources ?? [];
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['sources', workspace.id, bot.id] });
    qc.invalidateQueries({ queryKey: ['bot', workspace.id, bot.id] });
  };
  const act = async (fn, msg) => {
    try {
      await fn();
      toast.success(msg);
      refresh();
    } catch (e) {
      toast.error(e.message);
    }
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-muted-foreground">
          {bot.chunks
            ? `${formatNumber(bot.sources)} sources · ${formatNumber(bot.chunks)} knowledge chunks · ${formatNumber(bot.qaPairs)} Q&A`
            : 'Teach your assistant about your business.'}
          {limits?.kb_pages
            ? ` · plan allows ${formatNumber(limits.kb_pages)} web pages and ${formatNumber(limits.kb_files)} files`
            : ''}
        </p>
        {canManage && (
          <Button onClick={() => setOpen(true)}>
            <Plus /> Add knowledge
          </Button>
        )}
      </div>
      <Card>
        {query.error ? (
          <div className="p-4">
            <ErrorState error={query.error} onRetry={query.refetch} />
          </div>
        ) : query.isLoading ? (
          <TableSkeleton rows={4} cols={3} />
        ) : sources.length === 0 ? (
          <div className="p-4">
            <EmptyState
              icon={BookOpen}
              title="Nothing learned yet"
              description="Add your website first: we’ll read your pages and learn your services, prices, hours and FAQs."
              action={
                canManage && (
                  <Button onClick={() => setOpen(true)}>
                    <Globe /> Add your website
                  </Button>
                )
              }
            />
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {sources.map((s) => {
              const Icon = SOURCE_ICONS[s.type] ?? BookOpen;
              return (
                <li
                  key={s.id}
                  className="flex flex-wrap items-center gap-3 px-4 py-3.5 sm:flex-nowrap"
                >
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
                    <Icon className="size-4" aria-hidden />
                  </span>
                  <button
                    type="button"
                    onClick={() => setViewing(s)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <p className="truncate text-sm font-medium hover:text-primary">{s.title}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {s.typeLabel} · {s.documents} {s.documents === 1 ? 'document' : 'documents'} ·{' '}
                      {s.chunks} {s.chunks === 1 ? 'chunk' : 'chunks'}
                      {s.lastSyncedAt ? ` · synced ${timeAgo(s.lastSyncedAt)}` : ''}
                      {s.resync !== 'none' ? ` · re-reads ${s.resync}` : ''}
                    </p>
                    {s.status === 'failed' && s.error && (
                      <p className="mt-0.5 text-xs text-danger">{s.error}</p>
                    )}
                  </button>
                  <SourceStatus source={s} />
                  {canManage && (
                    <Menu
                      label={`Actions for ${s.title}`}
                      trigger={({ toggle, ...aria }) => (
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={toggle}
                          {...aria}
                          aria-label={`Actions for ${s.title}`}
                        >
                          <MoreVertical />
                        </Button>
                      )}
                    >
                      {['url', 'sitemap', 'crawl', 'youtube'].includes(s.type) &&
                        !['queued', 'processing'].includes(s.status) && (
                          <MenuItem
                            onClick={() =>
                              act(
                                () => api.post(`${base}/sources/${s.id}/resync`),
                                'Re-reading now',
                              )
                            }
                          >
                            <RefreshCw /> Re-read now
                          </MenuItem>
                        )}
                      {['url', 'sitemap', 'crawl'].includes(s.type) &&
                        ['none', 'daily', 'weekly']
                          .filter((r) => r !== s.resync)
                          .map((r) => (
                            <MenuItem
                              key={r}
                              onClick={() =>
                                act(
                                  () => api.patch(`${base}/sources/${s.id}`, { resync: r }),
                                  'Sync schedule updated',
                                )
                              }
                            >
                              <RefreshCw /> {r === 'none' ? 'Stop auto re-reading' : `Re-read ${r}`}
                            </MenuItem>
                          ))}
                      <MenuItem onClick={() => setDeleting(s)} className="text-danger">
                        <Trash2 className="!text-danger" /> Remove
                      </MenuItem>
                    </Menu>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      {sources.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Added sources are processed in the background: read → split into chunks → indexed for
          search. Last change {formatDate(sources[0].createdAt, { time: true })}.
        </p>
      )}
      <AddKnowledgeDialog open={open} onClose={() => setOpen(false)} base={base} />
      <SourceDocuments base={base} source={viewing} onClose={() => setViewing(null)} />
      <ConfirmDialog
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        destructive
        title={`Remove ${deleting?.title}?`}
        description="Your assistant will forget everything it learned from this source."
        confirmLabel="Remove"
        onConfirm={() =>
          act(() => api.del(`${base}/sources/${deleting.id}`), 'Source removed').then(() =>
            setDeleting(null),
          )
        }
      />
    </div>
  );
}
