// D-223: take or upload photos of a menu; the AI reads dishes and prices, you check them, then import.
import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Camera, ImagePlus, Trash2 } from 'lucide-react';
import { api, uploadRaw } from '@/lib/api';
import { formatMoney } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/form';
import { Alert } from '@/components/ui/misc';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Shrink big phone photos (keeps text readable) so uploads are quick on mobile data. */
async function shrink(file, max = 2000) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size < 2_500_000) return file;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.88));
    return blob ? new File([blob], 'menu.jpg', { type: 'image/jpeg' }) : file;
  } catch {
    return file;
  }
}

const toMajor = (minor) => (minor ? String(minor / 100) : '');
const toMinor = (v) => Math.max(0, Math.round(Number(String(v).replace(/[^\d.]/g, '')) * 100) || 0);

export default function MenuPhotoImport({ workspace, onDone }) {
  const qc = useQueryClient();
  const fileRef = useRef(null);
  const camRef = useRef(null);
  const [status, setStatus] = useState(null); // text while reading
  const [items, setItems] = useState(null);
  const [problems, setProblems] = useState([]);
  const [demo, setDemo] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);
  const base = `/w/${workspace.id}/products/import`;
  const currency = items?.[0]?.currency ?? workspace.currency ?? 'NGN';

  const read = async (fileList) => {
    const files = [...(fileList ?? [])].slice(0, 6);
    if (!files.length) return;
    const found = [...(items ?? [])];
    const errs = [];
    for (const [n, f] of files.entries()) {
      const label = files.length > 1 ? `photo ${n + 1} of ${files.length}` : 'your menu';
      try {
        setStatus(`Uploading ${label}…`);
        const { id } = await uploadRaw(`${base}/menu-photo`, await shrink(f));
        setStatus(`Reading ${label}… this takes up to a minute`);
        let r;
        for (let i = 0; i < 150; i++) {
          await sleep(i < 5 ? 1500 : 2500);
          r = await api.get(`${base}/menu-photo/${id}`);
          if (r.status === 'done' || r.status === 'failed') break;
        }
        if (r?.status === 'done') {
          if (r.demo) setDemo(true);
          for (const it of r.items)
            if (!found.some((x) => x.name.toLowerCase() === it.name.toLowerCase()))
              found.push({ ...it, keep: true });
        } else errs.push(r?.error ?? 'Reading took too long. Please try again.');
      } catch (err) {
        errs.push(err.message);
      }
    }
    setStatus(null);
    setProblems(errs);
    setItems(found);
  };

  const set = (i, patch) => setItems(items.map((it, k) => (k === i ? { ...it, ...patch } : it)));
  const chosen = (items ?? []).filter((i) => i.keep && i.name.trim());
  const save = async () => {
    setSaving(true);
    try {
      const r = await api.post(`${base}/menu`, {
        items: chosen.map(({ keep, ...it }) => ({ ...it, name: it.name.trim() })), // eslint-disable-line no-unused-vars
      });
      setResult(r);
      qc.invalidateQueries({ queryKey: ['products', workspace.id] });
      toast.success(`${r.created} dish${r.created === 1 ? '' : 'es'} added`);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  if (result)
    return (
      <div className="space-y-3">
        <Alert variant="success" title={`${result.created} added to your menu`}>
          {result.skipped
            ? `${result.skipped} skipped because a product with that name already exists. `
            : ''}
          Dishes without a price were saved as drafts: add the price in Products to show them.
        </Alert>
        <Button onClick={onDone}>Done</Button>
      </div>
    );

  return (
    <div className="space-y-4">
      <input
        ref={fileRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        hidden
        onChange={(e) => read(e.target.files).finally(() => (e.target.value = ''))}
      />
      <input
        ref={camRef}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={(e) => read(e.target.files).finally(() => (e.target.value = ''))}
      />
      {!items && !status && (
        <p className="text-sm text-muted-foreground">
          Take a clear photo of your menu or price list (one page per photo, straight on, good
          light). The AI writes down every dish and price; you check them before anything is added.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant={items ? 'outline' : 'default'}
          onClick={() => camRef.current?.click()}
          disabled={!!status}
        >
          <Camera className="size-4" /> Take a photo
        </Button>
        <Button variant="outline" onClick={() => fileRef.current?.click()} disabled={!!status}>
          <ImagePlus className="size-4" /> {items ? 'Add another page' : 'Upload photos'}
        </Button>
      </div>
      {status && (
        <div
          role="status"
          className="flex items-center gap-3 rounded-lg border border-border p-3 text-sm"
        >
          <span className="size-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          {status}
        </div>
      )}
      {problems.map((p, i) => (
        <Alert key={i} variant="warning">
          {p}
        </Alert>
      ))}
      {demo && (
        <Alert variant="info" title="Sample menu">
          Demo Mode: this is an example of what the AI finds. Add an AI key to read your real menu.
        </Alert>
      )}
      {items?.length > 0 && (
        <div className="rounded-lg border border-border">
          <p className="border-b border-border px-3 py-2 text-sm font-medium">
            Check the dishes: fix any name or price, untick what you don’t sell.
          </p>
          <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2">
            <span className="text-xs text-muted-foreground">
              Prices in {currency}. Dishes with no price are saved as drafts.
            </span>
            <Button onClick={save} loading={saving} disabled={!chosen.length || !!status}>
              Add {chosen.length} dish{chosen.length === 1 ? '' : 'es'}
            </Button>
          </div>
          <ul className="max-h-[50vh] divide-y divide-border overflow-y-auto">
            {items.map((it, i) => (
              <li
                key={i}
                className={`flex items-start gap-2 px-3 py-2 ${it.keep ? '' : 'opacity-50'}`}
              >
                <input
                  type="checkbox"
                  className="mt-2.5 size-4 shrink-0"
                  aria-label={`Import ${it.name}`}
                  checked={it.keep}
                  onChange={(e) => set(i, { keep: e.target.checked })}
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <Input
                    aria-label="Dish name"
                    value={it.name}
                    onChange={(e) => set(i, { name: e.target.value })}
                  />
                  <div className="text-xs text-muted-foreground">
                    {[it.category, it.description].filter(Boolean).join(' · ')}
                  </div>
                  {it.sizes?.length > 0 && (
                    <div className="flex flex-wrap gap-1 text-xs">
                      {it.sizes.map((s) => (
                        <span key={s.name} className="rounded bg-muted px-1.5 py-0.5">
                          {s.name} {formatMoney(s.price, it.currency)}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                {!it.sizes?.length && (
                  <Input
                    aria-label={`Price of ${it.name}`}
                    inputMode="decimal"
                    placeholder="Price"
                    className={`w-28 shrink-0 ${it.price ? '' : 'border-warning'}`}
                    value={toMajor(it.price)}
                    onChange={(e) => set(i, { price: toMinor(e.target.value) })}
                  />
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  className="shrink-0"
                  aria-label={`Remove ${it.name}`}
                  onClick={() => setItems(items.filter((_, k) => k !== i))}
                >
                  <Trash2 className="size-4" />
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
