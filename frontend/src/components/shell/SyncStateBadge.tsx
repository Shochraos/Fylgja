import { CircleAlertIcon, ClockIcon, TriangleAlertIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Spinner } from '@/components/ui/spinner';
import type { SyncState } from '@/lib/sync-state';

interface SyncStateBadgeProps {
  readonly state: SyncState;
  readonly label: string;
}

/** A login's sync state as the mockup's badge: text always, an icon where it needs attention. */
export function SyncStateBadge({ state, label }: SyncStateBadgeProps) {
  switch (state) {
    case 'synced':
      return <Badge variant="success">{label}</Badge>;
    case 'syncing':
      return (
        <Badge variant="secondary">
          <Spinner aria-hidden="true" />
          {label}
        </Badge>
      );
    case 'approvalNeeded':
      return (
        <Badge variant="warning">
          <TriangleAlertIcon aria-hidden="true" strokeWidth={1.75} />
          {label}
        </Badge>
      );
    case 'failed':
      return (
        <Badge variant="destructive">
          <CircleAlertIcon aria-hidden="true" strokeWidth={1.75} />
          {label}
        </Badge>
      );
    case 'neverSynced':
      return (
        <Badge variant="outline">
          <ClockIcon aria-hidden="true" strokeWidth={1.75} />
          {label}
        </Badge>
      );
  }
}
