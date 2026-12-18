// The day a planned event's list row shows: a yearly event's next day on or
// after today, as the forecast repeats it (29 February falls on 28 February
// in years without it, backend `forecast/planned-events.ts`), and a once
// event's own day, marked past when it lies before today.

export interface EventOccurrence {
  /** `YYYY-MM-DD`. */
  readonly day: string;
  /** A once event dated before today. */
  readonly past: boolean;
}

interface EventDates {
  /** The stored day, `YYYY-MM-DD`. */
  readonly day: string;
  readonly repeat: 'once' | 'yearly';
}

/** The occurrence of `event` to show on `today` (`YYYY-MM-DD`). */
export function shownOccurrence(event: EventDates, today: string): EventOccurrence {
  if (event.repeat === 'once') return { day: event.day, past: event.day < today };
  const monthDay = event.day.slice(5);
  const year = Math.max(yearOf(event.day), yearOf(today));
  const thisYear = dayInYear(year, monthDay);
  return { day: thisYear >= today ? thisYear : dayInYear(year + 1, monthDay), past: false };
}

function dayInYear(year: number, monthDay: string): string {
  const text = String(year).padStart(4, '0');
  return monthDay === '02-29' && !isLeapYear(year) ? `${text}-02-28` : `${text}-${monthDay}`;
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function yearOf(day: string): number {
  return Number(day.slice(0, 4));
}
