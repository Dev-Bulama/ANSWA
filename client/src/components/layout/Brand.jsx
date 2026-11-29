import { MessageSquare } from 'lucide-react';
import { useBootstrap } from '@/hooks/useSession';
import { cn } from '@/lib/utils';

export function BrandMark({ className, showName = true }) {
  const { data } = useBootstrap();
  const b = data?.branding;
  const dark = document.documentElement.classList.contains('dark');
  const logo = dark && b?.logoDarkUrl ? b.logoDarkUrl : b?.logoUrl;
  if (logo) return <img src={logo} alt={b?.name ?? ''} className={cn('h-8 w-auto', className)} />;
  return (
    <span className={cn('flex items-center gap-2 font-semibold', className)}>
      <span className="grid h-8 w-8 place-items-center rounded-lg bg-primary text-primary-foreground">
        <MessageSquare className="size-4" aria-hidden />
      </span>
      {showName && <span className="text-base tracking-tight">{b?.name ?? ''}</span>}
    </span>
  );
}
