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

export interface RuleInput {
  readonly goals: readonly RuleGoal[];
  readonly handTagged: readonly HandTag[];
  readonly rejected: readonly GoalRejection[];
  readonly candidates: readonly RuleCandidate[];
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

/** The untagged candidates that exactly one goal takes, each with that goal. */
export function ruleTags({ goals, handTagged, rejected, candidates }: RuleInput): readonly RuleTag[] {
  const known = new Map<string, KnownPayment[]>();
  for (const payment of knownPayments(goals, handTagged)) known.set(payment.group, [...(known.get(payment.group) ?? []), payment]);
  const refused = new Set(rejected.map(({ goalId, bookingId }) => `${goalId}|${bookingId}`));
  return candidates.flatMap((booking) => {
    const matches = (known.get(paymentKey(booking) ?? '') ?? []).filter(
      ({ goal, firstDay, typicalMinor }) =>
        goalTakes(goal, booking) &&
        booking.day >= firstDay &&
        isNearTypical(booking.amountMinor, typicalMinor) &&
        !refused.has(`${goal.id}|${booking.id}`),
    );
    const [only] = matches;
    return only === undefined || matches.length > 1 ? [] : [{ bookingId: booking.id, goalId: only.goal.id }];
  });
}
