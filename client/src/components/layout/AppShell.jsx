import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import PageTour, { TourButton } from './PageTour';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Bell,
  Check,
  ChevronsUpDown,
  LogOut,
  Menu as MenuIcon,
  Moon,
  Plus,
  Shield,
  Sun,
  User,
  X,
  Building2,
  LifeBuoy,
  Megaphone,
} from 'lucide-react';
import { api } from '@/lib/api';
import { cn, timeAgo } from '@/lib/utils';
import { WORKSPACE_NAV } from '@/lib/nav';
import { getSocket, disconnectSocket } from '@/lib/socket';
import { syncPush } from '@/lib/push';
import { useBootstrap, useMe } from '@/hooks/useSession';
import { useTheme } from '@/hooks/useTheme';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Button } from '@/components/ui/button';
import { Avatar, Badge } from '@/components/ui/misc';
import { Menu, MenuItem, MenuLabel, MenuSeparator } from '@/components/ui/menu';
import { BrandMark } from './Brand';
import { UpgradeDialog } from './UpgradeDialog';
import { PaymentAlarm } from './PaymentAlarm';
import { RenewalPrompt } from './RenewalPrompt';
import {
  DemoBadge,
  ImpersonationBanner,
  MaintenanceBanner,
  SetupDeadlineBanner,
  SuspendedBanner,
  VerifyEmailBanner,
} from './Banners';

function SidebarNav({ onNavigate }) {
  const { workspace } = useWorkspace();
  const { data: boot } = useBootstrap();
  const flags = boot?.features ?? {};
  const { data: counts } = useQuery({
    queryKey: ['inbox-counts', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/inbox/counts`),
    refetchInterval: 60_000,
    enabled: !flags.inbox || flags.inbox.enabled,
  });
  const unread = counts?.counts?.unread ?? 0;
  return (
    <nav aria-label="Workspace" className="flex-1 space-y-0.5 overflow-y-auto px-3 py-3">
      {WORKSPACE_NAV.map((item) => {
        const flag = item.flag ? flags[item.flag] : null;
        if (flag && !flag.enabled) return null;
        const Icon = item.icon;
        return (
          <NavLink
            key={item.key}
            to={wsPath(workspace, item.path)}
            end={item.path === ''}
            onClick={onNavigate}
            className={({ isActive }) =>
              cn(
                'group flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                isActive
                  ? 'bg-primary/10 text-primary'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              )
            }
          >
            <Icon className="size-4 shrink-0" aria-hidden />
            <span className="flex-1 truncate">{item.label}</span>
            {item.key === 'inbox' && unread > 0 && (
              <span
                className="rounded-full bg-primary px-1.5 text-[11px] font-semibold text-primary-foreground"
                aria-label={`${unread} unread`}
              >
                {unread > 99 ? '99+' : unread}
              </span>
            )}
            {flag?.comingSoon && (
              <Badge variant="secondary" className="px-1.5 text-[10px]">
                Soon
              </Badge>
            )}
          </NavLink>
        );
      })}
    </nav>
  );
}

function WorkspaceSwitcher() {
  const { data } = useMe();
  const { workspace } = useWorkspace();
  const navigate = useNavigate();
  const list = data?.workspaces ?? [];
  return (
    <Menu
      align="start"
      label="Switch workspace"
      className="w-64"
      trigger={({ toggle, ...aria }) => (
        <button
          onClick={toggle}
          {...aria}
          className="flex w-full items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-2 text-left hover:bg-muted"
        >
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-primary/12 text-xs font-bold text-primary">
            {workspace.name[0]}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">{workspace.name}</span>
            <span className="block truncate text-xs text-muted-foreground">
              {workspace.plan?.name} plan
            </span>
          </span>
          <ChevronsUpDown className="size-4 text-muted-foreground" aria-hidden />
        </button>
      )}
    >
      <MenuLabel>Workspaces</MenuLabel>
      {list.map((w) => (
        <MenuItem key={w.id} onClick={() => navigate(wsPath(w))}>
          <Building2 />
          <span className="flex-1 truncate">{w.name}</span>
          {w.id === workspace.id && <Check className="!text-primary" />}
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuItem onClick={() => navigate('/app/new-workspace')}>
        <Plus /> New workspace
      </MenuItem>
    </Menu>
  );
}

function NotificationsBell() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const key = ['notifications', workspace.id];
  const { data } = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/notifications`),
  });
  const markAll = async () => {
    await api.post(`/w/${workspace.id}/notifications/read`, {});
    qc.invalidateQueries({ queryKey: key });
  };
  const open = async (n) => {
    if (!n.readAt) {
      await api.post(`/w/${workspace.id}/notifications/read`, { id: n.id });
      qc.invalidateQueries({ queryKey: key });
    }
    // Links are stored as full app paths; older ones may be workspace-relative.
    if (n.link)
      navigate(n.link.startsWith('/app/') ? n.link : wsPath(workspace, n.link.replace(/^\//, '')));
  };
  const unread = data?.unread ?? 0;
  return (
    <Menu
      label="Notifications"
      mobileSheet
      className="w-[22rem] p-0"
      trigger={({ toggle, ...aria }) => (
        <Button
          variant="ghost"
          size="icon"
          onClick={toggle}
          {...aria}
          aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}
          className="relative"
        >
          <Bell />
          {unread > 0 && (
            <span className="absolute right-1 top-1 grid h-4 min-w-4 place-items-center rounded-full bg-danger px-1 text-[10px] font-bold text-white">
              {unread > 9 ? '9+' : unread}
            </span>
          )}
        </Button>
      )}
    >
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <p className="text-sm font-semibold">Notifications</p>
        {unread > 0 && (
          <button className="text-xs font-medium text-primary hover:underline" onClick={markAll}>
            Mark all read
          </button>
        )}
      </div>
      <div className="max-h-96 overflow-y-auto p-1.5">
        {(data?.notifications ?? []).length === 0 ? (
          <p className="px-3 py-8 text-center text-sm text-muted-foreground">
            You’re all caught up.
          </p>
        ) : (
          data.notifications.map((n) => (
            <MenuItem key={n.id} onClick={() => open(n)} className="items-start py-2.5">
              <span
                className={cn(
                  'mt-1.5 h-2 w-2 shrink-0 rounded-full',
                  n.readAt ? 'bg-transparent' : 'bg-primary',
                )}
                aria-hidden
              />
              <span className="min-w-0 flex-1">
                <span className={cn('block text-sm', !n.readAt && 'font-semibold')}>{n.title}</span>
                {n.body && <span className="block text-xs text-muted-foreground">{n.body}</span>}
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  {timeAgo(n.createdAt)}
                </span>
              </span>
            </MenuItem>
          ))
        )}
      </div>
    </Menu>
  );
}

function UserMenu() {
  const { data } = useMe();
  const { workspace } = useWorkspace();
  const { theme, toggle } = useTheme();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const user = data.user;
  const logout = async () => {
    await api.post('/auth/logout');
    disconnectSocket();
    qc.clear();
    navigate('/app/login');
  };
  return (
    <Menu
      label="Account"
      trigger={({ toggle: t, ...aria }) => (
        <button
          onClick={t}
          {...aria}
          className="rounded-full focus-visible:outline-2"
          aria-label="Account menu"
        >
          <Avatar name={user.name} src={user.avatarUrl} />
        </button>
      )}
    >
      <div className="px-2.5 py-2">
        <p className="truncate text-sm font-semibold">{user.name}</p>
        <p className="truncate text-xs text-muted-foreground">{user.email}</p>
      </div>
      <MenuSeparator />
      <MenuItem onClick={() => navigate(wsPath(workspace, 'settings/profile'))}>
        <User /> My profile
      </MenuItem>
      <MenuItem onClick={() => navigate(wsPath(workspace, 'settings/security'))}>
        <Shield /> Security
      </MenuItem>
      {data.marketer && (
        <MenuItem onClick={() => navigate('/app/marketer')}>
          <Megaphone /> Marketer dashboard
        </MenuItem>
      )}
      <MenuItem onClick={toggle}>
        {theme === 'dark' ? <Sun /> : <Moon />} {theme === 'dark' ? 'Light mode' : 'Dark mode'}
      </MenuItem>
      {user.platformRole && !data.impersonator && (
        <>
          <MenuSeparator />
          <MenuItem onClick={() => navigate('/app/admin')}>
            <Shield /> Admin panel
          </MenuItem>
        </>
      )}
      <MenuSeparator />
      <MenuItem onClick={logout}>
        <LogOut /> Sign out
      </MenuItem>
    </Menu>
  );
}

function useRealtime(workspace) {
  const qc = useQueryClient();
  useEffect(() => {
    const s = getSocket();
    const join = () => s.emit('workspace:join', workspace.id);
    if (s.connected) join();
    s.on('connect', join);
    const onNote = (n) => {
      qc.invalidateQueries({ queryKey: ['notifications', workspace.id] });
      toast(n.title, { description: n.body ?? undefined });
    };
    s.on('notification', onNote);
    // Inbox activity: refresh lists, counts and the open conversation.
    const onInbox = (p) => {
      qc.invalidateQueries({ queryKey: ['inbox-counts', workspace.id] });
      qc.invalidateQueries({ queryKey: ['inbox', workspace.id] });
      if (p?.conversationId)
        qc.invalidateQueries({ queryKey: ['conversation', workspace.id, p.conversationId] });
    };
    s.on('message.new', onInbox);
    s.on('conversation.updated', onInbox);
    s.on('conversation.read', onInbox);
    return () => {
      s.off('connect', join);
      s.off('notification', onNote);
      s.off('message.new', onInbox);
      s.off('conversation.updated', onInbox);
      s.off('conversation.read', onInbox);
    };
  }, [workspace.id, qc]);
}

export function AppShell() {
  const [open, setOpen] = useState(false);
  const { workspace } = useWorkspace();
  const location = useLocation();
  useRealtime(workspace);
  // Notifications already allowed: keep this device connected for the signed-in person.
  useEffect(() => {
    syncPush();
  }, []);
  // The inbox and the pipeline board use the full width and height.
  const wide = /\/(inbox|pipeline)(\/|$)|\/email(\/t\/[^/]+)?$/.test(location.pathname);
  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="flex h-16 items-center justify-between px-5">
        <Link to={wsPath(workspace)} aria-label="Dashboard home">
          <BrandMark />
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
      <div className="px-3">
        <WorkspaceSwitcher />
      </div>
      <SidebarNav onNavigate={() => setOpen(false)} />
    </div>
  );

  return (
    <div className="min-h-dvh">
      <ImpersonationBanner />
      <MaintenanceBanner />
      <div className="flex">
        <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 border-r border-border bg-sidebar lg:block">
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
            <aside className="absolute inset-y-0 left-0 w-72 max-w-[85vw] border-r border-border bg-sidebar shadow-xl">
              {sidebar}
            </aside>
          </div>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <VerifyEmailBanner />
          <SetupDeadlineBanner />
          <SuspendedBanner />
          <header className="sticky top-0 z-30 flex h-16 items-center gap-2 border-b border-border bg-background/85 px-4 backdrop-blur sm:px-6">
            <Button
              variant="ghost"
              size="icon"
              className="lg:hidden"
              onClick={() => setOpen(true)}
              aria-label="Open menu"
            >
              <MenuIcon />
            </Button>
            <span className="min-w-0 truncate text-sm font-semibold lg:hidden">
              {workspace.name}
            </span>
            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              <DemoBadge />
              <TourButton />
              <Link
                to={wsPath(workspace, 'help')}
                aria-label="Help and guides"
                title="Help and guides"
                className="grid size-9 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <LifeBuoy className="size-5" />
              </Link>
              <NotificationsBell />
              <UserMenu />
            </div>
          </header>
          <main
            id="main"
            className={cn(
              'w-full flex-1',
              wide ? 'min-w-0' : 'mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:py-8',
            )}
          >
            <Outlet />
            <UpgradeDialog />
            <PaymentAlarm workspace={workspace} />
            <RenewalPrompt workspace={workspace} />
            <PageTour />
          </main>
        </div>
      </div>
    </div>
  );
}
