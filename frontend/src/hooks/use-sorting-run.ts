import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { reasonOf } from '@/lib/api-errors';
import { type CategorySorting, useCategorySorting, useNewestRunRequest } from '@/lib/category-sorting';
import { movedQueryRoots } from '@/lib/category-writes';
import { useLocale } from '@/lib/locale';
import { isSessionReason } from '@/lib/session';
import { showToast, type ToastContent } from '@/lib/toast';

// Follows the sorting runs to their end, on the Categories page and the
// dashboard. It lives on the page, because the panel that asks for a run can
// close while the run goes. Leaving the page forgets who asked, so a run then
// ends without a toast.

const notSorted: ToastContent = { title: 'Bookings could not be sorted', tone: 'failure' };

function resultOf({ failed, set, suggested }: CategorySorting, locale: string): ToastContent {
  if (failed) return notSorted;
  if (set === 0 && suggested === 0) return { title: 'Nothing to sort', tone: 'success' };
  const count = new Intl.NumberFormat(locale);
  return { title: `${count.format(set)} sorted, ${count.format(suggested)} suggested`, tone: 'success' };
}

/**
 * Reads what a run changes again when one ends, whoever started it. A run asked for on this visit of the page also shows
 * its result as a toast. `enabled` `false` follows nothing.
 */
export function useSortingRun(enabled: boolean): void {
  const queryClient = useQueryClient();
  const locale = useLocale();
  const { data } = useCategorySorting(enabled);
  const request = useNewestRunRequest();
  // Requests made before this visit count as seen.
  const seen = useRef(request?.id ?? 0);
  const asked = useRef(false);
  const running = useRef(false);

  useEffect(() => {
    if (request !== undefined && request.id > seen.current && request.status !== 'pending') {
      seen.current = request.id;
      if (request.status === 'success') asked.current = true;
      else if (!isSessionReason(reasonOf(request.error))) showToast(notSorted);
    }
    if (data === undefined) return;
    // The page can miss a short run, but not the end of one it asked for: that request counts as a run from the start.
    const ended = !data.running && (running.current || asked.current);
    running.current = data.running;
    if (!ended) return;
    if (asked.current) showToast(resultOf(data, locale));
    asked.current = false;
    for (const queryKey of movedQueryRoots) void queryClient.invalidateQueries({ queryKey });
  }, [request, data, locale, queryClient]);
}
