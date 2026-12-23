import { type LabelledExample, questionOf } from '../payments/booking-question';
import { type PayeeBooking, payeeKey, payeeName } from '../payments/payment-key';
import { neededPayees } from './sorting-kinds';

const neededCategories = 2;

/** Time and memory of the model grow with the examples; more of them did not make it more accurate. */
const maxExamples = 500;

/** A booking that the user put into a category by hand. */
export interface SortedBooking extends PayeeBooking {
  readonly id: string;
  readonly day: string;
  readonly categoryId: string;
}

/** One category of one payee. The weights of a payee's examples add up to 1. */
export type PayeeExample = LabelledExample;

export interface SortedPayees {
  /** All payees, also those that the model does not learn from. */
  readonly count: number;
  readonly mayTrain: boolean;
  /** The category of a payee whose bookings all have the same one. */
  readonly categoryOf: (payee: string) => string | undefined;
  readonly examples: readonly PayeeExample[];
}

interface Bookings {
  count: number;
  newest: SortedBooking;
}

interface Payee extends Bookings {
  readonly key: string;
  readonly categories: Map<string, Bookings>;
}

function byCodeUnits(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** Below zero when the left booking is the older one; of one day, the lower ID is older. */
function byAge(left: SortedBooking, right: SortedBooking): number {
  return byCodeUnits(left.day, right.day) || byCodeUnits(left.id, right.id);
}

function counted(bookings: Bookings, booking: SortedBooking): void {
  bookings.count += 1;
  if (byAge(bookings.newest, booking) < 0) bookings.newest = booking;
}

function payeesOf(bookings: readonly SortedBooking[]): ReadonlyMap<string, Payee> {
  const payees = new Map<string, Payee>();
  for (const booking of bookings) {
    const key = payeeKey(booking);
    if (key === undefined) continue;
    const payee = payees.get(key);
    if (payee === undefined) {
      payees.set(key, { key, count: 1, newest: booking, categories: new Map([[booking.categoryId, { count: 1, newest: booking }]]) });
      continue;
    }
    counted(payee, booking);
    const category = payee.categories.get(booking.categoryId);
    if (category === undefined) payee.categories.set(booking.categoryId, { count: 1, newest: booking });
    else counted(category, booking);
  }
  return payees;
}

/** The newest payees whose examples fit together. A payee is taken with all its categories, so that its weights stay whole. */
function trainedPayees(payees: ReadonlyMap<string, Payee>): readonly Payee[] {
  const newestFirst = [...payees.values()].sort((left, right) => byAge(right.newest, left.newest));
  let examples = 0;
  const tooMany = newestFirst.findIndex(({ categories }) => {
    examples += categories.size;
    return examples > maxExamples;
  });
  return tooMany === -1 ? newestFirst : newestFirst.slice(0, tooMany);
}

function examplesOf(payees: readonly Payee[]): PayeeExample[] {
  return [...payees]
    .sort((left, right) => byCodeUnits(left.key, right.key))
    .flatMap(({ newest, count, categories }) =>
      [...categories]
        .sort(([left], [right]) => byCodeUnits(left, right))
        .map(([label, category]) => ({ ...questionOf(category.newest), payee: payeeName(newest), label, weight: category.count / count })),
    );
}

/** What the user's hand-made categories say about payees, whatever order the bookings come in. */
export function sortedPayees(bookings: readonly SortedBooking[]): SortedPayees {
  const payees = payeesOf(bookings);
  const trained = trainedPayees(payees);
  const examples = examplesOf(trained);
  return {
    count: payees.size,
    mayTrain: trained.length >= neededPayees && new Set(examples.map(({ label }) => label)).size >= neededCategories,
    categoryOf: (key) => {
      const [only, ...others] = payees.get(key)?.categories.keys() ?? [];
      return others.length === 0 ? only : undefined;
    },
    examples,
  };
}
