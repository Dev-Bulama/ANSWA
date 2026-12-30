import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { useQuery } from '@tanstack/react-query';
import { Camera, Package, Plus, Sparkles, Tv, Upload, Wifi, Zap, Smartphone } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Pagination } from '@/components/ui/table';
import { CommerceTabs, isFoodBusiness } from './common';
import ImportProductsDialog from './ImportProductsDialog';
import UtilityImportDialog from './UtilityImportDialog';
import StoreSyncCard from './StoreSyncCard';
import StorefrontCard from './StorefrontCard';
import { SampleDialog, SamplesBanner, useSamples } from './SampleProducts';

const UTILITY_TILES = [
  ['electricity', Zap, 'Electricity token', 'Prepaid/postpaid meters, any amount'],
  ['airtime', Smartphone, 'Airtime', 'Any network, any amount'],
  ['data', Wifi, 'Data bundles', 'Plans with fixed prices'],
  ['cable', Tv, 'TV subscription', 'DStv, GOtv, StarTimes packages'],
];

export default function Products() {
  const { workspace } = useWorkspace();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [importing, setImporting] = useState(false);
  // Back from WooCommerce's Approve screen (one-click connect): show the store's sync progress.
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    const back = params.get('store');
    if (!back) return;
    if (params.get('success') === '0') toast.error('The store connection was cancelled.');
    else toast.success('Store connected. We’re copying your products and orders now.');
    setImporting('store');
    setParams({}, { replace: true });
  }, [params, setParams]);
  const [utilities, setUtilities] = useState(false);
  const [filling, setFilling] = useState(false);
  const [sampling, setSampling] = useState(false);
  const samplesQ = useSamples();
  const hasSamples = (samplesQ.data?.samples ?? 0) > 0;
  const storeQ = useQuery({
    queryKey: ['storefront', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/commerce/storefront`),
  });
  const storeOn = Boolean(storeQ.data?.store?.setup);
  const list = useQuery({
    queryKey: ['products', workspace.id, q, category, status, page],
    queryFn: () =>
      api.get(
        `/w/${workspace.id}/products?page=${page}${q ? `&q=${encodeURIComponent(q)}` : ''}${category ? `&category=${category}` : ''}${status === 'out' || status === 'low' ? `&stock=${status}` : status ? `&status=${status}` : ''}`,
      ),
    placeholderData: (p) => p,
  });
  return (
    <div>
      <PageHeader
        title="Orders & Products"
        description="Your catalogue powers product cards in chat, your online shop and your assistant’s answers."
        actions={
          canManage && (
            <>
              <Button variant="outline" onClick={() => setUtilities(true)}>
                <Zap className="size-4" /> Sell tokens, airtime &amp; data
              </Button>
              <Button variant="outline" onClick={() => setImporting(true)}>
                <Upload className="size-4" /> Import
              </Button>
              {!hasSamples && (
                <Button variant="outline" onClick={() => setSampling(true)}>
                  <Sparkles className="size-4" /> Try sample products
                </Button>
              )}
              <Link to={wsPath(workspace, 'orders/products/new')} className={buttonVariants()}>
                <Plus className="size-4" /> Add product
              </Link>
            </>
          )
        }
      />
      <CommerceTabs />
      <div className="mb-4 space-y-4">
        <SamplesBanner canManage={canManage} />
        <StorefrontCard />
        <StoreSyncCard compact />
      </div>
      <div className="mb-4 flex flex-wrap gap-2">
        <Input
          className="w-full sm:w-64"
          placeholder="Search products"
          aria-label="Search products"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
        <Select
          className="w-auto"
          aria-label="Category"
          value={category}
          onChange={(e) => {
            setCategory(e.target.value);
            setPage(1);
          }}
        >
          <option value="">All categories</option>
          {(list.data?.categories ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <Select
          className="w-auto"
          aria-label="Status"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
        >
          <option value="">Active & drafts</option>
          <option value="active">Active</option>
          <option value="draft">Drafts</option>
          <option value="archived">Archived</option>
          <option value="low">Low stock</option>
          <option value="out">Out of stock</option>
        </Select>
      </div>
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.refetch} />
      ) : list.isLoading ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4">
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-56 rounded-xl" />
          ))}
        </div>
      ) : !list.data.products.length ? (
        <EmptyState
          icon={Package}
          title={q || category || status ? 'No products match' : 'Add your first product'}
          description="Add products one by one, upload a CSV, or import them from your website or Shopify / WooCommerce store. Not ready yet? Start with sample products to see how your store looks."
          action={
            canManage && (
              <div className="flex flex-wrap justify-center gap-2">
                {!(q || category || status) && (
                  <Button variant="outline" onClick={() => setSampling(true)}>
                    <Sparkles className="size-4" /> Try sample products
                  </Button>
                )}
                {isFoodBusiness(workspace) && !(q || category || status) && (
                  <Button variant="outline" onClick={() => setImporting('menu')}>
                    <Camera className="size-4" /> Import menu from a photo
                  </Button>
                )}
                <Button variant="outline" onClick={() => setImporting(true)}>
                  Import
                </Button>
                <Link to={wsPath(workspace, 'orders/products/new')} className={buttonVariants()}>
                  Add product
                </Link>
              </div>
            )
          }
        />
      ) : (
        <>
          <ul
            className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4"
            aria-label="Products"
          >
            {list.data.products.map((p) => (
              <li key={p.id} className="min-w-0">
                <Link
                  to={wsPath(workspace, `orders/products/${p.id}`)}
                  className="group block h-full"
                >
                  <Card className="flex h-full flex-col overflow-hidden transition-colors group-hover:border-primary/40">
                    <div className="grid aspect-[4/3] place-items-center bg-muted text-2xl font-semibold text-muted-foreground">
                      {p.images[0] ? (
                        <img
                          src={p.images[0]}
                          alt=""
                          className="size-full object-cover"
                          loading="lazy"
                        />
                      ) : (
                        p.name.slice(0, 1)
                      )}
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col gap-1 p-3">
                      <p className="line-clamp-2 text-sm font-medium">{p.name}</p>
                      <p className="text-sm font-semibold tabular-nums">
                        {p.variants.length
                          ? `from ${p.variants.reduce((a, v) => (v.price < a.price ? v : a), p.variants[0]).priceLabel}`
                          : p.priceLabel}
                      </p>
                      <div className="mt-auto flex flex-wrap gap-1 pt-1">
                        {p.status !== 'active' && <Badge variant="secondary">{p.status}</Badge>}
                        {p.sample && <Badge variant="warning">Sample</Badge>}
                        {storeOn && p.status === 'active' && !p.onStore && (
                          <Badge variant="warning">Not on store yet</Badge>
                        )}
                        {p.trackStock && (
                          <Badge
                            variant={
                              !p.inStock ? 'danger' : p.stockTotal <= 5 ? 'warning' : 'outline'
                            }
                          >
                            {p.inStock ? `${p.stockTotal} in stock` : 'Sold out'}
                          </Badge>
                        )}
                        {p.utility && <Badge variant="default">{p.utility.serviceLabel}</Badge>}
                        {p.utility?.delivery === 'auto' && <Badge variant="success">Instant</Badge>}
                        {p.variants.length > 0 && (
                          <Badge variant="outline">
                            {p.variants.length} {p.utility ? 'plans' : 'options'}
                          </Badge>
                        )}
                      </div>
                    </div>
                  </Card>
                </Link>
              </li>
            ))}
          </ul>
          <Card className="mt-4">
            <Pagination page={page} per={list.data.per} total={list.data.total} onPage={setPage} />
          </Card>
        </>
      )}
      {sampling && <SampleDialog open onClose={() => setSampling(false)} />}
      {importing && (
        <ImportProductsDialog
          initialTab={
            importing === 'store'
              ? 'store'
              : importing === 'menu' || isFoodBusiness(workspace)
                ? 'menu'
                : 'url'
          }
          onClose={() => setImporting(false)}
        />
      )}
      {filling && (
        <UtilityImportDialog
          workspace={workspace}
          open={filling}
          onClose={() => setFilling(false)}
        />
      )}
      <Dialog
        open={utilities}
        onClose={() => setUtilities(false)}
        title="Sell tokens, airtime & data"
        description="Customers buy in the chat: they send their meter or phone number, pay online, and get the token or recharge in the same chat. Pick a starting point; you can change everything."
      >
        <button
          type="button"
          onClick={() => {
            setUtilities(false);
            setFilling(true);
          }}
          className="mb-3 flex w-full gap-3 rounded-lg border border-primary/40 bg-primary/5 p-3 text-left transition-colors hover:bg-primary/10"
        >
          <Zap className="mt-0.5 size-5 shrink-0 text-primary" />
          <span className="min-w-0">
            <span className="block text-sm font-medium">Fill everything in for me</span>
            <span className="block text-xs text-muted-foreground">
              Every disco, network and TV service with live plan prices from your VTpass account.
              Review, edit and add in one go.
            </span>
          </span>
        </button>
        <p className="mb-2 text-xs font-medium text-muted-foreground">Or start one by hand</p>
        <ul className="grid gap-2 sm:grid-cols-2" aria-label="Utility product types">
          {UTILITY_TILES.map(([key, Icon, title, text]) => (
            <li key={key}>
              <Link
                to={wsPath(workspace, `orders/products/new?preset=${key}`)}
                className="flex h-full gap-3 rounded-lg border border-border p-3 transition-colors hover:border-primary/50 hover:bg-muted/50"
              >
                <Icon className="mt-0.5 size-5 shrink-0 text-primary" />
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{title}</span>
                  <span className="block text-xs text-muted-foreground">{text}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
        <div className="mt-4 rounded-lg bg-muted/60 p-3 text-xs text-muted-foreground">
          <p className="mb-1 font-medium text-foreground">Two ways to deliver</p>
          <p>
            <b>By your team:</b> after payment you get an alert; type the token on the order page
            and it’s sent to the customer. <b>Automatic:</b> connect your VTpass account in{' '}
            <Link className="underline" to={wsPath(workspace, 'orders/settings')}>
              Delivery &amp; shop
            </Link>{' '}
            and tokens are bought from your wallet and sent instantly, day and night.
          </p>
        </div>
      </Dialog>
    </div>
  );
}
