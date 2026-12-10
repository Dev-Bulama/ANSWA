import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';
import { formatMoney } from '@/lib/utils';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/form';
import { Badge, ErrorState, Skeleton } from '@/components/ui/misc';
import { toMajorInput, toMinor } from './common';

/**
 * "Fill my products from VTpass" (D-111): every biller the provider sells, with live plan prices,
 * ready to edit, tick and add. Opens by itself after a successful connect.
 */
export default function UtilityImportDialog({ workspace, open, onClose }) {
  const qc = useQueryClient();
  const [state, setState] = useState({ loading: true, error: null, data: null });
  const [rows, setRows] = useState({});
  const [openRow, setOpenRow] = useState(null);
  const [busy, setBusy] = useState(false);
  const cur = workspace.currency ?? 'NGN';

  const load = async () => {
    setState({ loading: true, error: null, data: null });
    try {
      const data = await api.get(`/w/${workspace.id}/commerce/utility/suggestions`);
      const next = {};
      for (const g of data.groups)
        for (const it of g.items)
          next[it.key] = {
            ...it,
            name: it.name,
            description: it.description,
            fee: toMajorInput(it.utility.fee ?? 0),
            min: toMajorInput(it.utility.min),
            max: toMajorInput(it.utility.max),
            variants: it.variants.map((v) => ({ ...v, price: toMajorInput(v.price), on: true })),
          };
      setRows(next);
      setState({ loading: false, error: null, data });
    } catch (err) {
      setState({ loading: false, error: err, data: null });
    }
  };
  useEffect(() => {
    if (open) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const set = (key, patch) => setRows((r) => ({ ...r, [key]: { ...r[key], ...patch } }));
  const picked = useMemo(() => Object.values(rows).filter((r) => r.selected), [rows]);
  const groupFee = (g, fee) =>
    setRows((r) => {
      const next = { ...r };
      for (const it of g.items) next[it.key] = { ...next[it.key], fee };
      return next;
    });
  const toggleGroup = (g, on) =>
    setRows((r) => {
      const next = { ...r };
      for (const it of g.items)
        if (!it.existing && !it.error) next[it.key] = { ...next[it.key], selected: on };
      return next;
    });

  const add = async () => {
    setBusy(true);
    try {
      const items = picked.map((r) => ({
        key: r.key,
        name: r.name,
        description: r.description,
        utility: {
          ...r.utility,
          fee: toMinor(r.fee) ?? 0,
          ...(r.utility.amountMode === 'custom'
            ? { min: toMinor(r.min), max: toMinor(r.max) }
            : {}),
        },
        variants: r.variants
          .filter((v) => v.on)
          .map((v) => ({ name: v.name, price: toMinor(v.price) ?? 0, sku: v.sku })),
      }));
      const out = await api.post(`/w/${workspace.id}/commerce/utility/import`, { items });
      qc.invalidateQueries({ queryKey: ['products'] });
      qc.invalidateQueries({ queryKey: ['commerce-products'] });
      if (out.created.length)
        toast.success(
          `${out.created.length} product${out.created.length === 1 ? '' : 's'} added. Your bot can sell them now.`,
        );
      if (out.failed.length)
        toast.error(
          `${out.failed.length} not added: ${out.failed[0].name}: ${out.failed[0].message}`,
        );
      if (!out.failed.length) onClose(true);
      else await load();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  const data = state.data;
  return (
    <Dialog
      open={open}
      onClose={() => onClose(false)}
      size="xl"
      title="Your products, ready to sell"
      description={
        data?.provider === 'demo'
          ? 'Demo Mode: sample plans and prices. Connect VTpass to load your real ones.'
          : 'We loaded every service and live plan price from your VTpass account. Edit names, service charges and prices, untick what you don’t want, then add.'
      }
      footer={
        <>
          <span className="mr-auto self-center text-sm text-muted-foreground">
            {picked.length} selected
          </span>
          <Button variant="ghost" onClick={() => onClose(false)}>
            Not now
          </Button>
          <Button onClick={add} loading={busy} disabled={!picked.length}>
            Add {picked.length || ''} product{picked.length === 1 ? '' : 's'}
          </Button>
        </>
      }
    >
      {state.loading && (
        <div className="space-y-2" aria-label="Loading products">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
      )}
      {state.error && <ErrorState error={state.error} onRetry={load} />}
      {data && (
        <div className="space-y-6">
          {data.groups.map((g) => {
            const selectable = g.items.filter((it) => !it.existing && !it.error);
            const allOn = selectable.length && selectable.every((it) => rows[it.key]?.selected);
            return (
              <section key={g.service} aria-label={g.label}>
                <div className="mb-2 flex flex-wrap items-center gap-3">
                  <h3 className="text-sm font-semibold">{g.label}</h3>
                  {selectable.length > 0 && (
                    <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <input
                        type="checkbox"
                        checked={Boolean(allOn)}
                        onChange={(e) => toggleGroup(g, e.target.checked)}
                      />
                      Select all
                    </label>
                  )}
                  <label className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
                    Service charge for all ({cur})
                    <Input
                      className="h-8 w-20"
                      inputMode="decimal"
                      aria-label={`Service charge for all ${g.label}`}
                      placeholder="0"
                      onChange={(e) => groupFee(g, e.target.value)}
                    />
                  </label>
                </div>
                <ul className="divide-y divide-border rounded-lg border border-border">
                  {g.items.map((it) => {
                    const r = rows[it.key];
                    if (!r) return null;
                    const expanded = openRow === it.key;
                    const plans = r.variants.filter((v) => v.on);
                    return (
                      <li key={it.key} className="p-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <input
                            type="checkbox"
                            aria-label={`Sell ${r.name}`}
                            checked={Boolean(r.selected)}
                            disabled={Boolean(it.existing) || Boolean(it.error)}
                            onChange={(e) => set(it.key, { selected: e.target.checked })}
                          />
                          <div className="min-w-0 flex-1">
                            <Input
                              aria-label={`Name for ${it.providerName}`}
                              value={r.name}
                              onChange={(e) => set(it.key, { name: e.target.value })}
                              className="h-8"
                              disabled={Boolean(it.existing)}
                            />
                          </div>
                          <span className="hidden shrink-0 text-xs text-muted-foreground sm:block">
                            {r.utility.amountMode === 'custom'
                              ? `${formatMoney(toMinor(r.min) ?? 0, cur)} – ${formatMoney(toMinor(r.max) ?? 0, cur)}`
                              : `${plans.length} plan${plans.length === 1 ? '' : 's'}`}
                          </span>
                          {it.existing ? (
                            <Badge variant="secondary" className="shrink-0">
                              Already added
                            </Badge>
                          ) : it.error ? (
                            <Badge variant="danger" className="shrink-0" title={it.error}>
                              Plans didn’t load
                            </Badge>
                          ) : (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="shrink-0"
                              aria-expanded={expanded}
                              onClick={() => setOpenRow(expanded ? null : it.key)}
                            >
                              {expanded ? <ChevronDown /> : <ChevronRight />} Edit
                            </Button>
                          )}
                        </div>
                        {expanded && (
                          <div className="mt-3 space-y-3 pl-7">
                            <Textarea
                              aria-label={`Description for ${r.name}`}
                              rows={2}
                              value={r.description}
                              onChange={(e) => set(it.key, { description: e.target.value })}
                            />
                            <div className="grid gap-3 sm:grid-cols-3">
                              <label className="text-xs text-muted-foreground">
                                Your service charge ({cur})
                                <Input
                                  className="mt-1 h-8"
                                  inputMode="decimal"
                                  value={r.fee}
                                  onChange={(e) => set(it.key, { fee: e.target.value })}
                                />
                              </label>
                              {r.utility.amountMode === 'custom' && (
                                <>
                                  <label className="text-xs text-muted-foreground">
                                    Lowest amount
                                    <Input
                                      className="mt-1 h-8"
                                      inputMode="decimal"
                                      value={r.min}
                                      onChange={(e) => set(it.key, { min: e.target.value })}
                                    />
                                  </label>
                                  <label className="text-xs text-muted-foreground">
                                    Highest amount
                                    <Input
                                      className="mt-1 h-8"
                                      inputMode="decimal"
                                      value={r.max}
                                      onChange={(e) => set(it.key, { max: e.target.value })}
                                    />
                                  </label>
                                </>
                              )}
                            </div>
                            {r.variants.length > 0 && (
                              <div>
                                <p className="mb-1 text-xs font-medium">
                                  Plans (prices from your provider; untick to hide)
                                  {it.morePlans > 0 && ` · ${it.morePlans} more not shown`}
                                </p>
                                <ul className="max-h-64 space-y-1 overflow-y-auto">
                                  {r.variants.map((v, i) => (
                                    <li
                                      key={v.sku ?? i}
                                      className="flex min-w-0 items-center gap-2"
                                    >
                                      <input
                                        type="checkbox"
                                        aria-label={`Offer ${v.name}`}
                                        checked={v.on}
                                        onChange={(e) =>
                                          set(it.key, {
                                            variants: r.variants.map((x, j) =>
                                              j === i ? { ...x, on: e.target.checked } : x,
                                            ),
                                          })
                                        }
                                      />
                                      <span className="min-w-0 flex-1 truncate text-sm">
                                        {v.name}
                                      </span>
                                      <Input
                                        className="h-8 w-24 shrink-0"
                                        inputMode="decimal"
                                        aria-label={`Price for ${v.name}`}
                                        value={v.price}
                                        onChange={(e) =>
                                          set(it.key, {
                                            variants: r.variants.map((x, j) =>
                                              j === i ? { ...x, price: e.target.value } : x,
                                            ),
                                          })
                                        }
                                      />
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            )}
                          </div>
                        )}
                        {it.error && (
                          <p className="mt-1 pl-7 text-xs text-danger">
                            {it.error}{' '}
                            <button type="button" className="underline" onClick={load}>
                              <RefreshCw className="inline size-3" /> Try again
                            </button>
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
          <p className="text-xs text-muted-foreground">
            Every product is delivered automatically from your VTpass wallet after payment. You can
            change any of them later in Products.
          </p>
        </div>
      )}
    </Dialog>
  );
}
