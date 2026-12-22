import type { SortedBooking } from '../../src/categories/sorted-payees';
import { monthOf } from '../../src/dates/calendar-month';
import type { CategoryModel } from '../../src/ml/category-model';
import { sortingOutcome } from '../../src/sync-jobs/sorting-outcome';
import type { CategoryHistory } from './category-history';

export interface Sorted {
  readonly count: number;
  readonly right: number;
}

export interface CategoryCheck {
  /** The bookings of every month but the first. */
  readonly total: number;
  /** Whether any month had enough sorted payees before it and a booking left to ask about. */
  readonly modelAsked: boolean;
  readonly payee: Sorted;
  readonly model: Sorted;
  readonly suggested: Sorted;
}

function newestFirst(left: SortedBooking, right: SortedBooking): number {
  if (left.day !== right.day) return left.day < right.day ? 1 : -1;
  if (left.id === right.id) return 0;
  return left.id < right.id ? 1 : -1;
}

function byMonth(sorted: readonly SortedBooking[]): readonly (readonly SortedBooking[])[] {
  const months = new Map<string, SortedBooking[]>();
  for (const booking of [...sorted].sort(newestFirst)) {
    const month = monthOf(booking.day);
    const bookings = months.get(month);
    if (bookings === undefined) months.set(month, [booking]);
    else bookings.push(booking);
  }
  return [...months.values()].reverse();
}

/**
 * Sorts each month as if its bookings were new and only the months before it were sorted, and compares the result with the
 * user's own choice. The model is asked at most once per month.
 */
export async function categoryCheck({ sorted, transferId }: CategoryHistory, model: CategoryModel): Promise<CategoryCheck | 'unavailable'> {
  const [first = [], ...months] = byMonth(sorted);
  const known = [...first];
  const counts = { payee: { count: 0, right: 0 }, model: { count: 0, right: 0 }, suggested: { count: 0, right: 0 } };
  let total = 0;
  let modelAsked = false;
  for (const month of months) {
    const chosen = new Map(month.map(({ id, categoryId }) => [id, categoryId]));
    const open = month.map((booking) => ({ ...booking, maySet: true }));
    const outcome = await sortingOutcome({ sorted: known, open, transferId }, model, new AbortController().signal);
    if (outcome.model === 'unavailable') return 'unavailable';
    if (outcome.model !== null && outcome.model !== 'notEnough') modelAsked = true;
    const { set, suggested } = outcome.decisions;
    for (const { bookingId, categoryId, source } of [...set, ...suggested.map((row) => ({ ...row, source: 'suggested' as const }))]) {
      counts[source].count += 1;
      if (chosen.get(bookingId) === categoryId) counts[source].right += 1;
    }
    total += month.length;
    for (const booking of month) known.push(booking);
  }
  return { total, modelAsked, ...counts };
}
