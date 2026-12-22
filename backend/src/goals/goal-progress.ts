import { addDays, lastDayOfPreviousMonth, monthEndsBefore, monthOf } from '../dates/calendar-month';
import { roundHalfAwayFromZero } from '../net-worth/decimal-product';
import type { GoalStatus } from './goal-kinds';
import { earliestDay, type SavedAmounts } from './saved-amounts';

const paceMonths = 3;
const maxMonthsAhead = 1200n;
const dayMillis = 86_400_000;

export interface GoalTerms {
  readonly targetMinor: bigint;
  readonly targetDay: string | null;
  readonly createdDay: string;
}

/** A goal's status and figures; a figure that does not apply is null. */
export interface GoalProgress {
  readonly status: GoalStatus;
  readonly savedMinor: bigint | null;
  readonly remainingMinor: bigint | null;
  readonly thisMonthMinor: bigint | null;
  readonly neededPerMonthMinor: bigint | null;
  readonly paceMinor: bigint | null;
  readonly shortfallMinor: bigint | null;
  readonly reachMonth: string | null;
  readonly planMinor: bigint | null;
}

const noFigures: GoalProgress = {
  status: 'unavailable',
  savedMinor: null,
  remainingMinor: null,
  thisMonthMinor: null,
  neededPerMonthMinor: null,
  paceMinor: null,
  shortfallMinor: null,
  reachMonth: null,
  planMinor: null,
};

function larger(left: bigint, right: bigint): bigint {
  return left > right ? left : right;
}

function smaller(left: bigint, right: bigint): bigint {
  return left < right ? left : right;
}

function dividedUp(value: bigint, divisor: bigint): bigint {
  return (value + divisor - 1n) / divisor;
}

function dividedDown(value: bigint, divisor: bigint): bigint {
  const quotient = value / divisor;
  return value < 0n && quotient * divisor !== value ? quotient - 1n : quotient;
}

function daysBetween(from: string, to: string): bigint {
  return BigInt((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / dayMillis);
}

function monthNumber(day: string): number {
  return Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
}

function monthLater(day: string, months: number): string {
  const month = monthNumber(day) + months;
  return `${Math.floor(month / 12)}-${String((month % 12) + 1).padStart(2, '0')}`;
}

/** The current month and every later one whose last day is on or before the target day. */
function monthsLeft(today: string, targetDay: string): bigint {
  const endsOnTarget = monthOf(addDays(targetDay, 1)) !== monthOf(targetDay);
  return BigInt(Math.max(1, monthNumber(targetDay) - monthNumber(today) + (endsOnTarget ? 1 : 0)));
}

/** The average change over those of the last three complete months whose start and end are known. */
function paceOf(saved: SavedAmounts, today: string): bigint | null {
  const ends = monthEndsBefore(today, paceMonths + 1);
  const changes = ends.slice(1).flatMap((end, index) => {
    if (saved.paceFrom !== null && monthOf(end) < saved.paceFrom) return [];
    const before = saved.at(ends[index] ?? end);
    const after = saved.at(end);
    return before === null || after === null ? [] : [after - before];
  });
  if (changes.length === 0) return null;
  const total = changes.reduce((sum, change) => sum + change, 0n);
  return roundHalfAwayFromZero(total, BigInt(changes.length));
}

/**
 * The planned amount at a month's end: a straight line by days to the target, from the day before the goal's creation or
 * the first known amount since. A line that comes down from above the target is capped at it, so a goal that still holds
 * its target is not behind. Null when the goal did not exist for that whole month or no amount is known by its end.
 */
function planAt(monthEnd: string, targetDay: string, goal: GoalTerms, saved: SavedAmounts): bigint | null {
  if (goal.createdDay > `${monthOf(monthEnd)}-01`) return null;
  const dayBefore = addDays(goal.createdDay, -1);
  const start = saved.knownFrom !== null && saved.knownFrom > dayBefore ? saved.knownFrom : dayBefore;
  const startMinor = saved.at(start);
  if (startMinor === null || start > monthEnd) return null;
  const line = startMinor + dividedDown((goal.targetMinor - startMinor) * daysBetween(start, monthEnd), daysBetween(start, targetDay));
  return smaller(line, goal.targetMinor);
}

function reachMonthOf(missingMinor: bigint, paceMinor: bigint | null, today: string): string | null {
  if (paceMinor === null || paceMinor <= 0n) return null;
  const months = dividedUp(larger(0n, missingMinor), paceMinor);
  return months > maxMonthsAhead ? null : monthLater(today, Number(months));
}

/** The goal's figures on `today`; `saved` is null when its account is gone or has no balance yet. */
export function goalProgress(goal: GoalTerms, saved: SavedAmounts | null, today: string): GoalProgress {
  if (saved === null) return noFigures;
  const { targetMinor, targetDay } = goal;
  const { nowMinor } = saved;
  const monthEnd = lastDayOfPreviousMonth(today);
  const monthEndMinor = saved.at(monthEnd);
  const baseMinor = monthEndMinor ?? nowMinor;
  const paceMinor = paceOf(saved, today);
  const known = {
    ...noFigures,
    savedMinor: nowMinor,
    remainingMinor: larger(0n, targetMinor - nowMinor),
    thisMonthMinor: nowMinor - baseMinor,
    paceMinor,
  };
  if (nowMinor >= targetMinor) return { ...known, status: 'reached' };
  const missingAtMonthEnd = targetMinor - larger(baseMinor + (paceMinor ?? 0n), nowMinor);
  if (targetDay === null) return { ...known, status: 'open', reachMonth: reachMonthOf(missingAtMonthEnd, paceMinor, today) };
  if (targetDay < today) return { ...known, status: 'overdue' };
  const months = monthsLeft(today, targetDay);
  const planMinor = monthEndMinor === null ? null : planAt(monthEnd, targetDay, goal, saved);
  const behind = planMinor !== null && baseMinor < planMinor;
  return {
    ...known,
    status: behind ? 'behind' : 'onTrack',
    neededPerMonthMinor: dividedUp(larger(0n, targetMinor - baseMinor), months),
    shortfallMinor: behind && paceMinor !== null ? larger(0n, missingAtMonthEnd - paceMinor * (months - 1n)) : null,
    planMinor,
  };
}

/** The first day the figures ask a balance for, over the goals created on `createdDays`. */
export function figuresSince(today: string, createdDays: readonly string[]): string {
  const [paceStart = today] = monthEndsBefore(today, paceMonths + 1);
  return earliestDay(
    paceStart,
    createdDays.map((day) => addDays(day, -1)),
  );
}
