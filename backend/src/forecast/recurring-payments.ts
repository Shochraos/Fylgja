import { createHash } from 'node:crypto';
import { addDays, daysOfMonth, monthOf, monthRange, previousMonth } from '../dates/calendar-month';
import { paymentKey } from '../payments/payment-key';
import { appendToGroup } from './append-to-group';
import type { HistoryBooking, RecurringEntry, ScheduledEntry } from './forecast-types';
import type { RecurringChoice } from './recurring-choices';

const minimumRunMonths = 3;
const maxDayDistance = 7;
const lateGraceDays = 3;
const historyMonthsBack = 13;

type Choices = ReadonlyMap<string, RecurringChoice>;

/** A monthly entry with the bookings that make it one, newest first. */
export interface RecurringRun {
  readonly entry: RecurringEntry;
  readonly bookings: readonly HistoryBooking[];
}

/** The first day of the bookings that a detection on `day` reads: the first of the month 13 months before the day's month. */
export function detectionSince(day: string): string {
  let month = monthOf(day);
  for (let index = 0; index < historyMonthsBack; index += 1) month = previousMonth(month);
  return `${month}-01`;
}

/** The id of the payments a booking belongs with; none when it has no payment key. */
function groupId(booking: HistoryBooking): string | undefined {
  const key = paymentKey(booking);
  return key === undefined ? undefined : createHash('sha256').update(key).digest('hex').slice(0, 16);
}

/** The monthly entries on `today` (R5), with the dismissed ones, which `isMonthly` tells apart. */
export function detectRecurring(bookings: readonly HistoryBooking[], today: string, choices: Choices): readonly RecurringEntry[] {
  return recurringRuns(bookings, today, choices)
    .map((run) => run.entry)
    .sort(compareRecurring);
}

/** Whether the forecast expects the entry every month: it does unless the user dismissed it. */
export function isMonthly({ choice }: Pick<RecurringEntry, 'choice'>): boolean {
  return choice !== 'dismissed';
}

/**
 * The groups that are detected on `today`, and those of the user's choices that are still going then (R5). A chosen one
 * keeps its place in the list whatever becomes of its amounts, days and single occurrences.
 */
export function recurringRuns(bookings: readonly HistoryBooking[], today: string, choices: Choices): readonly RecurringRun[] {
  const groups = new Map<string, HistoryBooking[]>();
  for (const booking of bookings) {
    const id = groupId(booking);
    if (id === undefined || booking.bookingDate > today) continue;
    appendToGroup(groups, id, booking);
  }
  const current = monthOf(today);
  const runs: RecurringRun[] = [];
  for (const [id, group] of groups) {
    const choice = choices.get(id) ?? null;
    const run = detectedRun(group, current) ?? (choice === null ? undefined : chosenRun(group, current));
    const latest = run?.[0];
    if (!run || !latest) continue;
    const entry: RecurringEntry = {
      id,
      accountId: latest.accountId,
      kind: run.some((booking) => booking.transfer) ? 'transfer' : latest.amountMinor > 0n ? 'income' : 'payment',
      name: latest.counterparty ?? latest.description ?? '',
      amountMinor: latest.amountMinor,
      dayOfMonth: lowerMedian(run.slice(0, minimumRunMonths).map(dayOfMonth), (left, right) => left - right),
      newestMonth: monthOf(latest.bookingDate),
      choice,
    };
    runs.push({ entry, bookings: run });
  }
  return runs;
}

/** The group's newest run of single monthly occurrences when it is long, similar and has one in the current or last month. */
function detectedRun(group: readonly HistoryBooking[], current: string): readonly HistoryBooking[] | undefined {
  const run = newestRun(group);
  if (run.length < minimumRunMonths || !similar(run)) return undefined;
  return hasBookingSince(run, previousMonth(current)) ? run : undefined;
}

/** All of the group's bookings, newest first, unless the current month and the last two complete ones hold none. */
function chosenRun(group: readonly HistoryBooking[], current: string): readonly HistoryBooking[] | undefined {
  const newestFirst = [...group].sort((left, right) => compareText(right.bookingDate, left.bookingDate) || compareText(right.id, left.id));
  return hasBookingSince(newestFirst, previousMonth(previousMonth(current))) ? newestFirst : undefined;
}

function hasBookingSince([newest]: readonly HistoryBooking[], month: string): boolean {
  return newest !== undefined && monthOf(newest.bookingDate) >= month;
}

/** The group's occurrences in its newest run of consecutive months with exactly one occurrence each, newest first. */
function newestRun(group: readonly HistoryBooking[]): readonly HistoryBooking[] {
  const byMonth = new Map<string, HistoryBooking[]>();
  for (const booking of group) appendToGroup(byMonth, monthOf(booking.bookingDate), booking);
  const newest = [...byMonth.keys()].sort().at(-1);
  const run: HistoryBooking[] = [];
  for (let month = newest; month !== undefined; month = previousMonth(month)) {
    const occurrences = byMonth.get(month);
    if (occurrences?.length !== 1 || !occurrences[0]) break;
    run.push(occurrences[0]);
  }
  return run;
}

/** The amount that stands for payments of one kind, all of one sign. */
export function typicalAmount(amounts: readonly bigint[]): bigint {
  return lowerMedian(amounts, (left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

/** Whether an amount lies within 20 % of the typical one, or within 100 minor units of it. */
export function isNearTypical(amountMinor: bigint, typicalMinor: bigint): boolean {
  const magnitude = typicalMinor < 0n ? -typicalMinor : typicalMinor;
  const tolerance = magnitude / 5n > 100n ? magnitude / 5n : 100n;
  const distance = amountMinor - typicalMinor;
  return (distance < 0n ? -distance : distance) <= tolerance;
}

function similar(run: readonly HistoryBooking[]): boolean {
  const typical = typicalAmount(run.map((booking) => booking.amountMinor));
  const amountsClose = run.every((booking) => isNearTypical(booking.amountMinor, typical));
  const days = run.map(dayOfMonth);
  return amountsClose && days.every((left) => days.every((right) => dayDistance(left, right) <= maxDayDistance));
}

/** Days of month apart, measured round the month end: the 31st and the 1st are 1 apart. */
function dayDistance(left: number, right: number): number {
  const apart = Math.abs(left - right);
  return Math.min(apart, 31 - apart);
}

function dayOfMonth(booking: HistoryBooking): number {
  return Number(booking.bookingDate.slice(8, 10));
}

function lowerMedian<T>(values: readonly T[], compare: (left: T, right: T) => number): T {
  const sorted = [...values].sort(compare);
  const median = sorted[Math.floor((sorted.length - 1) / 2)];
  if (median === undefined) throw new RangeError('median of no values');
  return median;
}

/** The detected entries' days from today's month through `lastDay`, with the current month's booked and late rules (R5, B9). */
export function scheduleRecurring(
  entries: readonly RecurringEntry[],
  bookings: readonly HistoryBooking[],
  anchor: string,
  today: string,
  lastDay: string,
): readonly ScheduledEntry[] {
  const current = monthOf(today);
  const booked = new Set(
    bookings.filter((booking) => monthOf(booking.bookingDate) === current && booking.bookingDate <= today).map(groupId),
  );
  const scheduled: ScheduledEntry[] = [];
  for (const entry of entries) {
    for (const month of monthRange(current, monthOf(lastDay))) {
      const day = month === current ? currentMonthDay(entry, booked, anchor, today) : expectedDay(month, entry.dayOfMonth);
      if (day !== undefined && day > today && day <= lastDay) {
        scheduled.push({
          day,
          kind: entry.kind,
          name: entry.name,
          amountMinor: entry.amountMinor,
          accountId: entry.accountId,
          sourceId: entry.id,
        });
      }
    }
  }
  return scheduled.sort((left, right) => compareText(left.day, right.day));
}

function currentMonthDay(
  entry: RecurringEntry,
  booked: ReadonlySet<string | undefined>,
  anchor: string,
  today: string,
): string | undefined {
  if (booked.has(entry.id)) return undefined;
  const day = expectedDay(monthOf(today), entry.dayOfMonth);
  if (day > today) return day;
  return day >= addDays(anchor, -lateGraceDays) ? addDays(today, 1) : undefined;
}

function expectedDay(month: string, day: number): string {
  const days = daysOfMonth(month);
  return days[Math.min(day, days.length) - 1] ?? `${month}-01`;
}

function compareRecurring(left: RecurringEntry, right: RecurringEntry): number {
  return (
    compareText(left.accountId, right.accountId) ||
    left.dayOfMonth - right.dayOfMonth ||
    compareText(left.name, right.name) ||
    compareText(left.id, right.id)
  );
}

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}
