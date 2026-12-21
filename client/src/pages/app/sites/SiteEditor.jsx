import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Copy,
  ExternalLink,
  ImagePlus,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { api, uploadRaw } from '@/lib/api';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Badge, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Menu, MenuItem } from '@/components/ui/menu';
import { copyText } from '@/pages/app/channels/common';
import { KIND_LABELS } from './Sites';

const ACTIONS = {
  chat: 'Open the chat',
  whatsapp: 'Open WhatsApp',
  shop: 'Go to my shop',
  booking: 'Book an appointment',
  call: 'Call me',
  form: 'Jump to the form',
  link: 'Another link',
};

/** Section types: label, blank value and the fields the editor shows. */
const TYPES = {
  hero: {
    label: 'Header (big headline)',
    blank: () => ({
      heading: '',
      subheading: '',
      image: '',
      button: { label: 'Chat with us', action: 'chat' },
      secondary: { label: '', action: 'whatsapp' },
    }),
  },
  features: {
    label: 'Benefits',
    blank: () => ({ heading: 'Why choose us', items: [{ title: '', text: '' }] }),
  },
  products: { label: 'My products', blank: () => ({ heading: 'Popular products', limit: 6 }) },
  pricing: {
    label: 'Prices / packages',
    blank: () => ({
      heading: 'Packages',
      items: [
        {
          name: '',
          price: '',
          period: '',
          features: [],
          button: { label: 'Get started', action: 'chat' },
          featured: false,
        },
      ],
    }),
  },
  testimonials: {
    label: 'What customers say',
    blank: () => ({ heading: 'What customers say', items: [{ quote: '', name: '' }] }),
  },
  faq: {
    label: 'Questions & answers',
    blank: () => ({ heading: 'Questions', items: [{ q: '', a: '' }] }),
  },
  gallery: { label: 'Photo gallery', blank: () => ({ heading: '', images: [] }) },
  text: { label: 'Text', blank: () => ({ heading: '', body: '' }) },
  cta: {
    label: 'Call to action',
    blank: () => ({
      heading: 'Ready to order?',
      text: '',
      button: { label: 'Chat with us', action: 'chat' },
    }),
  },
  form: {
    label: 'Contact form (leads)',
    blank: () => ({
      heading: 'Get in touch',
      text: 'Leave your details and we will contact you shortly.',
      button: 'Send',
      fields: ['name', 'phone', 'email', 'message'],
    }),
  },
  contact: { label: 'Contact buttons', blank: () => ({ heading: 'Contact us', address: '' }) },
};

const shortId = () => Math.random().toString(36).slice(2, 10).padEnd(8, '0');

export default function SiteEditor() {
  const { sitePageId } = useParams();
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const key = ['site-page', workspace.id, sitePageId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/sites/pages/${sitePageId}`),
  });
  const [page, setPage] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [openId, setOpenId] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [frameKey, setFrameKey] = useState(0);
  const server = q.data?.page;

  useEffect(() => {
    if (server && !dirty) setPage(server);
  }, [server, dirty]);

  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!page) return <Skeleton className="h-96 w-full" />;

  const edit = (patch) => {
    setPage((p) => ({ ...p, ...patch }));
    setDirty(true);
  };
  const setSection = (i, patch) =>
    edit({ sections: page.sections.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const move = (i, d) => {
    const next = [...page.sections];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    edit({ sections: next });
  };
  const addSection = (type) => {
    const s = { id: shortId(), type, ...TYPES[type].blank() };
    edit({ sections: [...page.sections, s] });
    setOpenId(s.id);
  };
  const after = (r, msg) => {
    qc.setQueryData(key, r);
    qc.invalidateQueries({ queryKey: ['site-pages', workspace.id] });
    setDirty(false);
    setPage(r.page);
    setFrameKey((k) => k + 1);
    if (msg) toast.success(msg);
  };
  const save = async () => {
    setBusy(true);
    try {
      const r = await api.patch(`/w/${workspace.id}/sites/pages/${page.id}`, {
        title: page.title,
        slug: page.slug,
        kind: page.kind,
        sections: page.sections,
        theme: page.theme,
        seo: page.seo,
        chatWidget: page.chatWidget,
      });
      after(r, 'Saved');
      return true;
    } catch (e) {
      toast.error(e.details?.fields?.slug ?? e.message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const publish = async (on) => {
    if (dirty && !(await save())) return;
    setBusy(true);
    try {
      const r = await api.post(`/w/${workspace.id}/sites/pages/${page.id}/publish`, {
        published: on,
      });
      after(r, on ? 'Your page is live' : 'Page taken offline');
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  const duplicate = async () => {
    try {
      const r = await api.post(`/w/${workspace.id}/sites/pages/${page.id}/duplicate`);
      toast.success('Copy created');
      navigate(wsPath(workspace, `sites/${r.page.id}`));
    } catch (e) {
      toast.error(e.message);
    }
  };
  const remove = async () => {
    setConfirmDelete(false);
    try {
      await api.del(`/w/${workspace.id}/sites/pages/${page.id}`);
      qc.invalidateQueries({ queryKey: ['site-pages', workspace.id] });
      toast.success('Page deleted');
      navigate(wsPath(workspace, 'sites'));
    } catch (e) {
      toast.error(e.message);
    }
  };
  const live = page.status === 'published';

  return (
    <div>
      <Link
        to={wsPath(workspace, 'sites')}
        className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> All pages
      </Link>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            {page.title}
            <Badge variant={live ? 'success' : 'secondary'}>{live ? 'Live' : 'Draft'}</Badge>
          </span>
        }
        description={live ? page.url : 'Not published yet: only you can see the preview.'}
        actions={
          <>
            <Button variant="outline" disabled={!dirty || busy} onClick={save}>
              Save
            </Button>
            {live ? (
              <>
                <Button variant="outline" onClick={() => copyText(page.url, 'Link copied')}>
                  <Copy className="size-4" /> Copy link
                </Button>
                <Button variant="outline" disabled={busy} onClick={() => publish(false)}>
                  Unpublish
                </Button>
              </>
            ) : (
              <Button disabled={busy} onClick={() => publish(true)}>
                Publish
              </Button>
            )}
          </>
        }
      />
      {live && dirty && (
        <p className="-mt-3 mb-4 text-sm text-warning">
          Unsaved changes. Visitors see the last saved version.
        </p>
      )}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Sections</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {page.sections.map((s, i) => (
                <div key={s.id} className="rounded-lg border border-border">
                  <div className="flex min-w-0 items-center gap-1 p-2">
                    <button
                      type="button"
                      className="min-w-0 flex-1 truncate rounded px-2 py-1 text-left text-sm font-medium hover:bg-muted"
                      aria-expanded={openId === s.id}
                      onClick={() => setOpenId(openId === s.id ? null : s.id)}
                    >
                      {TYPES[s.type]?.label ?? s.type}
                      {s.heading ? (
                        <span className="font-normal text-muted-foreground"> · {s.heading}</span>
                      ) : null}
                    </button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Move up"
                      disabled={i === 0}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUp className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Move down"
                      disabled={i === page.sections.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Remove section"
                      onClick={() => edit({ sections: page.sections.filter((_, j) => j !== i) })}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                  {openId === s.id && (
                    <div className="border-t border-border p-3">
                      <SectionForm section={s} onChange={(patch) => setSection(i, patch)} />
                    </div>
                  )}
                </div>
              ))}
              <Menu
                label="Add a section"
                align="start"
                trigger={({ toggle, ...aria }) => (
                  <Button variant="outline" size="sm" onClick={toggle} {...aria}>
                    <Plus className="size-4" /> Add a section
                  </Button>
                )}
              >
                {Object.entries(TYPES).map(([t, d]) => (
                  <MenuItem key={t} onClick={() => addSection(t)}>
                    {d.label}
                  </MenuItem>
                ))}
              </Menu>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Page settings</CardTitle>
            </CardHeader>
            <CardContent className="grid min-w-0 gap-3 sm:grid-cols-2">
              <Field label="Page name">
                {(p) => (
                  <Input
                    {...p}
                    value={page.title}
                    onChange={(e) => edit({ title: e.target.value })}
                  />
                )}
              </Field>
              <Field label="Address" hint={`${page.url.replace(/\/p\/.*$/, '')}/p/${page.slug}`}>
                {(p) => (
                  <Input
                    {...p}
                    value={page.slug}
                    onChange={(e) => edit({ slug: e.target.value.toLowerCase() })}
                  />
                )}
              </Field>
              <Field label="Type">
                {(p) => (
                  <Select {...p} value={page.kind} onChange={(e) => edit({ kind: e.target.value })}>
                    {Object.entries(KIND_LABELS).map(([k, l]) => (
                      <option key={k} value={k}>
                        {l}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Colour">
                <div className="flex gap-2">
                  <input
                    type="color"
                    aria-label="Colour"
                    className="h-9 w-12 cursor-pointer rounded border border-input bg-card"
                    value={page.theme.color || '#4f46e5'}
                    onChange={(e) => edit({ theme: { ...page.theme, color: e.target.value } })}
                  />
                  <Select
                    aria-label="Font"
                    value={page.theme.font || 'system'}
                    onChange={(e) => edit({ theme: { ...page.theme, font: e.target.value } })}
                  >
                    <option value="system">Clean</option>
                    <option value="serif">Classic</option>
                    <option value="rounded">Friendly</option>
                  </Select>
                </div>
              </Field>
              <Field label="Search title" optional hint="What Google shows (up to 70 characters)">
                {(p) => (
                  <Input
                    {...p}
                    maxLength={70}
                    value={page.seo.title ?? ''}
                    onChange={(e) => edit({ seo: { ...page.seo, title: e.target.value } })}
                  />
                )}
              </Field>
              <Field label="Search description" optional hint="Up to 170 characters">
                {(p) => (
                  <Input
                    {...p}
                    maxLength={170}
                    value={page.seo.description ?? ''}
                    onChange={(e) => edit({ seo: { ...page.seo, description: e.target.value } })}
                  />
                )}
              </Field>
              <div className="space-y-3 sm:col-span-2">
                <label className="flex items-center gap-3 text-sm">
                  <Switch
                    checked={Boolean(page.theme.dark)}
                    onChange={(v) => edit({ theme: { ...page.theme, dark: v } })}
                    label="Dark background"
                  />
                  <span>Dark background</span>
                </label>
                <label className="flex items-center gap-3 text-sm">
                  <Switch
                    checked={page.chatWidget}
                    onChange={(v) => edit({ chatWidget: v })}
                    label="Show the chat bubble (your AI assistant answers visitors)"
                  />
                  <span>Show the chat bubble (your AI assistant answers visitors)</span>
                </label>
              </div>
              <div className="flex flex-wrap gap-2 sm:col-span-2">
                <Button variant="outline" size="sm" onClick={duplicate}>
                  <Copy className="size-4" /> Duplicate
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-danger"
                  onClick={() => setConfirmDelete(true)}
                >
                  <Trash2 className="size-4" /> Delete page
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>

        <Card className="min-w-0 overflow-hidden xl:sticky xl:top-4 xl:self-start">
          <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2">
            <span className="text-sm font-medium">Preview{dirty ? ' (save to update)' : ''}</span>
            <a
              href={server.previewUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-sm text-primary hover:underline"
            >
              Open <ExternalLink className="size-3.5" />
            </a>
          </div>
          <iframe
            key={frameKey}
            title="Page preview"
            src={server.previewUrl}
            className="h-[70vh] w-full bg-white"
          />
        </Card>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={`Delete “${page.title}”?`}
        description="The link stops working. Leads it collected stay in Contacts."
        confirmLabel="Delete"
        destructive
        onConfirm={remove}
      />
    </div>
  );
}

function ButtonFields({ value = {}, onChange, label = 'Button' }) {
  return (
    <div className="grid min-w-0 gap-2 sm:grid-cols-2">
      <Field label={`${label} text`} optional>
        {(p) => (
          <Input
            {...p}
            value={value.label ?? ''}
            onChange={(e) => onChange({ ...value, label: e.target.value })}
          />
        )}
      </Field>
      <Field label="When tapped">
        {(p) => (
          <Select
            {...p}
            value={value.action ?? 'chat'}
            onChange={(e) => onChange({ ...value, action: e.target.value })}
          >
            {Object.entries(ACTIONS).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {value.action === 'link' && (
        <Field label="Link" className="sm:col-span-2">
          {(p) => (
            <Input
              {...p}
              placeholder="https://"
              value={value.url ?? ''}
              onChange={(e) => onChange({ ...value, url: e.target.value })}
            />
          )}
        </Field>
      )}
    </div>
  );
}

function ImageField({ value, onChange, label = 'Image' }) {
  const { workspace } = useWorkspace();
  const ref = useRef(null);
  const [busy, setBusy] = useState(false);
  const pick = async (f) => {
    if (!f) return;
    setBusy(true);
    try {
      const r = await uploadRaw(`/w/${workspace.id}/sites/images`, f);
      onChange(r.file.url);
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
      if (ref.current) ref.current.value = '';
    }
  };
  return (
    <Field label={label} optional>
      <div className="flex min-w-0 items-center gap-2">
        {value ? (
          <img src={value} alt="" className="size-12 shrink-0 rounded object-cover" />
        ) : null}
        <Button variant="outline" size="sm" loading={busy} onClick={() => ref.current?.click()}>
          <ImagePlus className="size-4" /> {value ? 'Change' : 'Upload'}
        </Button>
        {value && (
          <Button variant="ghost" size="sm" onClick={() => onChange('')}>
            Remove
          </Button>
        )}
        <input
          ref={ref}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="hidden"
          onChange={(e) => pick(e.target.files?.[0])}
        />
      </div>
    </Field>
  );
}

/** A repeatable list of small objects (benefits, FAQ, testimonials, packages). */
function Items({ items, blank, render, onChange, addLabel }) {
  return (
    <div className="space-y-2">
      {items.map((it, i) => (
        <div key={i} className="relative rounded-lg bg-muted/40 p-3 pr-10">
          <Button
            variant="ghost"
            size="icon"
            className="absolute right-1 top-1"
            aria-label="Remove"
            onClick={() => onChange(items.filter((_, j) => j !== i))}
          >
            <X className="size-4" />
          </Button>
          {render(it, (patch) => onChange(items.map((x, j) => (j === i ? { ...x, ...patch } : x))))}
        </div>
      ))}
      <Button variant="outline" size="sm" onClick={() => onChange([...items, blank()])}>
        <Plus className="size-4" /> {addLabel}
      </Button>
    </div>
  );
}

function SectionForm({ section: s, onChange }) {
  const heading = (
    <Field label="Heading" optional>
      {(p) => (
        <Input
          {...p}
          value={s.heading ?? ''}
          onChange={(e) => onChange({ heading: e.target.value })}
        />
      )}
    </Field>
  );
  switch (s.type) {
    case 'hero':
      return (
        <div className="space-y-3">
          {heading}
          <Field label="Text under the heading" optional>
            {(p) => (
              <Textarea
                {...p}
                rows={2}
                value={s.subheading ?? ''}
                onChange={(e) => onChange({ subheading: e.target.value })}
              />
            )}
          </Field>
          <ImageField value={s.image} onChange={(image) => onChange({ image })} />
          <ButtonFields value={s.button} onChange={(button) => onChange({ button })} />
          <ButtonFields
            label="Second button"
            value={s.secondary}
            onChange={(secondary) => onChange({ secondary })}
          />
        </div>
      );
    case 'features':
      return (
        <div className="space-y-3">
          {heading}
          <Items
            items={s.items ?? []}
            blank={() => ({ title: '', text: '' })}
            addLabel="Add a benefit"
            onChange={(items) => onChange({ items })}
            render={(it, set) => (
              <div className="space-y-2">
                <Input
                  placeholder="Title"
                  value={it.title}
                  onChange={(e) => set({ title: e.target.value })}
                />
                <Textarea
                  rows={2}
                  placeholder="A sentence or two"
                  value={it.text}
                  onChange={(e) => set({ text: e.target.value })}
                />
              </div>
            )}
          />
        </div>
      );
    case 'products':
      return (
        <div className="space-y-3">
          {heading}
          <Field label="How many" hint="Your most popular active products, with photos and prices.">
            {(p) => (
              <Select
                {...p}
                value={s.limit ?? 6}
                onChange={(e) => onChange({ limit: Number(e.target.value) })}
              >
                {[3, 4, 6, 8, 12].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
      );
    case 'pricing':
      return (
        <div className="space-y-3">
          {heading}
          <Items
            items={s.items ?? []}
            blank={() => TYPES.pricing.blank().items[0]}
            addLabel="Add a package"
            onChange={(items) => onChange({ items })}
            render={(it, set) => (
              <div className="space-y-2">
                <div className="grid min-w-0 gap-2 sm:grid-cols-3">
                  <Input
                    placeholder="Name"
                    value={it.name}
                    onChange={(e) => set({ name: e.target.value })}
                  />
                  <Input
                    placeholder="₦25,000"
                    value={it.price}
                    onChange={(e) => set({ price: e.target.value })}
                  />
                  <Input
                    placeholder="per month"
                    value={it.period}
                    onChange={(e) => set({ period: e.target.value })}
                  />
                </div>
                <Textarea
                  rows={3}
                  placeholder="What's included, one per line"
                  value={(it.features ?? []).join('\n')}
                  onChange={(e) => set({ features: e.target.value.split('\n').slice(0, 12) })}
                  onBlur={(e) =>
                    set({
                      features: e.target.value
                        .split('\n')
                        .map((x) => x.trim())
                        .filter(Boolean),
                    })
                  }
                />
                <ButtonFields value={it.button} onChange={(button) => set({ button })} />
                <label className="flex items-center gap-3 text-sm">
                  <Switch
                    checked={Boolean(it.featured)}
                    onChange={(featured) => set({ featured })}
                    label="Highlight this one"
                  />
                  <span>Highlight this one</span>
                </label>
              </div>
            )}
          />
        </div>
      );
    case 'testimonials':
      return (
        <div className="space-y-3">
          {heading}
          <Items
            items={s.items ?? []}
            blank={() => ({ quote: '', name: '' })}
            addLabel="Add a review"
            onChange={(items) => onChange({ items })}
            render={(it, set) => (
              <div className="space-y-2">
                <Textarea
                  rows={2}
                  placeholder="What they said"
                  value={it.quote}
                  onChange={(e) => set({ quote: e.target.value })}
                />
                <Input
                  placeholder="Their name"
                  value={it.name}
                  onChange={(e) => set({ name: e.target.value })}
                />
              </div>
            )}
          />
          <p className="text-xs text-muted-foreground">
            Use real reviews only, with the customer’s permission.
          </p>
        </div>
      );
    case 'faq':
      return (
        <div className="space-y-3">
          {heading}
          <Items
            items={s.items ?? []}
            blank={() => ({ q: '', a: '' })}
            addLabel="Add a question"
            onChange={(items) => onChange({ items })}
            render={(it, set) => (
              <div className="space-y-2">
                <Input
                  placeholder="Question"
                  value={it.q}
                  onChange={(e) => set({ q: e.target.value })}
                />
                <Textarea
                  rows={2}
                  placeholder="Answer"
                  value={it.a}
                  onChange={(e) => set({ a: e.target.value })}
                />
              </div>
            )}
          />
        </div>
      );
    case 'gallery':
      return (
        <div className="space-y-3">
          {heading}
          <div className="flex flex-wrap gap-2">
            {(s.images ?? []).map((u, i) => (
              <div key={u + i} className="relative">
                <img src={u} alt="" className="size-20 rounded object-cover" />
                <button
                  type="button"
                  aria-label="Remove photo"
                  className="absolute -right-1 -top-1 rounded-full bg-card p-0.5 shadow"
                  onClick={() => onChange({ images: s.images.filter((_, j) => j !== i) })}
                >
                  <X className="size-3.5" />
                </button>
              </div>
            ))}
          </div>
          {(s.images ?? []).length < 12 && (
            <ImageField
              label="Add a photo"
              value=""
              onChange={(u) => u && onChange({ images: [...(s.images ?? []), u] })}
            />
          )}
        </div>
      );
    case 'text':
      return (
        <div className="space-y-3">
          {heading}
          <Field label="Text">
            {(p) => (
              <Textarea
                {...p}
                rows={6}
                value={s.body ?? ''}
                onChange={(e) => onChange({ body: e.target.value })}
              />
            )}
          </Field>
        </div>
      );
    case 'cta':
      return (
        <div className="space-y-3">
          {heading}
          <Field label="Text" optional>
            {(p) => (
              <Input
                {...p}
                value={s.text ?? ''}
                onChange={(e) => onChange({ text: e.target.value })}
              />
            )}
          </Field>
          <ButtonFields value={s.button} onChange={(button) => onChange({ button })} />
        </div>
      );
    case 'form':
      return (
        <div className="space-y-3">
          {heading}
          <Field label="Text" optional>
            {(p) => (
              <Input
                {...p}
                value={s.text ?? ''}
                onChange={(e) => onChange({ text: e.target.value })}
              />
            )}
          </Field>
          <Field label="Button text">
            {(p) => (
              <Input
                {...p}
                value={s.button ?? ''}
                onChange={(e) => onChange({ button: e.target.value })}
              />
            )}
          </Field>
          <fieldset className="min-w-0">
            <legend className="mb-1 text-sm font-medium">Ask for</legend>
            <div className="flex flex-wrap gap-4">
              {['name', 'phone', 'email', 'message'].map((f) => (
                <label key={f} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={(s.fields ?? []).includes(f)}
                    disabled={f === 'name'}
                    onChange={(e) =>
                      onChange({
                        fields: e.target.checked
                          ? [...(s.fields ?? []), f]
                          : (s.fields ?? []).filter((x) => x !== f),
                      })
                    }
                  />
                  {f[0].toUpperCase() + f.slice(1)}
                </label>
              ))}
            </div>
          </fieldset>
          <p className="text-xs text-muted-foreground">
            Each submission becomes a contact and a lead. Your speed-to-lead settings (instant text
            or call) apply.
          </p>
        </div>
      );
    case 'contact':
      return (
        <div className="space-y-3">
          {heading}
          <Field label="Address" optional>
            {(p) => (
              <Input
                {...p}
                value={s.address ?? ''}
                onChange={(e) => onChange({ address: e.target.value })}
              />
            )}
          </Field>
          <p className="text-xs text-muted-foreground">
            Shows the ways to reach you that are set up: WhatsApp, chat, phone, bookings and shop.
          </p>
        </div>
      );
    default:
      return null;
  }
}
