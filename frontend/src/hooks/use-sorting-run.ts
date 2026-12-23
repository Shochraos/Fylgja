import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { reasonOf } from '@/lib/api-errors';
import { type CategorySorting, type RunRequest, useCategorySorting, useNewestRunRequest } from '@/lib/category-sorting';
import { movedQueryRoots } from '@/lib/category-writes';
import { useLocale } from '@/lib/locale';
import { isSessionReason } from '@/lib/session';
import { showToast, type ToastContent } from '@/lib/toast';

// Follows the sorting runs to their end, on the Categories page and the
// dashboard. It lives on the page, because the panel that asks for a run can
// close while the run goes. Leaving the page forgets who asked, so a run then
// ends without a toast.

const notSorted: ToastContent = { title: 'Bookings could not be sorted', tone: 'failure' };

/** What the state after a run tells about it. Without a newly stored run, the figures belong to an older one. */
function resultOf({ failed, ranAt, set, suggested }: CategorySorting, ranAtBefore: string | null, locale: string): ToastContent {
  if (failed || ranAt === ranAtBefore) return notSorted;
  if (set === 0 && suggested === 0) return { title: 'Nothing to sort', tone: 'success' };
  const count = new Intl.NumberFormat(locale);
  return { title: `${count.format(set)} sorted, ${count.format(suggested)} suggested`, tone: 'success' };
}

/**
 * Reads what a run changes again when one ends, whoever started it and also when no read saw it going. A run asked for on
 * this visit of the page also shows its result as a toast. `enabled` `false` follows nothing.
 */
export function useSortingRun(enabled: boolean): void {
  const queryClient = useQueryClient();
  const locale = useLocale();
  const { data, isFetchedAfterMount } = useCategorySorting(enabled);
  const request = useNewestRunRequest();
  // Requests made before this visit count as seen.
  const seen = useRef(request?.id ?? 0);
  const asked = useRef<RunRequest | null>(null);
  const running = useRef(false);
  // `undefined` until this visit has read the state: the page reads everything else at the same time.
  const ranAt = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (request !== undefined && request.id > seen.current && request.status !== 'pending') {
      seen.current = request.id;
      if (request.status === 'success') asked.current = request;
      else if (!isSessionReason(reasonOf(request.error))) showToast(notSorted);
    }
    if (data === undefined) return;
    // A visit starts with its first own read. The state kept from an earlier one only tells whether a run was going, which
    // can end while this page reads.
    if (!isFetchedAfterMount) {
      running.current = data.running;
      return;
    }
    // The request counts as a run from the start, so the page cannot miss the end of one it asked for.
    const ended = !data.running && (running.current || asked.current !== null);
    const stored = ranAt.current !== undefined && data.ranAt !== ranAt.current;
    running.current = data.running;
    ranAt.current = data.ranAt;
    if (ended && asked.current !== null) {
      showToast(resultOf(data, asked.current.ranAt, locale));
      asked.current = null;
    }
    if (ended || stored) for (const queryKey of movedQueryRoots) void queryClient.invalidateQueries({ queryKey });
  }, [request, data, isFetchedAfterMount, locale, queryClient]);
}
