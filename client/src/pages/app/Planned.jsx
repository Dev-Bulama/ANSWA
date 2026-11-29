import { CalendarClock } from 'lucide-react';
import { useBootstrap } from '@/hooks/useSession';
import { Badge } from '@/components/ui/misc';
import { Card } from '@/components/ui/card';

/**
 * Shown for modules scheduled in a later build phase. It tells the owner what
 * the module will do; there are no fake controls.
 */
export default function Planned({ item }) {
  const { data } = useBootstrap();
  const Icon = item.icon;
  const comingSoon = item.flag && data?.features?.[item.flag]?.comingSoon;
  return (
    <div className="mx-auto max-w-2xl py-6">
      <Card className="p-8 text-center">
        <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-primary/10 text-primary">
          <Icon className="size-7" aria-hidden />
        </span>
        <div className="mt-5 flex items-center justify-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">{item.label}</h1>
          <Badge variant={comingSoon ? 'warning' : 'secondary'}>
            {comingSoon ? 'Coming soon' : 'On the way'}
          </Badge>
        </div>
        <p className="mx-auto mt-3 max-w-lg text-muted-foreground">{item.blurb}</p>
        <p className="mt-6 inline-flex items-center gap-2 rounded-full bg-muted px-3 py-1.5 text-sm text-muted-foreground">
          <CalendarClock className="size-4" aria-hidden /> We’ll let you know here as soon as it’s
          ready.
        </p>
      </Card>
    </div>
  );
}
