import { Link, type LinkProps } from '@tanstack/react-router';
import { CalendarRangeIcon, LayoutDashboardIcon, type LucideIcon, SettingsIcon, TagsIcon } from 'lucide-react';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar';
import { SyncSummary } from './SyncSummary';

interface NavEntry {
  readonly to: NonNullable<LinkProps['to']>;
  readonly label: string;
  readonly icon: LucideIcon;
}

const views: readonly NavEntry[] = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboardIcon },
  { to: '/categories', label: 'Categories', icon: TagsIcon },
  { to: '/forecast', label: 'Forecast', icon: CalendarRangeIcon },
];

const settings: NavEntry = { to: '/settings', label: 'Settings', icon: SettingsIcon };

/** The left navigation: the three views, the bank sync summary and Settings, nothing else. */
export function AppSidebar() {
  const { state, isMobile } = useSidebar();
  const rail = state === 'collapsed' && !isMobile;
  return (
    <Sidebar side="left" collapsible="icon">
      <SidebarHeader>
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-sidebar-primary text-sidebar-primary-foreground">
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            className="size-5 fill-none stroke-current"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M3 7h5v5h5v5h8" />
          </svg>
        </span>
        {rail ? null : <span className="truncate text-base font-semibold">Finance Tracker</span>}
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <nav aria-label="Views">
            <SidebarGroupLabel>Views</SidebarGroupLabel>
            <SidebarMenu>
              {views.map((entry) => (
                <NavItem key={entry.to} entry={entry} />
              ))}
            </SidebarMenu>
          </nav>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <SyncSummary />
        <SidebarMenu>
          <NavItem entry={settings} />
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}

/**
 * One navigation link; the link marks itself `aria-current="page"` on its route.
 * On the rail its label shows as a tooltip; expanded, the label is visible.
 */
function NavItem({ entry: { to, label, icon: Icon } }: { readonly entry: NavEntry }) {
  const { isMobile, state, setOpenMobile } = useSidebar();
  const rail = state === 'collapsed' && !isMobile;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild {...(rail ? { tooltip: label } : {})}>
        <Link to={to} activeOptions={{ exact: to === '/' }} onClick={() => isMobile && setOpenMobile(false)}>
          <Icon aria-hidden="true" strokeWidth={1.75} />
          <span>{label}</span>
        </Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}
