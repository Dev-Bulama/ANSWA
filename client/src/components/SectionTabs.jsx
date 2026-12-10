import { NavLink } from 'react-router-dom';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { cn } from '@/lib/utils';

/** Route-linked tab strip for a dashboard section. tabs: [[path, label, end?]] */
export function SectionTabs({ tabs, label, className }) {
  const { workspace } = useWorkspace();
  return (
    <nav
      aria-label={label}
      data-tour="tabs"
      className={cn('-mx-1 mb-5 flex gap-1 overflow-x-auto border-b border-border px-1', className)}
    >
      {tabs.map(([path, text, end]) => (
        <NavLink
          key={path}
          to={wsPath(workspace, path)}
          end={end}
          className={({ isActive }) =>
            cn(
              '-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium',
              isActive
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            )
          }
        >
          {text}
        </NavLink>
      ))}
    </nav>
  );
}
