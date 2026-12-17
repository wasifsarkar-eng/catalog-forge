import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  Bell,
  Building2,
  ClipboardCheck,
  Cog,
  FileOutput,
  LayoutDashboard,
  LayoutTemplate,
  ListChecks,
  LogOut,
  Menu as MenuIcon,
  Moon,
  Server,
  Sun,
  UserCircle,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../lib/auth';
import { get } from '../lib/api';
import { cx } from './ui';

export function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  const toggle = () => {
    const next = !dark;
    document.documentElement.classList.toggle('dark', next);
    try {
      localStorage.setItem('cf:theme', next ? 'dark' : 'light');
    } catch {
      /* ignore */
    }
    setDark(next);
  };
  return { dark, toggle };
}

function NavItem({ to, icon, label, end, badge, onClick }: { to: string; icon: React.ReactNode; label: string; end?: boolean; badge?: number; onClick?: () => void }) {
  return (
    <NavLink
      to={to}
      end={end}
      onClick={onClick}
      className={({ isActive }) => cx('flex items-center gap-2.5 h-8 px-2.5 rounded-md text-[13px]', isActive ? 'bg-hover text-fg font-medium' : 'text-fg-muted hover:bg-hover hover:text-fg')}
    >
      <span className="shrink-0 [&>svg]:size-4">{icon}</span>
      <span className="flex-1 truncate">{label}</span>
      {!!badge && <span className="rounded-full bg-accent text-accent-fg text-[10px] px-1.5 leading-4 font-semibold">{badge > 99 ? '99+' : badge}</span>}
    </NavLink>
  );
}

export function AppShell() {
  const { user, logout, isStaff, isSuper } = useAuth();
  const { dark, toggle } = useTheme();
  const nav = useNavigate();
  const loc = useLocation();
  const [unread, setUnread] = useState(0);
  const [mobileOpen, setMobileOpen] = useState(false);
  const inProject = /^\/projects\//.test(loc.pathname);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () => get<{ unread: number }>('/notifications').then((r) => alive && setUnread(r.unread)).catch(() => {});
    load();
    const t = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [loc.pathname]);

  // In a project the spreadsheet gets maximum width: sidebar collapses to icons
  useEffect(() => setCollapsed(inProject), [inProject]);
  const close = () => setMobileOpen(false);

  const sidebar = (
    <nav className={cx('flex flex-col h-full bg-subtle border-r border-line', collapsed ? 'w-[52px] items-center' : 'w-56')} aria-label="Main">
      <div className={cx('flex items-center h-12 border-b border-line shrink-0', collapsed ? 'justify-center' : 'px-3 gap-2')}>
        <button onClick={() => (window.innerWidth < 768 ? close() : setCollapsed((c) => !c))} className="size-7 rounded-md bg-accent text-accent-fg flex items-center justify-center font-bold text-xs" title="Toggle sidebar">
          CF
        </button>
        {!collapsed && <span className="font-semibold text-[13px]">Catalog Forge</span>}
      </div>
      <div className={cx('flex-1 overflow-y-auto py-2 space-y-0.5', collapsed ? 'px-1.5 w-full' : 'px-2')}>
        {collapsed ? (
          <>
            <IconNav to="/" end icon={<LayoutDashboard />} label="Projects" />
            <IconNav to="/notifications" icon={<Bell />} label="Notifications" badge={unread} />
            <IconNav to="/templates" icon={<LayoutTemplate />} label="Templates" />
            <IconNav to="/export-profiles" icon={<FileOutput />} label="Export profiles" />
            {isStaff && <IconNav to="/admin" icon={<ClipboardCheck />} label="Admin" />}
          </>
        ) : (
          <>
            <NavItem to="/" end icon={<LayoutDashboard />} label="Projects" onClick={close} />
            <NavItem to="/notifications" icon={<Bell />} label="Notifications" badge={unread} onClick={close} />
            <NavItem to="/templates" icon={<LayoutTemplate />} label="Templates" onClick={close} />
            <NavItem to="/export-profiles" icon={<FileOutput />} label="Export profiles" onClick={close} />
            {isStaff && (
              <>
                <div className="pt-4 pb-1 px-2.5 text-[11px] font-medium uppercase tracking-wide text-fg-subtle">Admin</div>
                <NavItem to="/admin" end icon={<ClipboardCheck />} label="Overview & reviews" onClick={close} />
                <NavItem to="/admin/projects" icon={<ListChecks />} label="All projects" onClick={close} />
                <NavItem to="/admin/clients" icon={<Building2 />} label="Clients" onClick={close} />
                {isSuper && <NavItem to="/admin/users" icon={<Users />} label="Users & roles" onClick={close} />}
                <NavItem to="/admin/jobs" icon={<Server />} label="Background jobs" onClick={close} />
                <NavItem to="/admin/activity" icon={<Activity />} label="Activity log" onClick={close} />
                {isSuper && <NavItem to="/admin/settings" icon={<Cog />} label="System" onClick={close} />}
              </>
            )}
          </>
        )}
      </div>
      <div className={cx('border-t border-line p-2 shrink-0 space-y-0.5', collapsed && 'w-full px-1.5')}>
        {collapsed ? (
          <>
            <button onClick={toggle} className="w-full h-8 flex items-center justify-center rounded-md text-fg-muted hover:bg-hover" title={dark ? 'Light mode' : 'Dark mode'}>
              {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </button>
            <IconNav to="/account" icon={<UserCircle />} label={user?.name ?? 'Account'} />
          </>
        ) : (
          <>
            <button onClick={toggle} className="w-full flex items-center gap-2.5 h-8 px-2.5 rounded-md text-[13px] text-fg-muted hover:bg-hover hover:text-fg">
              {dark ? <Sun className="size-4" /> : <Moon className="size-4" />} {dark ? 'Light mode' : 'Dark mode'}
            </button>
            <NavItem to="/account" icon={<UserCircle />} label={user?.name ?? 'Account'} onClick={close} />
            <button
              onClick={async () => {
                await logout();
                nav('/login');
              }}
              className="w-full flex items-center gap-2.5 h-8 px-2.5 rounded-md text-[13px] text-fg-muted hover:bg-hover hover:text-fg"
            >
              <LogOut className="size-4" /> Sign out
            </button>
          </>
        )}
      </div>
    </nav>
  );

  return (
    <div className="h-full flex">
      <div className="hidden md:block h-full shrink-0">{sidebar}</div>
      {mobileOpen && (
        <div className="md:hidden fixed inset-0 z-40 flex">
          <div className="h-full">{sidebar}</div>
          <div className="flex-1 bg-black/30" onClick={close} />
        </div>
      )}
      <main className="flex-1 min-w-0 h-full flex flex-col">
        <div className="md:hidden flex items-center gap-2 h-11 px-3 border-b border-line shrink-0">
          <button onClick={() => (setCollapsed(false), setMobileOpen(true))} aria-label="Open menu" className="p-1">
            {mobileOpen ? <X className="size-5" /> : <MenuIcon className="size-5" />}
          </button>
          <span className="font-semibold">Catalog Forge</span>
        </div>
        <div className="flex-1 min-h-0">
          <Outlet />
        </div>
      </main>
    </div>
  );
}

function IconNav({ to, icon, label, end, badge }: { to: string; icon: React.ReactNode; label: string; end?: boolean; badge?: number }) {
  return (
    <NavLink
      to={to}
      end={end}
      title={label}
      aria-label={label}
      className={({ isActive }) => cx('relative w-full h-8 flex items-center justify-center rounded-md [&>svg]:size-4', isActive ? 'bg-hover text-fg' : 'text-fg-muted hover:bg-hover hover:text-fg')}
    >
      {icon}
      {!!badge && <span className="absolute top-1 right-1.5 size-2 rounded-full bg-accent" />}
    </NavLink>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: React.ReactNode; subtitle?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-5 border-b border-line">
      <div className="min-w-0">
        <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
        {subtitle && <div className="text-fg-muted text-[13px] mt-0.5">{subtitle}</div>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}
