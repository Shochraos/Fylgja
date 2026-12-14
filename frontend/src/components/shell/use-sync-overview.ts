import { type FailureReason, reasonOf } from '@/lib/api-errors';
import { useBankLogins } from '@/lib/bank-logins';
import { useLocale } from '@/lib/locale';
import { lastSyncOf, type SyncState, type SyncSummary, syncLabelOf, syncStateOf, syncSummaryOf } from '@/lib/sync-state';

// The bank logins as the sync menu and the sidebar summary show them.

export interface SyncItem {
  readonly id: string;
  readonly label: string;
  readonly state: SyncState;
  /** "Synced 12 minutes ago", "Approval needed", … */
  readonly status: string;
}

export type SyncOverview =
  | { readonly kind: 'loading'; readonly summary: SyncSummary }
  | { readonly kind: 'failed'; readonly summary: SyncSummary; readonly reason: FailureReason; readonly retry: () => void }
  | { readonly kind: 'ready'; readonly summary: SyncSummary; readonly items: readonly SyncItem[]; readonly lastSync: string | null };

export function useSyncOverview(): SyncOverview {
  const logins = useBankLogins();
  const locale = useLocale();
  if (logins.data === undefined) {
    if (!logins.isError) return { kind: 'loading', summary: { tone: 'none', text: 'Checking bank sync' } };
    return {
      kind: 'failed',
      summary: { tone: 'none', text: 'Sync status unavailable' },
      reason: reasonOf(logins.error),
      retry: () => void logins.refetch(),
    };
  }
  const now = new Date();
  const states = logins.data.map((login) => ({ login, state: syncStateOf(login, now) }));
  return {
    kind: 'ready',
    summary: syncSummaryOf(states.map(({ state }) => state)),
    items: states.map(({ login, state }) => ({
      id: login.id,
      label: login.label,
      state: state.state,
      status: syncLabelOf(state, now, locale),
    })),
    lastSync: lastSyncOf(logins.data),
  };
}
