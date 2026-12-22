import type { GoalView } from './goal-reads';

function amountJson(amount: bigint | null): string | null {
  return amount === null ? null : amount.toString();
}

export function goalJson({ goal, account, progress, tags, rule }: GoalView) {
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
    rule,
  };
}
