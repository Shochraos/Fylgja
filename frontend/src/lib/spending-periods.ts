// The spending charts' periods in Berlin days (`YYYY-MM-DD`, `todayInBerlin`).
// Every read asks for the period's natural end (the last day of the month or
// year); the label and the comparison end at today (spec, period table;
// ruling 20). The server counts every pending entry on today, whatever its date.

export type PeriodChoice =
  | { readonly kind: 'month'; readonly month: string }
  | { readonly kind: 'last3' }
  | { readonly kind: 'year' }
  | { readonly kind: 'custom'; readonly from: string; readonly to: string };

/** Both days included. */
export interface DayRange {
  readonly from: string;
  readonly to: string;
}

export interface PeriodRange extends DayRange {
  /** The last day the headline names: today for a period that is still running. */
  readonly labelTo: string;
  /** What Ranking compares with. */
  readonly comparison: DayRange;
}

/** `YYYY-MM` months, both included. */
export interface MonthRange {
  readonly from: string;
  readonly to: string;
}

/** The longest period the spending and transactions reads accept. */
export const maxPeriodDays = 366;

const dayLength = 86_400_000;

interface Day {
  readonly year: number;
  /** 1 to 12. */
  readonly month: number;
  readonly day: number;
}

function parse(value: string): Day {
  return { year: Number(value.slice(0, 4)), month: Number(value.slice(5, 7)), day: Number(value.slice(8, 10)) };
}

const two = (value: number) => String(value).padStart(2, '0');

function format({ year, month, day }: Day): string {
  return `${String(year).padStart(4, '0')}-${two(month)}-${two(day)}`;
}

function lastDayOf(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** The month `count` months after `year`-`month` (negative goes back). */
function shiftMonth(year: number, month: number, count: number): { readonly year: number; readonly month: number } {
  const index = year * 12 + (month - 1) + count;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

/** The same day `count` months later or earlier, clamped to that month's last day (31 Mar → 28 Feb). */
function shiftDay(value: string, count: number): string {
  const { year, month, day } = parse(value);
  const target = shiftMonth(year, month, count);
  return format({ ...target, day: Math.min(day, lastDayOf(target.year, target.month)) });
}

function firstOfMonth(value: string, count = 0): string {
  const { year, month } = parse(value);
  return format({ ...shiftMonth(year, month, count), day: 1 });
}

function lastOfMonth(value: string, count = 0): string {
  const { year, month } = parse(value);
  const target = shiftMonth(year, month, count);
  return format({ ...target, day: lastDayOf(target.year, target.month) });
}

function dayNumber(value: string): number {
  const { year, month, day } = parse(value);
  return Date.UTC(year, month - 1, day) / dayLength;
}

function fromDayNumber(value: number): string {
  return new Date(value * dayLength).toISOString().slice(0, 10);
}

/** The day before `day`. */
export function previousDay(day: string): string {
  return fromDayNumber(dayNumber(day) - 1);
}

/** The number of days from `from` to `to`, both included. */
export function daysIn({ from, to }: DayRange): number {
  return dayNumber(to) - dayNumber(from) + 1;
}

/** Whether the reads accept `range`: `from <= to` and at most 366 days. */
export function isReadableRange(range: DayRange): boolean {
  return range.from <= range.to && daysIn(range) <= maxPeriodDays;
}

/** The days a choice reads, labels and compares with, on `today`. */
export function periodRange(choice: PeriodChoice, today: string): PeriodRange {
  switch (choice.kind) {
    case 'month': {
      const from = `${choice.month}-01`;
      const to = lastOfMonth(from);
      if (choice.month === today.slice(0, 7))
        return { from, to, labelTo: today, comparison: { from: firstOfMonth(from, -1), to: shiftDay(today, -1) } };
      return { from, to, labelTo: to, comparison: { from: firstOfMonth(from, -1), to: lastOfMonth(from, -1) } };
    }
    case 'last3':
      return {
        from: firstOfMonth(today, -2),
        to: lastOfMonth(today),
        labelTo: today,
        comparison: { from: firstOfMonth(today, -5), to: shiftDay(today, -3) },
      };
    case 'year': {
      const year = today.slice(0, 4);
      return {
        from: `${year}-01-01`,
        to: `${year}-12-31`,
        labelTo: today,
        comparison: { from: `${String(Number(year) - 1).padStart(4, '0')}-01-01`, to: shiftDay(today, -12) },
      };
    }
    case 'custom': {
      const { from, to } = choice;
      const before = dayNumber(from) - 1;
      return { from, to, labelTo: to, comparison: { from: fromDayNumber(before - daysIn(choice) + 1), to: fromDayNumber(before) } };
    }
  }
}

/** The `count` months ending with today's, newest first (`YYYY-MM`): the period select's month options. */
export function recentMonths(today: string, count = 12): string[] {
  return Array.from({ length: count }, (_, index) => firstOfMonth(today, -index).slice(0, 7));
}

/** The months Over time shows: the period's own months when it spans two or more, else six ending with its month. */
export function overTimeMonths(range: DayRange): MonthRange {
  const from = range.from.slice(0, 7);
  const to = range.to.slice(0, 7);
  return from === to ? { from: firstOfMonth(range.to, -5).slice(0, 7), to } : { from, to };
}

/** The first and last day of a `YYYY-MM` month. */
export function monthDays(month: string): DayRange {
  const from = `${month}-01`;
  return { from, to: lastOfMonth(from) };
}
