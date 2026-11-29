import { NavLink, Outlet } from 'react-router-dom';
import { SETTINGS_NAV } from '@/lib/nav';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { PageHeader } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

export default function SettingsLayout() {
  const { workspace } = useWorkspace();
  return (
    <div>
      <PageHeader title="Settings" description="Manage your business profile, team and account." />
      <div className="grid gap-6 md:grid-cols-[200px_1fr]">
        <nav
          aria-label="Settings"
          className="-mx-1 flex gap-1 overflow-x-auto px-1 md:mx-0 md:flex-col md:px-0"
        >
          {SETTINGS_NAV.map((s) => (
            <NavLink
              key={s.key}
              to={wsPath(workspace, s.path)}
              className={({ isActive }) =>
                cn(
                  'whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium',
                  isActive
                    ? 'bg-primary/10 text-primary'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                )
              }
            >
              {s.label}
            </NavLink>
          ))}
        </nav>
        <div className="min-w-0 space-y-6">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
