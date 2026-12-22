import type { GoalChange } from './goal-input';
import { canTarget } from './goal-input';
import type { GoalKind } from './goal-kinds';

export interface ChangedGoal {
  readonly kind: GoalKind;
  readonly currency: string;
  readonly targetDay: string | null;
  /** The bank account the goal counts on while the user owns it; null when it is gone or the goal has none. */
  readonly ownedAccountId: string | null;
}

export interface ChosenAccount {
  readonly source: 'bank' | 'manual';
  readonly id: string;
  readonly currency: string;
}

export type GoalChangeRefusal = 'invalidRequest' | 'dayInvalid' | 'notFound' | 'currencyInvalid';

/** Tags belong to an account, so a goal on tagged bookings takes another one only once its own is gone. */
function accountRefusal(goal: ChangedGoal, account: ChosenAccount): GoalChangeRefusal | undefined {
  if (goal.kind === 'elsewhere') return 'invalidRequest';
  if (goal.kind === 'account') {
    if (account.source === 'manual') return 'notFound';
    if (goal.ownedAccountId !== null && goal.ownedAccountId !== account.id) return 'invalidRequest';
  }
  return account.currency === goal.currency ? undefined : 'currencyInvalid';
}

/** Why the goal cannot take the change; `account` is the owned account that the change names. */
export function goalChangeRefusal(
  goal: ChangedGoal,
  change: GoalChange,
  account: ChosenAccount | undefined,
  today: string,
): GoalChangeRefusal | undefined {
  if (goal.kind === 'balance' && change.startingMinor !== undefined) return 'invalidRequest';
  if (change.targetDay !== undefined && !canTarget(change.targetDay, today, goal.targetDay)) return 'dayInvalid';
  return account === undefined ? undefined : accountRefusal(goal, account);
}
