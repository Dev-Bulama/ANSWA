import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { RefreshCw, Store, Unplug } from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field, Input, Switch } from '@/components/ui/form';
import { Alert, Badge, Skeleton } from '@/components/ui/misc';

const STEP = {
  products: 'Copying products…',
  customers: 'Copying customers…',
  orders: 'Copying past orders…',
};

/** Connect a WordPress/WooCommerce shop and keep products, customers and orders in sync (D-163). */
export default function StoreSyncCard({ compact = false }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const key = ['store-sync', workspace.id];
  const status = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/commerce/store`),
    refetchInterval: (q) => (q.state.data?.syncing ? 3000 : false),
  });
  const s = status.data;
  // When a sync finishes, refresh the lists it filled.
  const wasSyncing = useRef(false);
  useEffect(() => {
    if (wasSyncing.current && s && !s.syncing) {
      qc.invalidateQueries({ queryKey: ['products', workspace.id] });
      qc.invalidateQueries({ queryKey: ['orders', workspace.id] });
      if (!s.lastError) toast.success('Your store is in sync');
    }
    wasSyncing.current = Boolean(s?.syncing);
  }, [s, qc, workspace.id]);

  const [url, setUrl] = useState(workspace.websiteUrl ?? '');
  const [manual, setManual] = useState(false);
  const [ck, setCk] = useState('');
  const [cs, setCs] = useState('');
  const [confirm, setConfirm] = useState(false);
  const done = (r) => qc.setQueryData(key, r);
  const fail = (err) => toast.error(err.message);
  const link = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/commerce/store/link`, { url }),
    onSuccess: (r) => {
      window.location.assign(r.url);
    },
    onError: fail,
  });
  const connect = useMutation({
    mutationFn: (body) => api.post(`/w/${workspace.id}/commerce/store/connect`, body),
    onSuccess: (r) => {
      done(r);
      toast.success('Connected. Copying your store now…');
    },
    onError: fail,
  });
  const sync = useMutation({
    mutationFn: (full) => api.post(`/w/${workspace.id}/commerce/store/sync`, { full }),
    onSuccess: done,
    onError: fail,
  });
  const auto = useMutation({
    mutationFn: (autoSync) => api.patch(`/w/${workspace.id}/commerce/store`, { autoSync }),
    onSuccess: done,
    onError: fail,
  });
  const disconnect = useMutation({
    mutationFn: () => api.delete(`/w/${workspace.id}/commerce/store`),
    onSuccess: (r) => {
      done(r);
      setConfirm(false);
      toast.success('Store disconnected. Everything already copied stays here.');
    },
    onError: fail,
  });

  if (status.isLoading) return compact ? null : <Skeleton className="h-24 w-full" />;
  if (!s) return null;
  if (compact && !s.connected) return null;

  if (s.connected) {
    const c = s.counts ?? {};
    return (
      <section
        aria-label="WooCommerce store"
        className="rounded-lg border border-border bg-card p-4 text-sm"
      >
        <div className="flex flex-wrap items-start gap-3">
          <Store className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-2 font-medium">
              <span className="min-w-0 truncate">
                WooCommerce · {s.url?.replace(/^https?:\/\//, '')}
              </span>
              {s.syncing ? (
                <Badge variant="warning">{STEP[s.step] ?? 'Syncing…'}</Badge>
              ) : s.status === 'error' ? (
                <Badge variant="danger">Needs attention</Badge>
              ) : (
                <Badge variant="success">Connected</Badge>
              )}
              {s.demo && <Badge variant="secondary">Demo store</Badge>}
            </p>
            <p className="mt-1 text-muted-foreground">
              {c.products ?? 0} products, {c.customers ?? 0} customers and {c.orders ?? 0} past
              orders copied
              {s.lastSyncedAt ? ` · last synced ${timeAgo(s.lastSyncedAt)}` : ''}
            </p>
          </div>
          {canManage && (
            <div className="flex shrink-0 flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => sync.mutate(false)}
                loading={sync.isPending}
                disabled={s.syncing}
              >
                <RefreshCw className="size-4" /> Sync now
              </Button>
              {!compact && (
                <Button variant="outline" size="sm" onClick={() => setConfirm(true)}>
                  <Unplug className="size-4" /> Disconnect
                </Button>
              )}
            </div>
          )}
        </div>
        {s.lastError && !s.syncing && (
          <Alert variant="warning" title="The last sync stopped" className="mt-3">
            {s.lastError}
          </Alert>
        )}
        {!compact && canManage && (
          <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-border pt-3">
            <Switch
              id="store-auto-sync"
              label="Sync automatically"
              checked={s.autoSync}
              disabled={auto.isPending}
              onChange={(v) => auto.mutate(v)}
            />
            <label htmlFor="store-auto-sync" className="min-w-0 flex-1">
              Sync automatically every 3 hours (new products, price and stock changes, new orders)
            </label>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => sync.mutate(true)}
              disabled={s.syncing}
            >
              Copy everything again
            </Button>
          </div>
        )}
        <ConfirmDialog
          open={confirm}
          onClose={() => setConfirm(false)}
          onConfirm={() => disconnect.mutate()}
          loading={disconnect.isPending}
          destructive
          title="Disconnect your store?"
          description="We stop syncing and forget the keys. Products, customers and orders already copied stay here."
          confirmLabel="Disconnect"
        />
      </section>
    );
  }

  return (
    <div className="space-y-4 text-sm">
      <p className="text-muted-foreground">
        Sell on WordPress with WooCommerce? Connect it once and we copy all your products (with
        sizes, colours, prices, stock and pictures), your customers and your past orders here, then
        keep them up to date automatically. Nothing on your website changes.
      </p>
      <Field label="Your website address">
        {(a) => (
          <Input
            {...a}
            type="url"
            placeholder="https://myshop.com"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        )}
      </Field>
      {!manual ? (
        <div className="flex flex-wrap gap-2">
          {s.callbackHttps && (
            <Button onClick={() => link.mutate()} loading={link.isPending} disabled={!url}>
              <Store className="size-4" /> Connect with one click
            </Button>
          )}
          <Button variant="outline" onClick={() => setManual(true)}>
            Paste API keys instead
          </Button>
          {s.demoAvailable && (
            <Button
              variant="ghost"
              onClick={() => connect.mutate({ demo: true })}
              loading={connect.isPending}
            >
              Try a demo store
            </Button>
          )}
        </div>
      ) : (
        <div className="space-y-3 rounded-lg border border-border p-3">
          <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
            <li>
              In WordPress, open <b>WooCommerce → Settings → Advanced → REST API</b> and click{' '}
              <b>Add key</b>.
            </li>
            <li>
              Type a description, choose <b>Read</b> permission and click <b>Generate API key</b>.
            </li>
            <li>Copy the consumer key (ck_…) and consumer secret (cs_…) below.</li>
          </ol>
          <Field label="Consumer key">
            {(a) => (
              <Input {...a} value={ck} onChange={(e) => setCk(e.target.value)} placeholder="ck_…" />
            )}
          </Field>
          <Field label="Consumer secret">
            {(a) => (
              <Input
                {...a}
                type="password"
                autoComplete="off"
                value={cs}
                onChange={(e) => setCs(e.target.value)}
                placeholder="cs_…"
              />
            )}
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => connect.mutate({ url, consumerKey: ck, consumerSecret: cs })}
              loading={connect.isPending}
              disabled={!url || !ck || !cs}
            >
              Connect store
            </Button>
            <Button variant="ghost" onClick={() => setManual(false)}>
              Back
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
