import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useBankLogins } from '@/lib/bank-logins';
import { spendingQueryKey } from '@/lib/category-reads';
import { dashboardQueryRoots } from '@/lib/dashboard-reads';

/**
 * Reads the dashboard's figures and the spending again when a bank run ends: a login whose
 * `run` was set in the previous bank-login list and is `null` in this one. The
 * list polls while a run goes (`useBankLogins`), so no other polling is needed.
 */
export function useRefreshAfterRuns(): void {
  const queryClient = useQueryClient();
  const logins = useBankLogins().data;
  const running = useRef<ReadonlySet<string> | null>(null);

  useEffect(() => {
    if (logins === undefined) return;
    const before = running.current;
    running.current = new Set(logins.filter(({ run }) => run !== null).map(({ id }) => id));
    if (before === null) return;
    const ended = logins.some(({ id, run }) => run === null && before.has(id));
    if (!ended) return;
    for (const queryKey of [...dashboardQueryRoots, spendingQueryKey]) void queryClient.invalidateQueries({ queryKey });
  }, [logins, queryClient]);
}
