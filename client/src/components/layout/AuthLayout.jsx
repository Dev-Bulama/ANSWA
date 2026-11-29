import { Link } from 'react-router-dom';
import { BrandMark } from './Brand';
import { DemoBadge } from './Banners';
import { useBootstrap } from '@/hooks/useSession';

export function AuthLayout({ title, subtitle, children, footer }) {
  const { data } = useBootstrap();
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="flex items-center justify-between px-5 py-5 sm:px-8">
        <a href="/" aria-label="Home">
          <BrandMark />
        </a>
        <DemoBadge />
      </header>
      <main
        id="main"
        className="flex flex-1 items-start justify-center px-4 pb-16 pt-4 sm:items-center sm:pt-0"
      >
        <div className="w-full max-w-md">
          <div className="rounded-2xl border border-border bg-card p-6 shadow-sm sm:p-8">
            <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
            {subtitle && <p className="mt-1.5 text-sm text-muted-foreground">{subtitle}</p>}
            <div className="mt-6">{children}</div>
          </div>
          {footer && <div className="mt-5 text-center text-sm text-muted-foreground">{footer}</div>}
          <p className="mt-8 text-center text-xs text-muted-foreground">
            <a href="/legal/terms" className="hover:underline">
              Terms
            </a>{' '}
            ·{' '}
            <a href="/legal/privacy" className="hover:underline">
              Privacy
            </a>
            {data?.branding?.supportEmail && (
              <>
                {' '}
                ·{' '}
                <a href={`mailto:${data.branding.supportEmail}`} className="hover:underline">
                  Help
                </a>
              </>
            )}
          </p>
        </div>
      </main>
    </div>
  );
}

export const AuthLink = ({ to, children }) => (
  <Link to={to} className="font-medium text-primary hover:underline">
    {children}
  </Link>
);
