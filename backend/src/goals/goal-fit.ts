import type { GoalKind } from './goal-kinds';

export interface TaggableGoal {
  readonly kind: GoalKind;
  readonly currency: string;
  readonly accountId: string | null;
  readonly archived: boolean;
}

export interface FittingBooking {
  readonly accountId: string;
  readonly currency: string;
}

/** Whether any booking can count towards the goal: an archived goal and one on a balance take none. */
export function takesBookings(goal: TaggableGoal): boolean {
  return !goal.archived && goal.kind !== 'balance';
}

export function goalTakes(goal: TaggableGoal, booking: FittingBooking): boolean {
  if (!takesBookings(goal) || goal.currency !== booking.currency) return false;
  return goal.kind === 'elsewhere' || goal.accountId === booking.accountId;
}
