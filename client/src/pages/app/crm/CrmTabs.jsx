import { NavLink } from 'react-router-dom';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { cn } from '@/lib/utils';

const TABS = [
  ['contacts', 'Contacts'],
  ['pipeline', 'Pipeline'],
  ['tasks', 'Tasks'],
];

/** Section tabs shared by Contacts & Leads pages. */
export function CrmTabs({ className }) {
  const { workspace } = useWorkspace();
  return (
    <nav
      aria-label="Contacts & Leads"
      className={cn('-mx-1 mb-5 flex gap-1 overflow-x-auto border-b border-border px-1', className)}
    >
      {TABS.map(([path, label]) => (
        <NavLink
          key={path}
          to={wsPath(workspace, path)}
          end={path !== 'contacts'}
          className={({ isActive }) =>
            cn(
              '-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium',
              isActive
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            )
          }
        >
          {label}
        </NavLink>
      ))}
    </nav>
  );
}
