import { Link } from '@tanstack/react-router';
import { LandmarkIcon } from 'lucide-react';
import type { ReactElement } from 'react';
import { FullText } from '@/components/FullText';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ItemContent, ItemTitle } from '@/components/ui/item';
import { Skeleton } from '@/components/ui/skeleton';
import { messageFor } from '@/lib/auth-messages';
import { SyncDot } from './SyncDot';
import { SyncStateBadge } from './SyncStateBadge';
import { type SyncOverview, useSyncOverview } from './use-sync-overview';

interface SyncStatusMenuProps {
  /** The button that opens the menu: the header's Sync button or the sidebar rail's icon. */
  readonly children: ReactElement;
  readonly side?: 'bottom' | 'right';
}

/** The bank sync menu: every bank login with its sync state, each linking to Banks and sync. Read-only. */
export function SyncStatusMenu({ children, side = 'bottom' }: SyncStatusMenuProps) {
  const overview = useSyncOverview();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent side={side} align="end" className="w-80">
        <DropdownMenuLabel>Bank sync</DropdownMenuLabel>
        <SyncMenuLogins overview={overview} />
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link to="/settings/banks">
            <LandmarkIcon aria-hidden="true" strokeWidth={1.75} />
            Manage bank connections
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SyncMenuLogins({ overview }: { readonly overview: SyncOverview }) {
  switch (overview.kind) {
    case 'loading':
      return (
        <div role="status" aria-label="Bank sync, loading" className="flex flex-col gap-2 px-2 py-1.5">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      );
    case 'failed':
      return (
        <div className="p-1">
          <ErrorAlert title="Sync status could not be loaded" message={messageFor(overview.reason)} onRetry={overview.retry} />
        </div>
      );
    case 'ready':
      if (overview.items.length === 0) {
        return (
          <DropdownMenuItem asChild>
            <Link to="/settings/banks">
              <SyncDot tone="none" />
              No bank connected
            </Link>
          </DropdownMenuItem>
        );
      }
      return overview.items.map((item) => (
        <DropdownMenuItem key={item.id} asChild>
          <Link to="/settings/banks">
            <SyncDot tone={item.state} />
            <ItemContent>
              <ItemTitle>
                <FullText>{item.label}</FullText>
              </ItemTitle>
            </ItemContent>
            <SyncStateBadge state={item.state} label={item.status} />
          </Link>
        </DropdownMenuItem>
      ));
  }
}
