import type { SortedBooking } from '../../src/categories/sorted-payees';
import { monthOf } from '../../src/dates/calendar-month';
import type { CategoryModel } from '../../src/ml/category-model';
import { payeeKey } from '../../src/payments/payment-key';
import { sortingOutcome } from '../../src/sync-jobs/sorting-outcome';
import type { CategoryHistory } from './category-history';

export interface Sorted {
  readonly count: number;
  readonly right: number;
  /** The different payees among these bookings. Another booking of the same one shows nothing new. */
  readonly payees: number;
}

export interface CategoryCheck {
  /** The bookings of every month but the first. */
  readonly total: number;
  /** The different payees that the model was asked about. A month asks it only after enough sorted payees and about unknown ones. */
  readonly askedPayees: number;
  readonly payee: Sorted;
  readonly model: Sorted;
  readonly suggested: Sorted;
}

interface Decided {
  readonly payee: string | undefined;
  readonly right: boolean;
}

function sortedFrom(decided: readonly Decided[]): Sorted {
  return {
    count: decided.length,
    right: decided.filter(({ right }) => right).length,
    payees: new Set(decided.map(({ payee }) => payee)).size,
  };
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
  const payees = new Map(sorted.map((booking) => [booking.id, payeeKey(booking)]));
  const decided: Record<'payee' | 'model' | 'suggested', Decided[]> = { payee: [], model: [], suggested: [] };
  const asked = new Set<string | undefined>();
  const recordingModel: CategoryModel = {
    ask: (examples, questions, signal) => {
      for (const { id } of questions) asked.add(payees.get(id));
      return model.ask(examples, questions, signal);
    },
  };
  let total = 0;
  for (const month of months) {
    const chosen = new Map(month.map(({ id, categoryId }) => [id, categoryId]));
    const open = month.map((booking) => ({ ...booking, maySet: true }));
    const outcome = await sortingOutcome({ sorted: known, open, transferId }, recordingModel, new AbortController().signal);
    if (outcome.model === 'unavailable') return 'unavailable';
    const { set, suggested } = outcome.decisions;
    for (const { bookingId, categoryId, source } of [...set, ...suggested.map((row) => ({ ...row, source: 'suggested' as const }))]) {
      decided[source].push({ payee: payees.get(bookingId), right: chosen.get(bookingId) === categoryId });
    }
    total += month.length;
    for (const booking of month) known.push(booking);
  }
  return {
    total,
    askedPayees: asked.size,
    payee: sortedFrom(decided.payee),
    model: sortedFrom(decided.model),
    suggested: sortedFrom(decided.suggested),
  };
}
