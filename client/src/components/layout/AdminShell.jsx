import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  AtSign,
  ArrowLeft,
  Bot,
  Building2,
  Cpu,
  FileText,
  Flag,
  Gauge,
  Inbox,
  ListChecks,
  LogOut,
  Mail,
  Menu as MenuIcon,
  Moon,
  Package,
  Settings,
  Star,
  Sun,
  Users,
  X,
  MessageCircle,
  PhoneCall,
  CreditCard,
  Rocket,
  LifeBuoy,
  Globe,
  Megaphone,
} from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useMe } from '@/hooks/useSession';
import { useTheme } from '@/hooks/useTheme';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/misc';
import { BrandMark } from './Brand';
import { DemoBadge } from './Banners';

export const ADMIN_NAV = [
  { to: '/app/admin', label: 'Dashboard', icon: Gauge, end: true },
  { to: '/app/admin/users', label: 'Users', icon: Users },
  { to: '/app/admin/workspaces', label: 'Workspaces', icon: Building2 },
  { to: '/app/admin/plans', label: 'Plans', icon: Package },
  { to: '/app/admin/billing', label: 'Billing', icon: CreditCard },
  { to: '/app/admin/ai', label: 'AI', icon: Bot },
  { to: '/app/admin/messaging', label: 'Messaging', icon: MessageCircle },
  { to: '/app/admin/voice', label: 'Voice', icon: PhoneCall },
  { to: '/app/admin/email', label: 'Business Email', icon: AtSign },
  { to: '/app/admin/growth', label: 'Growth Agent', icon: Rocket },
  { to: '/app/admin/review-leads', label: 'Review leads', icon: Star },
  { to: '/app/admin/marketers', label: 'Marketers', icon: Megaphone },
  { to: '/app/admin/domains', label: 'Domains & Hosting', icon: Globe },
  { to: '/app/admin/settings', label: 'Settings', icon: Settings },
  { to: '/app/admin/flags', label: 'Feature flags', icon: Flag },
  { to: '/app/admin/email-templates', label: 'Email templates', icon: Mail },
  { to: '/app/admin/jobs', label: 'Jobs', icon: ListChecks },
  { to: '/app/admin/logs', label: 'Logs', icon: FileText },
  { to: '/app/admin/support', label: 'Support & help', icon: LifeBuoy },
  { to: '/app/admin/messages', label: 'Contact messages', icon: Inbox },
  { to: '/app/admin/system', label: 'System', icon: Cpu },
];

export function AdminShell() {
  const { data: me } = useMe();
  const { theme, toggle } = useTheme();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);
  const first = me?.workspaces?.[0];

  const logout = async () => {
    await api.post('/auth/logout');
    qc.clear();
    navigate('/app/login');
  };

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="flex h-16 items-center justify-between px-5">
        <Link to="/app/admin" className="flex items-center gap-2">
          <BrandMark />
          <Badge variant="default">Admin</Badge>
        </Link>
        <Button
          variant="ghost"
          size="icon"
          className="lg:hidden"
          onClick={() => setOpen(false)}
          aria-label="Close menu"
        >
          <X />
        </Button>
      </div>
      <nav aria-label="Admin" className="flex-1 space-y-0.5 overflow-y-auto px-3 py-2">
        {ADMIN_NAV.map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) =>
              cn(
                'flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium',
                isActive
                  ? 'bg-primary/10 text-primary'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              )
            }
          >
            <Icon className="size-4" aria-hidden /> {label}
          </NavLink>
        ))}
      </nav>
      <div className="space-y-1 border-t border-border p-3">
        {first && (
          <Link
            to={`/app/w/${first.id}`}
            className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <ArrowLeft className="size-4" aria-hidden /> Back to dashboard
          </Link>
        )}
        <button
          onClick={toggle}
          className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}{' '}
          {theme === 'dark' ? 'Light mode' : 'Dark mode'}
        </button>
        <button
          onClick={logout}
          className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <LogOut className="size-4" aria-hidden /> Sign out
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-dvh">
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 border-r border-border bg-sidebar lg:block">
        {sidebar}
      </aside>
      {open && (
        <div
          className="fixed inset-0 z-50 lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Menu"
        >
          <div className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 max-w-[85vw] bg-sidebar shadow-xl">
            {sidebar}
          </aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-border bg-background/85 px-4 backdrop-blur sm:px-6">
          <Button
            variant="ghost"
            size="icon"
            className="lg:hidden"
            onClick={() => setOpen(true)}
            aria-label="Open menu"
          >
            <MenuIcon />
          </Button>
          <span className="text-sm font-semibold lg:hidden">Admin</span>
          <div className="ml-auto flex items-center gap-3">
            <DemoBadge />
            <span className="hidden text-sm text-muted-foreground sm:inline">
              {me?.user?.email} · <span className="capitalize">{me?.user?.platformRole}</span>
            </span>
          </div>
        </header>
        <main id="main" className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:py-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
