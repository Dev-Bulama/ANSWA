import { useQuery } from '@tanstack/react-query';
import { Coins } from 'lucide-react';
import { api } from '@/lib/api';
import { SectionTabs } from '@/components/SectionTabs';
import { Badge } from '@/components/ui/misc';

export function ContentTabs() {
  return (
    <SectionTabs
      label="Content Studio"
      tabs={[
        ['content', 'Create images', true],
        ['content/copy', 'Write copy'],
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
