import { Star } from 'lucide-react';
import { SectionTabs } from '@/components/SectionTabs';
import { cn } from '@/lib/utils';

export function ReviewTabs() {
  return (
    <SectionTabs
      label="Reviews"
      tabs={[
        ['reviews', 'Reviews', true],
        ['reviews/products', 'Products'],
        ['reviews/requests', 'Requests'],
        ['reviews/settings', 'Settings'],
      ]}
    />
  );
}

export const SOURCES = {
  google: 'Google',
  facebook: 'Facebook',
  trustpilot: 'Trustpilot',
  private: 'Private feedback',
  other: 'Other',
};

export function Stars({ value, className }) {
  return (
    <span
      className={cn('inline-flex', className)}
      role="img"
      aria-label={`${value} out of 5 stars`}
    >
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          className={cn(
            'size-4',
            n <= value ? 'fill-amber-400 text-amber-400' : 'text-muted-foreground/40',
          )}
          aria-hidden
        />
      ))}
    </span>
  );
}
