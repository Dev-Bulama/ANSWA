import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { formatMoney } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Field, Input, Textarea } from '@/components/ui/form';
import { Alert } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import StoreSyncCard from './StoreSyncCard';
import MenuPhotoImport from './MenuPhotoImport';

/**
 * Import from a WordPress/WooCommerce shop (full sync, D-163), a CSV file or a website (JSON-LD,
 * Shopify, WooCommerce public feed): preview, then save.
 */
export default function ImportProductsDialog({ onClose, initialTab = 'url' }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [tab, setTab] = useState(initialTab);
  const [url, setUrl] = useState(workspace.websiteUrl ?? '');
  const [csv, setCsv] = useState('');
  const [preview, setPreview] = useState(null);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async (commit) => {
    setBusy(true);
    try {
      const r =
        tab === 'url'
          ? await api.post(`/w/${workspace.id}/products/import/url`, { url, commit })
          : await api.post(`/w/${workspace.id}/products/import/csv`, { csv, commit });
      if (commit) {
        setResult(r);
        qc.invalidateQueries({ queryKey: ['products', workspace.id] });
        toast.success(`${r.created} product${r.created === 1 ? '' : 's'} imported`);
      } else setPreview(r);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  const onFile = (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    f.text().then((t) => {
      setCsv(t);
      setPreview(null);
    });
  };
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title="Import products"
      footer={
        tab === 'menu' ? (
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
        ) : result || tab === 'store' ? (
          <Button onClick={onClose}>Done</Button>
        ) : (
          <>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            {preview ? (
              <Button onClick={() => run(true)} loading={busy}>
                Import {preview.count} product{preview.count === 1 ? '' : 's'}
              </Button>
            ) : (
              <Button
                onClick={() => run(false)}
                loading={busy}
                disabled={tab === 'url' ? !url : !csv}
              >
                Preview
              </Button>
            )}
          </>
        )
      }
    >
      {result && tab !== 'menu' ? (
        <div className="space-y-3 text-sm">
          <Alert variant="success" title={`${result.created} imported`}>
            {result.skipped
              ? `${result.skipped} skipped because a product with that name already exists.`
              : 'Everything was added.'}
          </Alert>
          {result.errors?.length > 0 && (
            <Alert variant="warning" title={`${result.errors.length} row(s) had problems`}>
              <ul className="list-disc pl-4">
                {result.errors.slice(0, 8).map((e, i) => (
                  <li key={i}>
                    Row {e.row}: {e.error}
                  </li>
                ))}
              </ul>
            </Alert>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <Tabs
            value={tab}
            onChange={(v) => {
              setTab(v);
              setPreview(null);
            }}
            tabs={[
              { value: 'menu', label: 'Menu photo' },
              { value: 'store', label: 'WordPress / WooCommerce' },
              { value: 'url', label: 'From my website' },
              { value: 'csv', label: 'CSV file' },
            ]}
          />
          {tab === 'menu' ? (
            <MenuPhotoImport workspace={workspace} onDone={onClose} />
          ) : tab === 'store' ? (
            <StoreSyncCard />
          ) : tab === 'url' ? (
            <Field
              label="Shop or product page"
              hint="Works with Shopify and WooCommerce stores and any site that lists products with schema.org data."
            >
              {(a) => (
                <Input
                  {...a}
                  type="url"
                  placeholder="https://myshop.com"
                  value={url}
                  onChange={(e) => {
                    setUrl(e.target.value);
                    setPreview(null);
                  }}
                />
              )}
            </Field>
          ) : (
            <>
              <Field
                label="CSV file"
                hint="Columns: Name and Price (required); Description, Category, SKU, Stock, Image, Compare at (optional)."
              >
                {(a) => <Input {...a} type="file" accept=".csv,text/csv" onChange={onFile} />}
              </Field>
              <Field label="…or paste it" optional>
                {(a) => (
                  <Textarea
                    {...a}
                    rows={4}
                    value={csv}
                    onChange={(e) => {
                      setCsv(e.target.value);
                      setPreview(null);
                    }}
                    placeholder={'Name,Price,Category\nJollof Rice,2500,Mains'}
                  />
                )}
              </Field>
            </>
          )}
          {preview && (
            <div className="rounded-lg border border-border">
              <p className="border-b border-border px-3 py-2 text-sm font-medium">
                Found {preview.count} product{preview.count === 1 ? '' : 's'}
                {preview.source ? ` (${preview.source})` : ''}
              </p>
              <ul className="max-h-60 divide-y divide-border overflow-y-auto text-sm">
                {preview.preview.map((p, i) => (
                  <li key={i} className="flex gap-3 px-3 py-2">
                    <span className="min-w-0 flex-1 truncate">{p.name}</span>
                    <span className="tabular-nums text-muted-foreground">
                      {formatMoney(p.price, p.currency ?? workspace.currency ?? 'NGN')}
                    </span>
                  </li>
                ))}
              </ul>
              {preview.errors?.length > 0 && (
                <p className="border-t border-border px-3 py-2 text-xs text-danger">
                  {preview.errors.length} row(s) will be skipped (missing name or price).
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
