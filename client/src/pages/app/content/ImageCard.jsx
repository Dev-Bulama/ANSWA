import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Copy,
  Download,
  Heart,
  ImageOff,
  Link2,
  Megaphone,
  Share2,
  Type,
  Wand2,
} from 'lucide-react';
import { CopyButton } from '@/pages/app/channels/common';
import { SocialShare, ShareTile } from '@/components/SocialShare';
import { shareTargets } from '@/lib/social';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { ASPECT, runImageJob } from './common';

export function OverlayFields({ value, onChange, fonts }) {
  const v = value ?? {};
  const set = (p) => onChange({ ...v, ...p });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Headline" optional className="sm:col-span-2">
        {(p) => (
          <Input
            {...p}
            maxLength={80}
            value={v.headline ?? ''}
            onChange={(e) => set({ headline: e.target.value })}
            placeholder="Weekend sale: 20% off"
          />
        )}
      </Field>
      <Field label="Smaller text" optional className="sm:col-span-2">
        {(p) => (
          <Input
            {...p}
            maxLength={120}
            value={v.sub ?? ''}
            onChange={(e) => set({ sub: e.target.value })}
            placeholder="Order on WhatsApp"
          />
        )}
      </Field>
      <Field label="Text position">
        {(p) => (
          <Select
            {...p}
            value={v.position ?? 'bottom'}
            onChange={(e) => set({ position: e.target.value })}
          >
            <option value="top">Top</option>
            <option value="center">Centre</option>
            <option value="bottom">Bottom</option>
          </Select>
        )}
      </Field>
      {fonts && (
        <Field label="Font">
          {(p) => (
            <Select
              {...p}
              value={v.font ?? ''}
              onChange={(e) => set({ font: e.target.value || null })}
            >
              <option value="">Brand kit font</option>
              {fonts.map((f) => (
                <option key={f.key} value={f.key}>
                  {f.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
    </div>
  );
}

const cleanOverlay = (o) =>
  o?.headline?.trim() || o?.sub?.trim()
    ? {
        headline: o.headline || null,
        sub: o.sub || null,
        position: o.position ?? 'bottom',
        font: o.font || null,
        color: o.color || null,
      }
    : null;
export { cleanOverlay };

export function ImageCard({ item, workspace, meta, onNew, compact }) {
  const qc = useQueryClient();
  const [dialog, setDialog] = useState(null);
  const [overlay, setOverlay] = useState(item.overlay);
  const [edit, setEdit] = useState('');
  const done = () => {
    qc.invalidateQueries({ queryKey: ['content-items', workspace.id] });
    qc.invalidateQueries({ queryKey: ['content-meta', workspace.id] });
  };
  const fav = useMutation({
    mutationFn: () =>
      api.patch(`/w/${workspace.id}/content/items/${item.id}`, { favourite: !item.favourite }),
    onSuccess: (r) => {
      onNew?.([r.item], item.id);
      done();
    },
  });
  const variations = useMutation({
    mutationFn: () => runImageJob(workspace, `/content/images/${item.id}/variations`, { n: 2 }),
    onSuccess: (r) => {
      onNew?.(r.items);
      done();
      toast.success('2 variations created');
    },
    onError: (e) => toast.error(e.message),
  });
  const reOverlay = useMutation({
    mutationFn: () =>
      api.put(`/w/${workspace.id}/content/images/${item.id}/overlay`, {
        overlay: cleanOverlay(overlay),
      }),
    onSuccess: (r) => {
      onNew?.([r.item], item.id);
      done();
      setDialog(null);
    },
    onError: (e) => toast.error(e.message),
  });
  const editImg = useMutation({
    mutationFn: () => runImageJob(workspace, `/content/images/${item.id}/edit`, { prompt: edit }),
    onSuccess: (r) => {
      onNew?.([r.item]);
      done();
      setDialog(null);
      setEdit('');
    },
    onError: (e) => toast.error(e.message),
  });
  // When the picture won't load, ask the server why (expired link, file missing, storage error).
  const [broken, setBroken] = useState(null);
  async function explain() {
    let why = 'This image couldn’t be loaded.';
    try {
      const r = await fetch(item.url, { credentials: 'same-origin' });
      if (r.ok) why = 'This image couldn’t be displayed. Try downloading it.';
      else why = (await r.json().catch(() => null))?.error?.message ?? `${why} (error ${r.status})`;
    } catch {
      /* keep the generic message */
    }
    setBroken(why);
  }
  return (
    <figure className="group min-w-0 overflow-hidden rounded-xl border border-border bg-card">
      <div className={cn('relative bg-muted', ASPECT[item.format] ?? 'aspect-square')}>
        {item.url && !broken && (
          <img
            src={item.url}
            alt={item.prompt}
            className="absolute inset-0 size-full object-cover"
            loading="lazy"
            onError={explain}
          />
        )}
        {(broken || !item.url) && (
          <div className="absolute inset-0 grid place-items-center p-4 text-center text-xs text-muted-foreground">
            <span className="break-words">
              <ImageOff className="mx-auto mb-2 size-6" aria-hidden />
              {broken ?? 'This image isn’t available.'}
            </span>
          </div>
        )}
        <button
          type="button"
          onClick={() => fav.mutate()}
          aria-label={item.favourite ? 'Remove from favourites' : 'Add to favourites'}
          aria-pressed={item.favourite}
          className="absolute right-2 top-2 grid size-8 place-items-center rounded-full bg-black/40 text-white backdrop-blur-sm"
        >
          <Heart className={cn('size-4', item.favourite && 'fill-current text-rose-400')} />
        </button>
      </div>
      <figcaption className="space-y-2 p-3">
        {!compact && <p className="line-clamp-2 text-xs text-muted-foreground">{item.prompt}</p>}
        <div className="flex flex-wrap gap-1">
          <a
            href={item.url}
            download={`image-${item.id}.png`}
            className={buttonVariants({ size: 'sm', variant: 'outline' })}
            aria-label="Download image"
          >
            <Download className="size-4" />
          </a>
          <Button size="sm" variant="ghost" title="Text" onClick={() => setDialog('overlay')}>
            <Type className="size-4" />{' '}
            <span className={compact ? 'sr-only' : undefined}>Text</span>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            title="Variations"
            onClick={() => variations.mutate()}
            loading={variations.isPending}
          >
            <Copy className="size-4" />{' '}
            <span className={compact ? 'sr-only' : undefined}>Variations</span>
          </Button>
          <Button size="sm" variant="ghost" title="Share" onClick={() => setDialog('share')}>
            <Share2 className="size-4" />{' '}
            <span className={compact ? 'sr-only' : undefined}>Share</span>
          </Button>
          <Link
            to={`/app/w/${workspace.id}/content/social?image=${item.id}`}
            title="Post to Facebook & Instagram"
            className={buttonVariants({ size: 'sm', variant: 'ghost' })}
          >
            <Megaphone className="size-4" />{' '}
            <span className={compact ? 'sr-only' : undefined}>Post</span>
          </Link>
          {meta && (
            <Button size="sm" variant="ghost" title="Edit" onClick={() => setDialog('edit')}>
              <Wand2 className="size-4" />{' '}
              <span className={compact ? 'sr-only' : undefined}>Edit</span>
            </Button>
          )}
        </div>
      </figcaption>
      {dialog === 'overlay' && (
        <Dialog
          open
          onClose={() => setDialog(null)}
          title="Text on image"
          description="Changing the text is free: it doesn’t use credits."
          footer={
            <>
              <Button variant="outline" onClick={() => setDialog(null)}>
                Cancel
              </Button>
              <Button onClick={() => reOverlay.mutate()} loading={reOverlay.isPending}>
                Apply
              </Button>
            </>
          }
        >
          <OverlayFields value={overlay} onChange={setOverlay} fonts={meta?.fonts} />
        </Dialog>
      )}
      {dialog === 'share' && (
        <ShareDialog item={item} workspace={workspace} onClose={() => setDialog(null)} />
      )}
      {dialog === 'edit' && (
        <Dialog
          open
          onClose={() => setDialog(null)}
          title="Edit image"
          description="Describe the change. Uses 1 credit."
          footer={
            <>
              <Button variant="outline" onClick={() => setDialog(null)}>
                Cancel
              </Button>
              <Button
                onClick={() => editImg.mutate()}
                loading={editImg.isPending}
                disabled={edit.trim().length < 3}
              >
                Edit image
              </Button>
            </>
          }
        >
          <Textarea
            aria-label="Describe the change"
            rows={3}
            value={edit}
            onChange={(e) => setEdit(e.target.value)}
            placeholder="Make the background a sunny beach"
          />
        </Dialog>
      )}
    </figure>
  );
}

/**
 * Share an image: the phone's share sheet with the picture itself (WhatsApp/Instagram status,
 * Facebook story…), or a public link with a preview for feeds and chats.
 */
function ShareDialog({ item, workspace, onClose }) {
  const qc = useQueryClient();
  const [url, setUrl] = useState(item.shareUrl);
  const [busy, setBusy] = useState(false);
  const text = item.overlay?.headline || workspace.name;
  const link = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/content/images/${item.id}/share`),
    onSuccess: (r) => {
      setUrl(r.shareUrl);
      qc.invalidateQueries({ queryKey: ['content-items', workspace.id] });
    },
    onError: (e) => toast.error(e.message),
  });
  const stop = useMutation({
    mutationFn: () => api.del(`/w/${workspace.id}/content/images/${item.id}/share`),
    onSuccess: () => {
      setUrl(null);
      qc.invalidateQueries({ queryKey: ['content-items', workspace.id] });
      toast.success('The link no longer works');
    },
  });
  const canShareFiles = typeof navigator !== 'undefined' && Boolean(navigator.canShare);
  async function shareFile() {
    setBusy(true);
    try {
      const blob = await (await fetch(item.url)).blob();
      const file = new File([blob], `image-${item.id}.png`, { type: blob.type || 'image/png' });
      if (navigator.canShare({ files: [file] })) await navigator.share({ files: [file], text });
      else toast.error('This browser can’t share pictures: download it, then post it.');
    } catch (e) {
      if (e?.name !== 'AbortError')
        toast.error('Couldn’t open sharing. Download the image instead.');
    } finally {
      setBusy(false);
    }
  }
  /** Network buttons before a link exists: open the tab now (popup blockers), then create the link. */
  async function pick(key) {
    const tab = window.open('', '_blank');
    try {
      const r = await link.mutateAsync();
      const target = shareTargets(r.shareUrl, text, `${r.shareUrl}/image.png`).find(
        (t) => t.key === key,
      );
      if (tab) tab.location.href = target.href;
      else window.location.href = target.href;
    } catch {
      tab?.close();
    }
  }
  async function copyNew() {
    try {
      const r = await link.mutateAsync();
      await navigator.clipboard?.writeText(r.shareUrl);
      toast.success('Link copied');
    } catch {
      /* error toast from the mutation */
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title="Share image"
      description="Post it to your status and stories, or send it with a link."
      footer={
        <Button variant="outline" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="space-y-4">
        <SocialShare
          url={url}
          text={text}
          imageUrl={url ? `${url}/image.png` : null}
          onPick={pick}
          busy={link.isPending}
          leading={
            canShareFiles ? (
              <ShareTile
                label="Status"
                busy={busy}
                onClick={shareFile}
                icon={<Share2 className="size-5" />}
              />
            ) : null
          }
        />
        {canShareFiles && (
          <p className="text-xs text-muted-foreground">
            <strong className="font-medium text-foreground">Status</strong> opens your phone’s share
            menu with the picture itself, for WhatsApp status, Instagram stories and more.
          </p>
        )}
        {url ? (
          <div className="space-y-2">
            <div className="flex min-w-0 items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded-md bg-muted px-2 py-1.5 text-xs">
                {url}
              </code>
              <span className="shrink-0">
                <CopyButton text={url} label="Copy link" />
              </span>
            </div>
            <button
              type="button"
              className="text-xs text-muted-foreground underline"
              onClick={() => stop.mutate()}
            >
              Stop sharing (turn the link off)
            </button>
          </div>
        ) : (
          <Button variant="outline" className="w-full" onClick={copyNew} loading={link.isPending}>
            <Link2 className="size-4" /> Copy a share link
          </Button>
        )}
      </div>
    </Dialog>
  );
}
