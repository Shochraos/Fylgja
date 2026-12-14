import { CircleCheckIcon, ClockIcon, LandmarkIcon, type LucideIcon, RefreshCwIcon, TriangleAlertIcon } from 'lucide-react';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/components/ui/sidebar';
import { formatRelative } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import type { SyncSummary as Summary } from '@/lib/sync-state';
import { SyncDot } from './SyncDot';
import { SyncStatusMenu } from './SyncStatusMenu';
import { useSyncOverview } from './use-sync-overview';

const railIcons: Record<Summary['tone'], LucideIcon> = {
  failed: TriangleAlertIcon,
  approvalNeeded: TriangleAlertIcon,
  syncing: RefreshCwIcon,
  neverSynced: ClockIcon,
  synced: CircleCheckIcon,
  none: LandmarkIcon,
};

/**
 * The sidebar's bank sync line: the summary and the last sync while the sidebar
 * is expanded (and in the phone sheet); one icon that opens the sync menu on the rail.
 */
export function SyncSummary() {
  const { state, isMobile } = useSidebar();
  const overview = useSyncOverview();
  const locale = useLocale();
  const { summary } = overview;

  if (state === 'collapsed' && !isMobile) {
    const Icon = railIcons[summary.tone];
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SyncStatusMenu side="right">
            <SidebarMenuButton title={summary.text} aria-label={`Bank sync: ${summary.text}`}>
              <Icon aria-hidden="true" strokeWidth={1.75} />
            </SidebarMenuButton>
          </SyncStatusMenu>
        </SidebarMenuItem>
      </SidebarMenu>
    );
  }

  const lastSync = overview.kind === 'ready' ? overview.lastSync : null;
  return (
    <div className="flex flex-col gap-1 rounded-md bg-sidebar-accent/50 px-2.5 py-2 text-xs">
      <span className="flex items-center gap-2 font-medium">
        <SyncDot tone={summary.tone} />
        {summary.text}
      </span>
      {lastSync === null ? null : <span className="tabular-nums">Last sync {formatRelative(lastSync, new Date(), locale)}</span>}
    </div>
  );
}
