import { isNearTypical, typicalAmount } from '../forecast/recurring-payments';
import { type KeyedBooking, paymentKey } from '../payments/payment-key';
import { goalTakes, type TaggableGoal, takesBookings } from './goal-fit';
import { knownPaymentGroups } from './payment-group';
import { earliestDay } from './saved-amounts';

export interface RuleGoal extends TaggableGoal {
  readonly id: string;
}

/** A booking the user tagged to a goal by hand. */
export interface HandTag extends KeyedBooking {
  readonly goalId: string;
  readonly day: string;
}

export interface RuleCandidate extends KeyedBooking {
  readonly id: string;
  readonly currency: string;
  readonly day: string;
}

export interface GoalRejection {
  readonly goalId: string;
  readonly bookingId: string;
}

export interface RuleTag {
  readonly bookingId: string;
  readonly goalId: string;
}

/** The payments of one group that a goal takes from their first hand-made tag on. */
export interface KnownPayment {
  readonly goal: RuleGoal;
  readonly group: string;
  readonly accountId: string;
  readonly firstDay: string;
  readonly typicalMinor: bigint;
}

/** The payments the goals recognise from their hand-made tags. */
export function knownPayments(goals: readonly RuleGoal[], handTagged: readonly HandTag[]): readonly KnownPayment[] {
  return goals.filter(takesBookings).flatMap((goal) =>
    [...knownPaymentGroups(handTagged.filter((tag) => tag.goalId === goal.id))].flatMap(([group, [first, ...others]]) => {
      if (first === undefined) return [];
      const firstDay = earliestDay(
        first.day,
        others.map(({ day }) => day),
      );
      const typicalMinor = typicalAmount([first, ...others].map(({ amountMinor }) => amountMinor));
      return [{ goal, group, accountId: first.accountId, firstDay, typicalMinor }];
    }),
  );
}

/** Every candidate with each goal that knows its payment and takes its currency, day and amount. */
export function goalMatches(known: readonly KnownPayment[], candidates: readonly RuleCandidate[]): readonly RuleTag[] {
  const byGroup = new Map<string, KnownPayment[]>();
  for (const payment of known) byGroup.set(payment.group, [...(byGroup.get(payment.group) ?? []), payment]);
  return candidates.flatMap((booking) =>
    (byGroup.get(paymentKey(booking) ?? '') ?? [])
      .filter(
        ({ goal, firstDay, typicalMinor }) =>
          goalTakes(goal, booking) && booking.day >= firstDay && isNearTypical(booking.amountMinor, typicalMinor),
      )
      .map(({ goal }) => ({ bookingId: booking.id, goalId: goal.id })),
  );
}

/** The matches of the bookings that exactly one goal is left for once the rejected ones are gone. */
export function ruleTags(matches: readonly RuleTag[], rejected: readonly GoalRejection[]): readonly RuleTag[] {
  const refused = new Set(rejected.map(({ goalId, bookingId }) => `${goalId}|${bookingId}`));
  const open = matches.filter(({ goalId, bookingId }) => !refused.has(`${goalId}|${bookingId}`));
  const goalsLeft = new Map<string, number>();
  for (const { bookingId } of open) goalsLeft.set(bookingId, (goalsLeft.get(bookingId) ?? 0) + 1);
  return open.filter(({ bookingId }) => goalsLeft.get(bookingId) === 1);
}
