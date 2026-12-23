import type { Goal, GoalBooking } from './goal-reads';

// What a goal's card says about its figures. The percentage is worked out in
// `bigint`; amounts, days and months are written by the caller's formatters.

/** What is saved in whole percent of the target, rounded down and never negative; `null` without a saved amount. */
export function savedPercent({ savedMinor, targetMinor }: Goal): number | null {
  if (savedMinor === null) return null;
  const saved = BigInt(savedMinor);
  return saved <= 0n ? 0 : Number((saved * 100n) / BigInt(targetMinor));
}

export interface GoalFormats {
  readonly amount: (minor: string) => string;
  readonly day: (day: string) => string;
  readonly month: (month: string) => string;
}

function toGo(goal: Goal, { amount }: GoalFormats): string[] {
  return goal.remainingMinor === null ? [] : [`${amount(goal.remainingMinor)} to go`];
}

function onTrackLines(goal: Goal, formats: GoalFormats): string[] {
  const { neededPerMonthMinor: needed, thisMonthMinor, targetDay } = goal;
  // Nothing is needed when last month ended at the target and money was taken out since.
  if (needed === null || needed === '0' || targetDay === null) return toGo(goal, formats);
  if (thisMonthMinor !== null && BigInt(thisMonthMinor) >= BigInt(needed))
    return [`This month's ${formats.amount(needed)} is saved`, `Due ${formats.day(targetDay)}`];
  return [`Save ${formats.amount(needed)} a month until ${formats.day(targetDay)}`];
}

function behindLines({ neededPerMonthMinor: needed, targetDay, shortfallMinor }: Goal, { amount, day }: GoalFormats): string[] {
  const save = needed === null || targetDay === null ? [] : [`Save ${amount(needed)} a month to make it by ${day(targetDay)}`];
  if (shortfallMinor === null) return save;
  return [
    ...save,
    shortfallMinor === '0' ? 'Your current pace still makes it' : `At your current pace you end ${amount(shortfallMinor)} short`,
  ];
}

/** The one or two lines that say how the goal stands and what to do next. */
export function goalLines(goal: Goal, formats: GoalFormats): string[] {
  switch (goal.status) {
    case 'unavailable':
      return [goal.account === null ? 'Its account is gone. Edit the goal to choose another.' : 'The account has no balance yet.'];
    case 'reached':
      return ['You reached it'];
    case 'overdue':
      return goal.remainingMinor === null || goal.targetDay === null
        ? []
        : [`${formats.amount(goal.remainingMinor)} still missing, due ${formats.day(goal.targetDay)}`];
    case 'behind':
      return behindLines(goal, formats);
    case 'onTrack':
      return onTrackLines(goal, formats);
    case 'open':
      return goal.reachMonth === null ? toGo(goal, formats) : [`At your current pace you reach it in ${formats.month(goal.reachMonth)}`];
  }
}

function basisOf({ kind, account }: Goal): string {
  if (kind === 'elsewhere') return 'Tagged payments';
  if (kind === 'account') return account === null ? 'Tagged bookings' : `Tagged bookings on ${account.displayName}`;
  return account === null ? 'Account balance' : `Balance of ${account.displayName}`;
}

/** The bookings tagged to the goal, by hand or automatically; `null` for a goal on a balance. */
export function tagCount({ tags }: Goal): number | null {
  return tags === null ? null : tags.user + tags.rule + tags.model;
}

/** What counts towards the goal and how many bookings are tagged to it. */
export function goalBasis(goal: Goal): string {
  const tagged = tagCount(goal);
  return tagged === null ? basisOf(goal) : `${basisOf(goal)} · ${tagged} tagged`;
}

/** A tagged booking's amount as it counts towards the goal: what leaves an account adds to money kept elsewhere. */
export function countedMinor(goal: Goal, { amountMinor }: GoalBooking): string {
  return goal.kind === 'elsewhere' ? (-BigInt(amountMinor)).toString() : amountMinor;
}
