import { addDays, monthOf } from '../dates/calendar-month';
import { appendToGroup } from './append-to-group';
import { compareDayEntries } from './day-entry-order';
import type { DayEntry, DayEntryKind, HistoryBooking, PlannedEvent } from './forecast-types';
import { monthEnd } from './history-months';
import { expandEvents } from './planned-events';
import type { RecurringChoice } from './recurring-choices';
import { detectionSince, isMonthly, recurringRuns } from './recurring-payments';

/** How many months after its own a run may still gain the bookings that make a booking recurring. */
const laterMonths = 2;

export interface BookedMonth {
  readonly month: string;
  readonly today: string;
  readonly currency: string;
  /** The cash accounts' bookings in the forecast currency, from `detectionSince` of the month or earlier. */
  readonly bookings: readonly HistoryBooking[];
  readonly events: readonly PlannedEvent[];
  /** The user's choices by payment ID. */
  readonly choices: ReadonlyMap<string, RecurringChoice>;
}

/** The month's entries up to today, by day: every booking with its kind, and the planned events of those days. */
export function bookedEntries({
  month,
  today,
  currency,
  bookings,
  events,
  choices,
}: BookedMonth): ReadonlyMap<string, readonly DayEntry[]> {
  const lastDay = earlier(monthEnd(month), today);
  const kinds = recurringKinds({ month, today, bookings, choices });
  const booked = bookings
    .filter((booking) => monthOf(booking.bookingDate) === month && booking.bookingDate <= lastDay)
    .map(
      (booking): DayEntry => ({
        day: booking.bookingDate,
        kind: kinds.get(booking.id) ?? 'other',
        name: booking.counterparty ?? booking.description ?? '',
        amountMinor: booking.amountMinor,
        accountId: booking.accountId,
        sourceId: booking.id,
      }),
    );
  const planned = expandEvents(events, addDays(`${month}-01`, -1), lastDay, currency);
  const byDay = new Map<string, DayEntry[]>();
  for (const entry of [...booked, ...planned].sort(compareDayEntries)) appendToGroup(byDay, entry.day, entry);
  return byDay;
}

/**
 * The kind of each booking that belongs to a run detected at the end of the month, at the end of one of the next two
 * months or today, by booking ID: a transfer when any such run is one, because a payee can be put into Transfer after
 * the month, else the kind of the first. Each detection reads the bookings the forecast of its day would read.
 */
function recurringKinds({
  month,
  today,
  bookings,
  choices,
}: Pick<BookedMonth, 'month' | 'today' | 'bookings' | 'choices'>): ReadonlyMap<string, DayEntryKind> {
  const kinds = new Map<string, DayEntryKind>();
  for (const day of detectionDays(month, today)) {
    const since = detectionSince(day);
    const read = bookings.filter((booking) => booking.bookingDate >= since);
    for (const { entry, bookings: members } of recurringRuns(read, day, choices)) {
      if (!isMonthly(entry)) continue;
      for (const { id } of members) if (!kinds.has(id) || entry.kind === 'transfer') kinds.set(id, entry.kind);
    }
  }
  return kinds;
}

/** The ends of the month and of the next two, none after today, then today; each day once. */
function detectionDays(month: string, today: string): ReadonlySet<string> {
  const days = new Set<string>();
  let end = monthEnd(month);
  for (let index = 0; index <= laterMonths; index += 1) {
    days.add(earlier(end, today));
    end = monthEnd(monthOf(addDays(end, 1)));
  }
  return days.add(today);
}

function earlier(left: string, right: string): string {
  return left < right ? left : right;
}
