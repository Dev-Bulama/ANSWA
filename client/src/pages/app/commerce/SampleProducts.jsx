import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Sparkles, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';

/** Sample products (D-201): load a ready-made catalogue to see the store, then edit or remove it. */
export function useSamples() {
  const { workspace } = useWorkspace();
  return useQuery({
    queryKey: ['commerce-samples', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/commerce/samples`),
  });
}

function useRefresh() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  return () => {
    for (const key of ['products', 'commerce-samples', 'storefront'])
      qc.invalidateQueries({ queryKey: [key, workspace.id] });
  };
}

export function SampleDialog({ open, onClose }) {
  const { workspace } = useWorkspace();
  const q = useSamples();
  const refresh = useRefresh();
  const [picked, setPicked] = useState(null);
  const set = picked ?? q.data?.suggested;
  const chosen = q.data?.catalogues.find((c) => c.key === set);
  const add = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/commerce/samples`, { set }),
    onSuccess: (r) => {
      refresh();
      toast.success(
        r.added
          ? `Added ${r.added} sample products. Edit any of them to make it yours.`
          : 'Those sample products are already in your catalogue.',
      );
      onClose();
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Try your store with sample products"
      description="We’ll add about a dozen made-up products with pictures, prices, categories and descriptions, so you can see how your store, product pages and chat look. Edit any of them into your own products, or remove them all in one click later."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => add.mutate()} loading={add.isPending} disabled={!chosen}>
            <Sparkles className="size-4" /> Add {chosen?.count ?? ''} sample products
          </Button>
        </>
      }
    >
      <fieldset className="grid min-w-0 gap-2">
        <legend className="mb-2 text-sm font-medium">What kind of products?</legend>
        {(q.data?.catalogues ?? []).map((c) => (
          <label
            key={c.key}
            className={cn(
              'flex cursor-pointer gap-3 rounded-lg border border-border p-3 text-sm',
              set === c.key && 'border-primary bg-primary/5',
            )}
          >
            <input
              type="radio"
              name="sample-set"
              className="mt-1"
              checked={set === c.key}
              onChange={() => setPicked(c.key)}
            />
            <span className="min-w-0">
              <b>{c.label}</b>
              {c.key === q.data.suggested && (
                <span className="ml-2 text-xs text-primary">Suggested for you</span>
              )}
              <span className="block text-muted-foreground">
                {c.categories.join(' · ')}: {c.preview.join(', ')}…
              </span>
            </span>
          </label>
        ))}
      </fieldset>
    </Dialog>
  );
}

/** Shown while sample products are in the catalogue. */
export function SamplesBanner({ canManage }) {
  const { workspace } = useWorkspace();
  const q = useSamples();
  const refresh = useRefresh();
  const [confirm, setConfirm] = useState(false);
  const remove = useMutation({
    mutationFn: () => api.delete(`/w/${workspace.id}/commerce/samples`),
    onSuccess: (r) => {
      refresh();
      setConfirm(false);
      toast.success(
        r.archived
          ? `Removed ${r.removed} sample products. ${r.archived} that are in orders were archived.`
          : `Removed ${r.removed} sample products.`,
      );
    },
    onError: (e) => toast.error(e.message),
  });
  const n = q.data?.samples ?? 0;
  if (!n) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-100">
      <Sparkles className="size-5 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1">
        <b>
          {n} sample product{n === 1 ? '' : 's'}
        </b>{' '}
        {n === 1 ? 'is' : 'are'} showing in your catalogue and store. Edit one to make it yours (it
        stops being a sample), or remove the rest when you’re ready.
      </p>
      {canManage && (
        <Button size="sm" variant="outline" onClick={() => setConfirm(true)}>
          <Trash2 className="size-4" /> Remove samples
        </Button>
      )}
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={() => remove.mutate()}
        loading={remove.isPending}
        destructive
        title="Remove the sample products?"
        description="Sample products you haven’t edited are deleted. Ones you edited are yours now and stay."
        confirmLabel="Remove samples"
      />
    </div>
  );
}
