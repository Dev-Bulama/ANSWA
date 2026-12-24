import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Copy, ExternalLink, ImagePlus, RefreshCw, Sparkles, Store } from 'lucide-react';
import { api, uploadRaw } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, Input, Switch, Textarea } from '@/components/ui/form';

const SELLERS = [
  'retail',
  'online_store',
  'fashion',
  'bookstore',
  'electronics',
  'furniture',
  'pharmacy',
  'bakery',
  'agriculture',
];

/**
 * "Set up my store with AI" (D-198): the hosted shop becomes the business's own store (name, logo,
 * tagline), every product goes on it, and products added later wait for "Sync" (or go on by themselves).
 */
export default function StorefrontCard() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const key = ['storefront', workspace.id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/commerce/storefront`),
  });
  const [open, setOpen] = useState(false);
  const put = (r) => {
    qc.setQueryData(key, { store: r.store });
    qc.invalidateQueries({ queryKey: ['products', workspace.id] });
  };
  const sync = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/commerce/storefront/sync`),
    onSuccess: (r) => {
      put(r);
      toast.success(
        r.added
          ? `${r.added} product${r.added === 1 ? '' : 's'} added to your store`
          : 'Your store is up to date',
      );
    },
    onError: (e) => toast.error(e.message),
  });
  const auto = useMutation({
    mutationFn: (autoSync) => api.patch(`/w/${workspace.id}/commerce/storefront`, { autoSync }),
    onSuccess: put,
    onError: (e) => toast.error(e.message),
  });
  const s = q.data?.store;
  if (!s) return null;
  const copy = async () => {
    await navigator.clipboard?.writeText(s.url).catch(() => null);
    toast.success('Store link copied');
  };

  return (
    <Card className="min-w-0">
      <CardContent className="space-y-3 pt-5">
        {!s.setup ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-start gap-3">
              <Store className="mt-0.5 size-5 shrink-0 text-primary" />
              <div className="min-w-0">
                <p className="font-medium">
                  {SELLERS.includes(workspace.industry)
                    ? 'Get your online store ready'
                    : 'Your online store'}
                </p>
                <p className="text-sm text-muted-foreground">
                  Let the AI set up your store with your name, logo and a short welcome, and put
                  your {s.products} product{s.products === 1 ? '' : 's'} on it. Customers buy and
                  pay directly: use the link in Google Ads, Instagram and WhatsApp.
                </p>
              </div>
            </div>
            {canManage && (
              <Button className="shrink-0" onClick={() => setOpen(true)}>
                <Sparkles className="size-4" /> Set up my store with AI
              </Button>
            )}
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                {s.logoUrl ? (
                  <img
                    src={s.logoUrl}
                    alt=""
                    className="size-10 shrink-0 rounded-lg border border-border object-contain"
                  />
                ) : (
                  <Store className="size-6 shrink-0 text-primary" />
                )}
                <div className="min-w-0">
                  <p className="truncate font-medium">{s.name}</p>
                  <p className="truncate text-sm text-muted-foreground">
                    {s.listed} product{s.listed === 1 ? '' : 's'} on your store
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={copy}>
                  <Copy className="size-4" /> Copy link
                </Button>
                <a
                  href={s.url}
                  target="_blank"
                  rel="noreferrer"
                  className={buttonVariants({ variant: 'outline', size: 'sm' })}
                >
                  <ExternalLink className="size-4" /> Open store
                </a>
                {canManage && (
                  <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
                    Edit store
                  </Button>
                )}
              </div>
            </div>
            {s.waiting > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
                <p className="min-w-0 text-sm">
                  <b>
                    {s.waiting} new product{s.waiting === 1 ? '' : 's'}
                  </b>{' '}
                  not on your store yet: {s.waitingNames.slice(0, 3).join(', ')}
                  {s.waiting > 3 ? ` and ${s.waiting - 3} more` : ''}.
                </p>
                {canManage && (
                  <Button
                    size="sm"
                    className="shrink-0"
                    onClick={() => sync.mutate()}
                    loading={sync.isPending}
                  >
                    <RefreshCw className="size-4" /> Sync recently added products
                  </Button>
                )}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">✅ Every product is on your store.</p>
            )}
            {canManage && (
              <div className="flex items-center gap-3 text-sm">
                <Switch
                  label="Add new products to the store automatically"
                  checked={s.autoSync}
                  onChange={(x) => auto.mutate(x)}
                />
                <span className="text-muted-foreground">
                  Add new products to the store automatically (off: they wait for Sync)
                </span>
              </div>
            )}
          </>
        )}
      </CardContent>
      {open && <SetupDialog store={s} onClose={() => setOpen(false)} onDone={put} />}
    </Card>
  );
}

function SetupDialog({ store, onClose, onDone }) {
  const { workspace } = useWorkspace();
  const fileRef = useRef(null);
  const [v, setV] = useState({
    name: store.setup ? store.name : '',
    tagline: store.setup ? store.tagline : '',
    about: store.setup ? store.about : '',
    color: store.color ?? '',
    instructions: '',
    autoSync: store.autoSync,
  });
  const [logo, setLogo] = useState(store.logoUrl);
  const [uploading, setUploading] = useState(false);
  const set = (k) => (e) => setV((s) => ({ ...s, [k]: e.target.value }));
  const go = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/commerce/storefront/setup`, {
        name: v.name,
        tagline: v.tagline,
        about: v.about,
        color: /^#[0-9a-fA-F]{6}$/.test(v.color) ? v.color : null,
        instructions: v.instructions || undefined,
        autoSync: v.autoSync,
      }),
    onSuccess: (r) => {
      onDone(r);
      toast.success(
        r.store.setup && !store.setup
          ? `Your store is ready with ${r.store.listed} product${r.store.listed === 1 ? '' : 's'}`
          : 'Store updated',
      );
      onClose();
    },
    onError: (e) => toast.error(e.message),
  });
  const upload = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setUploading(true);
    try {
      const r = await uploadRaw(`/w/${workspace.id}/commerce/storefront/logo`, f);
      setLogo(r.store.logoUrl);
      onDone(r);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setUploading(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={store.setup ? 'Edit your store' : 'Set up my store with AI'}
      description="Leave anything empty and the AI writes it from your business and products. All your products go on the store, ready to buy."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => go.mutate()} loading={go.isPending}>
            <Sparkles className="size-4" /> {store.setup ? 'Save store' : 'Set up my store'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          {logo ? (
            <img
              src={logo}
              alt="Store logo"
              className="size-14 rounded-lg border border-border object-contain"
            />
          ) : (
            <div className="grid size-14 place-items-center rounded-lg border border-dashed border-border text-muted-foreground">
              <Store className="size-6" />
            </div>
          )}
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/svg+xml"
            className="hidden"
            aria-label="Store logo"
            onChange={upload}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => fileRef.current?.click()}
            loading={uploading}
          >
            <ImagePlus className="size-4" /> {logo ? 'Change logo' : 'Upload your logo'}
          </Button>
        </div>
        <Field
          label="Store name"
          optional
          hint={`Empty: “${workspace.name}” or a name the AI suggests.`}
        >
          {(a) => <Input {...a} value={v.name} onChange={set('name')} maxLength={80} />}
        </Field>
        <Field label="Tagline" optional>
          {(a) => (
            <Input
              {...a}
              value={v.tagline}
              onChange={set('tagline')}
              maxLength={160}
              placeholder="e.g. Fresh fashion, delivered across Lagos"
            />
          )}
        </Field>
        <Field label="Welcome text" optional>
          {(a) => (
            <Textarea {...a} rows={3} value={v.about} onChange={set('about')} maxLength={600} />
          )}
        </Field>
        <Field
          label="Brand colour"
          optional
          hint="A hex colour like #0f766e. Empty: your chat colour."
        >
          {(a) => (
            <Input
              {...a}
              value={v.color}
              onChange={set('color')}
              placeholder="#4f46e5"
              maxLength={7}
            />
          )}
        </Field>
        {!store.setup && (
          <Field label="Anything the AI should know?" optional>
            {(a) => (
              <Textarea
                {...a}
                rows={2}
                value={v.instructions}
                onChange={set('instructions')}
                maxLength={500}
                placeholder="e.g. We sell affordable children’s books and deliver nationwide"
              />
            )}
          </Field>
        )}
        <div className="flex items-center gap-3 text-sm">
          <Switch
            label="Add products I create later to the store automatically"
            checked={v.autoSync}
            onChange={(x) => setV((s) => ({ ...s, autoSync: x }))}
          />
          <span>Add products I create later to the store automatically</span>
        </div>
      </div>
    </Dialog>
  );
}
