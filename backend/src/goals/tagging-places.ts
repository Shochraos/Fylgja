import { type KeyedBooking, payeeKey } from '../payments/payment-key';
import { goalTakes } from './goal-fit';
import type { HandTag, RuleCandidate, RuleGoal } from './goal-rule';
import { earliestDay } from './saved-amounts';

const neededTags = 2;

/** A goal whose bookings the user has shown often enough for the model to tag more. */
export interface ReadyGoal {
  readonly goal: RuleGoal;
  /** The day of the first booking that the user tagged to the goal. */
  readonly firstDay: string;
  readonly places: ReadonlySet<string>;
}

/** The account of a booking and the direction of its money. */
function placeOf({ accountId, amountMinor }: KeyedBooking): string {
  return `${accountId}|${amountMinor > 0n ? '+' : '-'}`;
}

/** The places in which the user tagged two bookings or more, without those that show no payee or no amount. The other side of a transfer to an own account is another place. */
export function taggingPlaces(userTagged: readonly KeyedBooking[]): ReadonlySet<string> {
  const counts = new Map<string, number>();
  for (const booking of userTagged) {
    if (payeeKey(booking) === undefined) continue;
    const place = placeOf(booking);
    counts.set(place, (counts.get(place) ?? 0) + 1);
  }
  return new Set([...counts].filter(([, count]) => count >= neededTags).map(([place]) => place));
}

/** Those of the goals, all of which take bookings, that the user has tagged enough for. */
export function readyGoals(goals: readonly RuleGoal[], handTagged: readonly HandTag[]): readonly ReadyGoal[] {
  return goals.flatMap((goal) => {
    const own = handTagged.filter(({ goalId }) => goalId === goal.id);
    const places = taggingPlaces(own);
    const [first, ...others] = own.map(({ day }) => day);
    return first === undefined || places.size === 0 ? [] : [{ goal, firstDay: earliestDay(first, others), places }];
  });
}

export function mayTag({ goal, firstDay, places }: ReadyGoal, booking: RuleCandidate): boolean {
  // Reading the payee takes the longest, so it comes last.
  return booking.day >= firstDay && places.has(placeOf(booking)) && goalTakes(goal, booking) && payeeKey(booking) !== undefined;
}
