import { useQuery } from '@tanstack/react-query';
import { Coins } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { SectionTabs } from '@/components/SectionTabs';
import { Badge } from '@/components/ui/misc';

export function ContentTabs() {
  return (
    <SectionTabs
      label="Content Studio"
      tabs={[
        ['content', 'Create images', true],
        ['content/copy', 'Write copy'],
        ['content/social', 'Post to Facebook & Instagram'],
        ['content/calendar', 'Calendar'],
        ['content/gallery', 'Gallery'],
        ['content/brand', 'Brand kit'],
        ['content/bio', 'Link in bio'],
      ]}
    />
  );
}

export function useContentMeta(workspace) {
  return useQuery({
    queryKey: ['content-meta', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/content/meta`),
  });
}

export function CreditsBadge({ credits }) {
  if (!credits) return null;
  return (
    <Badge variant="secondary" className="gap-1">
      <Coins className="size-3.5" />
      {credits.limit == null
        ? 'Unlimited image credits'
        : `${credits.left} of ${credits.limit} image credits left`}
    </Badge>
  );
}

export const STYLE_LABELS = {
  photo: 'Photo',
  studio: 'Studio',
  lifestyle: 'Lifestyle',
  flat: 'Flat illustration',
  '3d': '3D',
  watercolor: 'Watercolour',
  minimal: 'Minimal',
  bold: 'Bold graphic',
};
export const FORMAT_LABELS = {
  '1:1': 'Square 1:1',
  '4:5': 'Portrait 4:5',
  '9:16': 'Story 9:16',
  '16:9': 'Wide 16:9',
};
export const ASPECT = {
  '1:1': 'aspect-square',
  '4:5': 'aspect-[4/5]',
  '9:16': 'aspect-[9/16]',
  '16:9': 'aspect-video',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Create images in the background (D-122) and wait for them: start with `?background=1`, then
 * check every few seconds. Detailed flyers can take a minute or two, longer than the hosting
 * proxy keeps one request open. Resolves like the old synchronous call: `{ items, credits }`
 * (or `{ item, credits }` for an edit).
 */
export async function runImageJob(workspace, path, body, { onWait } = {}) {
  const start = await api.post(`/w/${workspace.id}${path}?background=1`, body);
  const id = start.generation.id;
  const until = Date.now() + 12 * 60_000;
  let delay = 2500;
  while (Date.now() < until) {
    await sleep(delay);
    delay = Math.min(delay + 500, 5000);
    let r;
    try {
      r = await api.get(`/w/${workspace.id}/content/generations/${id}`);
    } catch (e) {
      // A blip while checking (phone switching networks, server restart): keep waiting.
      if (e.status === 0 || e.status >= 500) continue;
      throw e;
    }
    const g = r.generation;
    onWait?.(g.status);
    if (g.status === 'done') return { items: g.items, item: g.items[0], credits: r.credits };
    if (g.status === 'failed') {
      const err = new ApiError(g.error?.status ?? 500, { error: g.error });
      if (err.code === 'PLAN_LIMIT')
        window.dispatchEvent(
          new CustomEvent('plan:limit', { detail: { message: err.message, details: err.details } }),
        );
      throw err;
    }
  }
  throw new ApiError(504, {
    error: {
      code: 'TIMEOUT',
      message: 'Creating the image is taking too long. Check the Gallery in a few minutes.',
    },
  });
}
