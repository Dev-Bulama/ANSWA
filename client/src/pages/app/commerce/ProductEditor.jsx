import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowLeft,
  BookOpen,
  ImagePlus,
  Link2,
  Plus,
  Share2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api, uploadRaw } from '@/lib/api';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Alert, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { toMajorInput, toMinor } from './common';
import {
  UTILITY_DEFAULT,
  UTILITY_PRESETS,
  UtilityCard,
  utilityToBody,
  utilityToForm,
} from './UtilitySettings';

const EMPTY = {
  name: '',
  description: '',
  kind: 'physical',
  buyMode: 'auto',
  price: '',
  compareAt: '',
  sku: '',
  categoryId: '',
  trackStock: false,
  stock: '',
  images: [],
  options: [],
  variants: [],
  attributes: [],
  status: 'active',
  utility: UTILITY_DEFAULT,
};

// D-197: book formats. The option values decide the format; eBook/audiobook are downloaded after payment.
export function formatOf(name) {
  const n = String(name ?? '');
  if (/audio/i.test(n)) return 'audiobook';
  if (/e-?book|pdf|epub|soft ?copy|digital|kindle/i.test(n)) return 'ebook';
  if (/hard ?cover|hardback/i.test(n)) return 'hardcover';
  if (/paper ?back|print|physical|hard ?copy/i.test(n)) return 'paperback';
  return null;
}
const DIGITAL = ['ebook', 'audiobook'];
const sizeLabel = (b) =>
  b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.ceil(b / 1024)} KB`;

/** "?preset=electricity" from "Sell tokens, airtime & data". */
function presetState(key) {
  const p = UTILITY_PRESETS[key];
  if (!p) return EMPTY;
  const options = p.options ?? [];
  const names = options.length ? options[0].values.split(',').map((x) => x.trim()) : [];
  return {
    ...EMPTY,
    kind: 'utility',
    name: p.name,
    description: p.description,
    price: p.prices?.[0] ?? '',
    options,
    variants: names.map((n, i) => ({
      name: n,
      values: { [options[0].name]: n },
      price: p.prices?.[i] ?? '',
      sku: '',
      stock: '',
    })),
    utility: { ...UTILITY_DEFAULT, ...p.utility },
  };
}

function combos(options) {
  return options.reduce(
    (acc, o) => acc.flatMap((a) => o.values.map((v) => ({ ...a, [o.name]: v }))),
    [{}],
  );
}

export default function ProductEditor() {
  const { productId } = useParams();
  const isNew = !productId || productId === 'new';
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const fileRef = useRef(null);
  const [v, setV] = useState(() => (isNew ? presetState(params.get('preset')) : EMPTY));
  const utility = v.kind === 'utility';
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [archive, setArchive] = useState(false);
  const [newCat, setNewCat] = useState('');
  const q = useQuery({
    queryKey: ['product', workspace.id, productId],
    queryFn: () => api.get(`/w/${workspace.id}/products/${productId}`),
    enabled: !isNew,
  });
  const storeQ = useQuery({
    queryKey: ['storefront', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/commerce/storefront`),
  });
  const cats = useQuery({
    queryKey: ['product-categories', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/product-categories`),
  });
  useEffect(() => {
    const p = q.data?.product;
    if (!p) return;
    setV({
      name: p.name,
      description: p.description ?? '',
      kind: p.kind,
      buyMode: p.buyMode ?? 'auto',
      price: toMajorInput(p.price),
      compareAt: toMajorInput(p.compareAt),
      sku: p.sku ?? '',
      categoryId: p.category?.id ?? '',
      trackStock: p.trackStock,
      stock: p.stock ?? '',
      images: p.imageRefs.map((r, i) => ({ fileId: r.fileId, url: r.url, preview: p.images[i] })),
      options: p.options.map((o) => ({ name: o.name, values: o.values.join(', ') })),
      variants: p.variants.map((x) => ({
        id: x.id,
        name: x.name,
        values: x.values,
        price: x.price === p.price ? '' : toMajorInput(x.price),
        sku: x.sku ?? '',
        stock: x.stock ?? '',
        format: x.format,
        file: x.file,
      })),
      file: p.file,
      attributes: Object.entries(p.attributes).map(([k, val]) => ({ k, v: val })),
      status: p.status,
      utility: utilityToForm(p.utility),
    });
  }, [q.data]);
  const set = (k) => (e) => setV((s) => ({ ...s, [k]: e?.target ? e.target.value : e }));

  const generate = () => {
    const opts = v.options
      .map((o) => ({
        name: o.name.trim(),
        values: o.values
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean),
      }))
      .filter((o) => o.name && o.values.length);
    const next = combos(opts).map((vals) => {
      const name = Object.values(vals).join(' / ');
      const old = v.variants.find((x) => x.name === name);
      const format = formatOf(name);
      return old
        ? { ...old, format }
        : { name, values: vals, price: '', sku: '', stock: '', format };
    });
    setV((s) => ({ ...s, variants: opts.length ? next : [] }));
  };

  const upload = async (e) => {
    const files = [...(e.target.files ?? [])].slice(0, 10 - v.images.length);
    e.target.value = '';
    setUploading(true);
    try {
      for (const f of files) {
        const r = await uploadRaw(`/w/${workspace.id}/products/images`, f);
        setV((s) => ({ ...s, images: [...s.images, { fileId: r.file.id, preview: r.file.url }] }));
      }
    } catch (err) {
      toast.error(err.message);
    } finally {
      setUploading(false);
    }
  };

  const save = async (e) => {
    e?.preventDefault();
    setSaving(true);
    setErrors({});
    let categoryId = v.categoryId || null;
    try {
      if (newCat.trim()) {
        const r = await api.post(`/w/${workspace.id}/product-categories`, { name: newCat.trim() });
        categoryId = r.category.id;
        setNewCat('');
        qc.invalidateQueries({ queryKey: ['product-categories', workspace.id] });
      }
      const body = {
        name: v.name,
        description: v.description || null,
        kind: v.kind,
        buyMode: v.buyMode,
        utility: utility ? utilityToBody(v.utility) : null,
        price:
          utility && v.utility.amountMode === 'custom' && !v.variants.length
            ? toMinor(v.utility.min || 0)
            : toMinor(v.price),
        compareAt: v.compareAt ? toMinor(v.compareAt) : null,
        sku: v.sku || null,
        categoryId,
        trackStock: utility ? false : v.trackStock,
        stock: !utility && v.trackStock && !v.variants.length ? Number(v.stock || 0) : null,
        images: v.images.map((i) => (i.fileId ? { fileId: i.fileId } : { url: i.url })),
        options: v.options
          .map((o) => ({
            name: o.name.trim(),
            values: o.values
              .split(',')
              .map((x) => x.trim())
              .filter(Boolean),
          }))
          .filter((o) => o.name && o.values.length),
        variants: v.variants.map((x) => ({
          id: x.id,
          name: x.name,
          values: x.values,
          sku: x.sku || null,
          price: x.price === '' ? null : toMinor(x.price),
          stock: v.trackStock ? Number(x.stock || 0) : null,
          format: x.format ?? null,
        })),
        attributes: Object.fromEntries(
          v.attributes.filter((a) => a.k.trim()).map((a) => [a.k.trim(), a.v]),
        ),
        status: v.status,
      };
      const r = isNew
        ? await api.post(`/w/${workspace.id}/products`, body)
        : await api.put(`/w/${workspace.id}/products/${productId}`, body);
      qc.invalidateQueries({ queryKey: ['products', workspace.id] });
      qc.setQueryData(['product', workspace.id, r.product.id], { product: r.product });
      toast.success(isNew ? 'Product added' : 'Saved');
      if (isNew) navigate(wsPath(workspace, `orders/products/${r.product.id}`), { replace: true });
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  // D-197: the file a buyer downloads (one per eBook/audiobook format, or the whole digital product).
  const [sending, setSending] = useState(null);
  const uploadDownload = async (file, variantId = null) => {
    if (!file) return;
    setSending(variantId ?? 'product');
    try {
      const r = await uploadRaw(
        `/w/${workspace.id}/products/${productId}/download${variantId ? `?variantId=${variantId}` : ''}`,
        file,
      );
      qc.setQueryData(['product', workspace.id, productId], { product: r.product });
      toast.success('File added. Buyers can download it after paying.');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSending(null);
    }
  };
  const asBook = () =>
    setV((s) => ({
      ...s,
      options: [{ name: 'Format', values: 'Paperback, eBook, Audiobook' }],
      variants: ['Paperback', 'eBook', 'Audiobook'].map((name) => ({
        name,
        values: { Format: name },
        price: '',
        sku: '',
        stock: '',
        format: formatOf(name),
      })),
    }));
  const hasDigital = v.variants.some((x) => DIGITAL.includes(x.format));
  const isBookstore = workspace.industry === 'bookstore';

  const doArchive = async () => {
    await api.del(`/w/${workspace.id}/products/${productId}`);
    qc.invalidateQueries({ queryKey: ['products', workspace.id] });
    toast.success('Product removed');
    navigate(wsPath(workspace, 'orders/products'));
  };

  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!isNew && q.isLoading) return <Skeleton className="h-96 rounded-xl" />;
  const p = q.data?.product;
  return (
    <form onSubmit={save} noValidate>
      <Link
        to={wsPath(workspace, 'orders/products')}
        className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Products
      </Link>
      <PageHeader
        title={isNew ? 'Add a product' : v.name || 'Product'}
        actions={
          <>
            {!isNew && p?.status === 'active' && storeQ.data?.store && (
              <Button
                type="button"
                variant="outline"
                title={
                  storeQ.data.store.setup && !p.onStore
                    ? 'Sync this product to your store first'
                    : 'Use it in ads and posts: it opens this product on your store'
                }
                disabled={storeQ.data.store.setup && !p.onStore}
                onClick={async () => {
                  await navigator.clipboard
                    ?.writeText(`${storeQ.data.store.url}/p/${p.id}`)
                    .catch(() => null);
                  toast.success('Product link copied');
                }}
              >
                <Link2 className="size-4" /> Copy product link
              </Button>
            )}
            {!isNew && p?.status === 'active' && storeQ.data?.store?.url && (
              <Button
                type="button"
                variant="outline"
                disabled={storeQ.data.store.setup && !p.onStore}
                onClick={() =>
                  window.open(
                    `https://wa.me/?text=${encodeURIComponent(`${p.name} ${storeQ.data.store.url}/p/${p.id}`)}`,
                    '_blank',
                    'noopener',
                  )
                }
              >
                <Share2 className="size-4" /> Share on WhatsApp
              </Button>
            )}
            {!isNew && (
              <Button
                type="button"
                variant="outline"
                className="text-danger"
                onClick={() => setArchive(true)}
              >
                <Trash2 className="size-4" /> Remove
              </Button>
            )}
            <Button type="submit" loading={saving}>
              {isNew ? 'Add product' : 'Save'}
            </Button>
          </>
        }
      />
      {p?.waitingForRestock > 0 && (
        <Alert
          variant="info"
          title={`${p.waitingForRestock} customer${p.waitingForRestock === 1 ? ' is' : 's are'} waiting for this to come back`}
          className="mb-4"
        >
          When you add stock we’ll message them automatically.
        </Alert>
      )}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
        <div className="min-w-0 space-y-4">
          <Card>
            <CardContent className="space-y-4 pt-5">
              <Field label="Name" error={errors.name}>
                {(a) => <Input {...a} value={v.name} onChange={set('name')} autoFocus={isNew} />}
              </Field>
              <Field
                label="Description"
                optional
                hint="Your assistant uses this to answer questions."
                error={errors.description}
              >
                {(a) => (
                  <Textarea {...a} rows={4} value={v.description} onChange={set('description')} />
                )}
              </Field>
              <div>
                <p className="mb-2 text-sm font-medium">Photos</p>
                <div className="flex flex-wrap gap-2">
                  {v.images.map((img, i) => (
                    <div
                      key={i}
                      className="relative size-24 overflow-hidden rounded-lg border border-border bg-muted"
                    >
                      <img src={img.preview ?? img.url} alt="" className="size-full object-cover" />
                      <button
                        type="button"
                        aria-label={`Remove photo ${i + 1}`}
                        className="absolute right-1 top-1 rounded-full bg-black/60 p-0.5 text-white"
                        onClick={() =>
                          setV((s) => ({ ...s, images: s.images.filter((_, j) => j !== i) }))
                        }
                      >
                        <X className="size-3.5" />
                      </button>
                    </div>
                  ))}
                  {v.images.length < 10 && (
                    <button
                      type="button"
                      className="grid size-24 place-items-center rounded-lg border border-dashed border-border text-muted-foreground hover:bg-muted"
                      onClick={() => fileRef.current?.click()}
                      aria-label="Add photos"
                      disabled={uploading}
                    >
                      <ImagePlus className="size-6" />
                    </button>
                  )}
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    multiple
                    className="sr-only"
                    onChange={upload}
                    tabIndex={-1}
                  />
                </div>
              </div>
            </CardContent>
          </Card>
          {utility && (
            <UtilityCard
              workspace={workspace}
              value={v.utility}
              onChange={(u) => setV((s) => ({ ...s, utility: u }))}
              errors={errors}
              hasPlans={v.variants.length > 0}
              onPlans={(plans) => {
                const name = v.utility.service === 'cable' ? 'Package' : 'Plan';
                setV((s) => ({
                  ...s,
                  price: toMajorInput(plans[0].amount),
                  options: [{ name, values: plans.map((x) => x.name).join(', ') }],
                  variants: plans.map((x) => ({
                    name: x.name,
                    values: { [name]: x.name },
                    price: toMajorInput(x.amount),
                    sku: x.code,
                    stock: '',
                  })),
                  utility: { ...s.utility, amountMode: 'fixed' },
                }));
                toast.success(`${plans.length} plans loaded`);
              }}
            />
          )}
          {(!utility || v.utility.amountMode === 'fixed') && (
            <Card>
              <CardHeader>
                <CardTitle>Price</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-4 sm:grid-cols-3">
                <Field label={`Price (${workspace.currency ?? 'NGN'})`} error={errors.price}>
                  {(a) => (
                    <Input
                      {...a}
                      inputMode="decimal"
                      value={v.price}
                      onChange={set('price')}
                      placeholder="0"
                    />
                  )}
                </Field>
                <Field
                  label="Compare-at price"
                  optional
                  hint="Shown crossed out"
                  error={errors.compareAt}
                >
                  {(a) => (
                    <Input
                      {...a}
                      inputMode="decimal"
                      value={v.compareAt}
                      onChange={set('compareAt')}
                    />
                  )}
                </Field>
                <Field label="SKU" optional error={errors.sku}>
                  {(a) => <Input {...a} value={v.sku} onChange={set('sku')} />}
                </Field>
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle>{utility ? 'Plans' : 'Options'}</CardTitle>
              <CardDescription>
                {utility
                  ? 'Data bundles, TV packages or PIN values. Each plan has its own price; for automatic delivery its SKU is the provider’s plan code. Leave empty if the customer types the amount.'
                  : 'Sizes, colours, portions… Each combination becomes an option customers pick.'}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {!utility && (isBookstore || hasDigital) && !v.options.length && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-border p-3">
                  <p className="min-w-0 text-sm text-muted-foreground">
                    A book? Sell it as a paperback (delivered), eBook and audiobook (downloaded
                    right after payment).
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="shrink-0"
                    onClick={asBook}
                  >
                    <BookOpen className="size-4" /> Sell as a book
                  </Button>
                </div>
              )}
              {v.options.map((o, i) => (
                <div key={i} className="grid gap-2 sm:grid-cols-[10rem_minmax(0,1fr)_auto]">
                  <Input
                    aria-label={`Option ${i + 1} name`}
                    placeholder="Size"
                    value={o.name}
                    onChange={(e) =>
                      setV((s) => ({
                        ...s,
                        options: s.options.map((x, j) =>
                          j === i ? { ...x, name: e.target.value } : x,
                        ),
                      }))
                    }
                  />
                  <Input
                    aria-label={`Option ${i + 1} values`}
                    placeholder="S, M, L"
                    value={o.values}
                    onChange={(e) =>
                      setV((s) => ({
                        ...s,
                        options: s.options.map((x, j) =>
                          j === i ? { ...x, values: e.target.value } : x,
                        ),
                      }))
                    }
                    onBlur={generate}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove option ${i + 1}`}
                    onClick={() =>
                      setV((s) => ({
                        ...s,
                        options: s.options.filter((_, j) => j !== i),
                        variants: s.options.length === 1 ? [] : s.variants,
                      }))
                    }
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              ))}
              {v.options.length < 3 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setV((s) => ({ ...s, options: [...s.options, { name: '', values: '' }] }))
                  }
                >
                  <Plus className="size-4" /> {utility ? 'Add plans' : 'Add an option'}
                </Button>
              )}
              {v.variants.length > 0 && (
                <div className="overflow-x-auto rounded-lg border border-border">
                  <table className="w-full text-sm">
                    <thead className="text-xs text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2 text-left font-medium">Option</th>
                        <th className="px-3 py-2 text-left font-medium">Price</th>
                        {v.trackStock && <th className="px-3 py-2 text-left font-medium">Stock</th>}
                        <th className="px-3 py-2 text-left font-medium">SKU</th>
                        {hasDigital && (
                          <th className="px-3 py-2 text-left font-medium">Download</th>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {v.variants.map((x, i) => (
                        <tr key={x.name}>
                          <td className="px-3 py-1.5 font-medium">{x.name}</td>
                          <td className="px-3 py-1.5">
                            <Input
                              className="h-8 w-28"
                              aria-label={`Price for ${x.name}`}
                              placeholder={v.price || '0'}
                              inputMode="decimal"
                              value={x.price}
                              onChange={(e) =>
                                setV((s) => ({
                                  ...s,
                                  variants: s.variants.map((y, j) =>
                                    j === i ? { ...y, price: e.target.value } : y,
                                  ),
                                }))
                              }
                            />
                          </td>
                          {v.trackStock && (
                            <td className="px-3 py-1.5">
                              <Input
                                className="h-8 w-20"
                                aria-label={`Stock for ${x.name}`}
                                inputMode="numeric"
                                value={x.stock}
                                onChange={(e) =>
                                  setV((s) => ({
                                    ...s,
                                    variants: s.variants.map((y, j) =>
                                      j === i ? { ...y, stock: e.target.value } : y,
                                    ),
                                  }))
                                }
                              />
                            </td>
                          )}
                          <td className="px-3 py-1.5">
                            <Input
                              className="h-8 w-28"
                              aria-label={`SKU for ${x.name}`}
                              value={x.sku}
                              onChange={(e) =>
                                setV((s) => ({
                                  ...s,
                                  variants: s.variants.map((y, j) =>
                                    j === i ? { ...y, sku: e.target.value } : y,
                                  ),
                                }))
                              }
                            />
                          </td>
                          {hasDigital && (
                            <td className="px-3 py-1.5">
                              {DIGITAL.includes(x.format) ? (
                                <DownloadSlot
                                  file={x.file}
                                  disabled={!x.id}
                                  busy={sending === x.id}
                                  label={`File for ${x.name}`}
                                  accept={
                                    x.format === 'audiobook'
                                      ? 'audio/*,.mp3,.m4a,.m4b,.zip'
                                      : '.pdf,.epub,.mobi,.zip'
                                  }
                                  onFile={(f) => uploadDownload(f, x.id)}
                                />
                              ) : (
                                <span className="text-xs text-muted-foreground">
                                  {x.format ? 'Delivered' : '—'}
                                </span>
                              )}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Details</CardTitle>
              <CardDescription>
                Facts your assistant can quote: bedrooms, location, ingredients, warranty…
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {v.attributes.map((a, i) => (
                <div key={i} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_auto] gap-2">
                  <Input
                    aria-label={`Detail ${i + 1} name`}
                    placeholder="Bedrooms"
                    value={a.k}
                    onChange={(e) =>
                      setV((s) => ({
                        ...s,
                        attributes: s.attributes.map((x, j) =>
                          j === i ? { ...x, k: e.target.value } : x,
                        ),
                      }))
                    }
                  />
                  <Input
                    aria-label={`Detail ${i + 1} value`}
                    placeholder="3"
                    value={a.v}
                    onChange={(e) =>
                      setV((s) => ({
                        ...s,
                        attributes: s.attributes.map((x, j) =>
                          j === i ? { ...x, v: e.target.value } : x,
                        ),
                      }))
                    }
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove detail ${i + 1}`}
                    onClick={() =>
                      setV((s) => ({ ...s, attributes: s.attributes.filter((_, j) => j !== i) }))
                    }
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  setV((s) => ({ ...s, attributes: [...s.attributes, { k: '', v: '' }] }))
                }
              >
                <Plus className="size-4" /> Add a detail
              </Button>
            </CardContent>
          </Card>
        </div>
        <div className="min-w-0 space-y-4">
          <Card>
            <CardContent className="space-y-4 pt-5">
              <Field label="Status">
                {(a) => (
                  <Select {...a} value={v.status} onChange={set('status')}>
                    <option value="active">Active: visible to customers</option>
                    <option value="draft">Draft: hidden</option>
                    <option value="archived">Archived</option>
                  </Select>
                )}
              </Field>
              <Field label="Type">
                {(a) => (
                  <Select {...a} value={v.kind} onChange={set('kind')}>
                    <option value="physical">Physical product (delivery/pickup)</option>
                    <option value="digital">Digital product</option>
                    <option value="service">Service</option>
                    <option value="listing">Listing (e.g. a property)</option>
                    <option value="utility">Token, airtime, data or bill payment</option>
                  </Select>
                )}
              </Field>
              {v.kind !== 'utility' && (
                <Field
                  label="How customers get it"
                  hint={
                    v.buyMode === 'auto'
                      ? v.kind === 'listing'
                        ? 'Automatic: customers ask about it (for properties and other listings).'
                        : 'Automatic: Add to cart when it has a price, otherwise Ask about this.'
                      : v.buyMode === 'enquire'
                        ? 'Customers message you on WhatsApp or chat. Good for made-to-order, viewings and price on request.'
                        : v.buyMode === 'book'
                          ? 'Opens your booking page so they pick a time.'
                          : 'Customers add it to the cart and pay online.'
                  }
                >
                  {(a) => (
                    <Select {...a} value={v.buyMode} onChange={set('buyMode')}>
                      <option value="auto">Automatic</option>
                      <option value="cart">Add to cart and pay online</option>
                      <option value="enquire">Ask about this (message us)</option>
                      <option value="book">Book an appointment</option>
                    </Select>
                  )}
                </Field>
              )}
              {v.kind === 'digital' && !v.variants.length && (
                <div className="space-y-1">
                  <p className="text-sm font-medium">File buyers download</p>
                  {isNew ? (
                    <p className="text-xs text-muted-foreground">Save the product first.</p>
                  ) : (
                    <DownloadSlot
                      file={v.file}
                      busy={sending === 'product'}
                      label="File buyers download"
                      accept=".pdf,.epub,.mobi,.zip,audio/*,video/mp4"
                      onFile={(f) => uploadDownload(f)}
                    />
                  )}
                  <p className="text-xs text-muted-foreground">
                    PDF, EPUB, MP3, M4A or ZIP, up to 100 MB. The link appears on the order page
                    once payment is confirmed.
                  </p>
                </div>
              )}
              <Field label="Category">
                {(a) => (
                  <Select {...a} value={v.categoryId} onChange={set('categoryId')}>
                    <option value="">No category</option>
                    {(cats.data?.categories ?? []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="…or a new category" optional>
                {(a) => (
                  <Input
                    {...a}
                    value={newCat}
                    onChange={(e) => setNewCat(e.target.value)}
                    placeholder="e.g. Soups"
                  />
                )}
              </Field>
            </CardContent>
          </Card>
          {utility && (
            <Card>
              <CardHeader>
                <CardTitle>How customers buy it</CardTitle>
              </CardHeader>
              <CardContent>
                <ol className="list-decimal space-y-1.5 pl-4 text-sm text-muted-foreground">
                  <li>They ask in chat (“buy ₦2,000 token”) or tap “Buy now” on a product card.</li>
                  <li>
                    Your assistant asks for the{' '}
                    {v.utility.service === 'electricity'
                      ? 'meter number'
                      : v.utility.service === 'cable'
                        ? 'smartcard number'
                        : 'phone number'}
                    {v.utility.amountMode === 'custom' ? ' and the amount' : ' and plan'}, then
                    shows the total.
                  </li>
                  <li>They pay with your payment gateway (card, transfer, USSD).</li>
                  <li>
                    {v.utility.delivery === 'auto'
                      ? 'We buy it from your VTpass wallet and send the token/confirmation instantly.'
                      : 'You get an alert; type the token on the order page and we send it to them.'}
                  </li>
                </ol>
              </CardContent>
            </Card>
          )}
          {!utility && (
            <Card>
              <CardHeader>
                <CardTitle>Stock</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-sm">Track stock</span>
                  <Switch
                    label="Track stock"
                    checked={v.trackStock}
                    onChange={(on) => setV((s) => ({ ...s, trackStock: on }))}
                  />
                </div>
                {v.trackStock && !v.variants.length && (
                  <Field label="In stock" error={errors.stock}>
                    {(a) => (
                      <Input {...a} inputMode="numeric" value={v.stock} onChange={set('stock')} />
                    )}
                  </Field>
                )}
                <p className="text-xs text-muted-foreground">
                  Orders reserve stock; cancelled orders put it back. Sold-out items offer “Notify
                  me”.
                </p>
                {p && <p className="text-xs text-muted-foreground">{p.sold} sold so far.</p>}
              </CardContent>
            </Card>
          )}
        </div>
      </div>
      <ConfirmDialog
        open={archive}
        onClose={() => setArchive(false)}
        onConfirm={doArchive}
        destructive
        title="Remove this product?"
        description="It disappears from your shop and chat. Past orders keep their details."
        confirmLabel="Remove"
      />
    </form>
  );
}

/** One downloadable file: its name and an upload/replace button. */
function DownloadSlot({ file, disabled, busy, label, accept, onFile }) {
  const ref = useRef(null);
  return (
    <div className="flex min-w-0 items-center gap-2">
      {file && (
        <span className="min-w-0 truncate text-xs text-muted-foreground" title={file.name}>
          {file.name}
          {file.size ? ` · ${sizeLabel(file.size)}` : ''}
        </span>
      )}
      <input
        ref={ref}
        type="file"
        className="hidden"
        accept={accept}
        aria-label={label}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          onFile(f);
        }}
      />
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-8 shrink-0"
        disabled={disabled}
        loading={busy}
        title={disabled ? 'Save first, then add the file' : undefined}
        onClick={() => ref.current?.click()}
      >
        <Upload className="size-4" /> {file ? 'Replace' : disabled ? 'Save first' : 'Upload'}
      </Button>
    </div>
  );
}
