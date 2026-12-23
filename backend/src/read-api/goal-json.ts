import type { GoalBooking } from '../storage/postgres-goal-reads';
import type { GoalView } from './goal-reads';

function amountJson(amount: bigint | null): string | null {
  return amount === null ? null : amount.toString();
}

export function goalJson({ goal, account, progress, tags, automatic }: GoalView) {
  return {
    id: goal.id,
    name: goal.name,
    kind: goal.kind,
    currency: goal.currency,
    targetMinor: goal.targetMinor.toString(),
    targetDay: goal.targetDay,
    startingMinor: goal.startingMinor.toString(),
    createdDay: goal.createdDay,
    archived: goal.archived,
    account,
    status: progress.status,
    savedMinor: amountJson(progress.savedMinor),
    remainingMinor: amountJson(progress.remainingMinor),
    thisMonthMinor: amountJson(progress.thisMonthMinor),
    neededPerMonthMinor: amountJson(progress.neededPerMonthMinor),
    paceMinor: amountJson(progress.paceMinor),
    shortfallMinor: amountJson(progress.shortfallMinor),
    reachMonth: progress.reachMonth,
    planMinor: amountJson(progress.planMinor),
    tags,
    automatic,
  };
}

export function goalBookingJson(booking: GoalBooking) {
  return {
    id: booking.id,
    account: { id: booking.accountId, displayName: booking.accountName },
    bookingDate: booking.bookingDate,
    valueDate: booking.valueDate,
    amountMinor: booking.amountMinor.toString(),
    currency: booking.currency,
    description: booking.description,
    categoryId: booking.categoryId,
    source: booking.source,
  };
}
