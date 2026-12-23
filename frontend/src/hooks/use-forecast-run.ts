import { useQueryClient } from '@tanstack/react-query';
import { type RefObject, useEffect, useRef } from 'react';
import { reasonOf } from '@/lib/api-errors';
import { forecastQueryKey } from '@/lib/dashboard-reads';
import { expectForecastRun, useForecastModel, useNewestUpdateRequest } from '@/lib/forecast-model';
import { isSessionReason } from '@/lib/session';
import { showToast, type ToastContent } from '@/lib/toast';
import { useViewOptionsSaving } from '@/lib/view-options';

// Follows the runs of the forecast model to their end, on the Forecast page
// and the dashboard. It lives on the page, because the panel that asks for a
// run can close while the run goes. Leaving the page forgets who asked, so a
// run then ends without a toast.

const updated: ToastContent = { title: 'Forecast updated', tone: 'success' };
const notUpdated: ToastContent = { title: 'Forecast could not be updated', tone: 'failure' };

/**
 * Reads the forecast again when a run ends, whoever started it. A run asked for on this visit of the page also shows how
 * it ended as a toast. `trendAccounts` are the dashboard's: once a change of them is saved, a run follows. `enabled`
 * `false` follows nothing.
 */
export function useForecastRun(enabled: boolean, trendAccounts: readonly string[] | null): void {
  const queryClient = useQueryClient();
  const { data, isFetchedAfterMount } = useForecastModel(enabled);
  const request = useNewestUpdateRequest();
  // Requests made before this visit count as seen.
  const seen = useRef(request?.id ?? 0);
  const asked = useRef(false);
  const running = useRef(false);

  useEffect(() => {
    if (request !== undefined && request.id > seen.current && request.status !== 'pending') {
      seen.current = request.id;
      if (request.status === 'success') asked.current = true;
      else if (!isSessionReason(reasonOf(request.error))) showToast(notUpdated);
    }
    if (data === undefined) return;
    // The state kept from an earlier visit only tells whether a run was going, which can end while this page reads.
    if (!isFetchedAfterMount) {
      running.current = data.running;
      return;
    }
    // The request counts as a run from the start, so the page cannot miss the end of one it asked for.
    const ended = !data.running && (running.current || asked.current);
    running.current = data.running;
    if (!ended) return;
    // A model that was switched off meanwhile takes the request and does nothing.
    if (asked.current) showToast(data.failed || !data.enabled ? notUpdated : updated);
    asked.current = false;
    // The state lies under this root too. Its next read finds no run that ended, so it starts no other.
    void queryClient.invalidateQueries({ queryKey: forecastQueryKey });
  }, [request, data, isFetchedAfterMount, queryClient]);

  useRunAfterTrendChange(trendAccounts, running);
}

/**
 * Expects a run once a change of the dashboard's trend accounts is saved. A change that is taken back while its save waits
 * counts too, because the server saw it, and so does a save that was under way when the page opened, whose change the page
 * cannot tell. `running` is what the page last knew of the runs: the answer that ends a short run
 * can come before the page has shown that one goes.
 */
function useRunAfterTrendChange(trendAccounts: readonly string[] | null, running: RefObject<boolean>): void {
  const queryClient = useQueryClient();
  const saving = useViewOptionsSaving('dashboard');
  const accounts = trendAccounts?.join(',') ?? null;
  const saved = useRef(accounts);
  const changed = useRef(saving);

  useEffect(() => {
    if (accounts !== saved.current) changed.current = true;
    if (saving || !changed.current) return;
    saved.current = accounts;
    changed.current = false;
    running.current = true;
    expectForecastRun(queryClient);
  }, [saving, accounts, queryClient, running]);
}
