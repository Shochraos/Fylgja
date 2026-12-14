import type { SyncSummary } from '@/lib/sync-state';

/** The small status dot beside a bank or the sync summary; the text next to it carries the meaning. */
export function SyncDot({ tone }: { readonly tone: SyncSummary['tone'] }) {
  switch (tone) {
    case 'synced':
      return <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-positive" />;
    case 'approvalNeeded':
      return <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-warning" />;
    case 'failed':
      return <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-destructive" />;
    case 'syncing':
      return <span aria-hidden="true" className="size-2 shrink-0 animate-pulse rounded-full bg-muted-foreground" />;
    case 'neverSynced':
    case 'none':
      return <span aria-hidden="true" className="size-2 shrink-0 rounded-full border border-muted-foreground" />;
  }
}
