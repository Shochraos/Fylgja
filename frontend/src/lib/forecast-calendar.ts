// The forecast calendar's grid: the weeks of one month, Monday first, with the
// days of the neighbour months that fill its first and last week.

export interface CalendarCell {
  /** `YYYY-MM-DD`. */
  readonly day: string;
  /** Whether the day belongs to the month shown, not to a neighbour month. */
  readonly inMonth: boolean;
}

const dayLength = 86_400_000;

const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);

/** The weeks of `month` (`YYYY-MM`), Monday to Sunday, from the week of its 1st to the week of its last day. */
export function calendarWeeks(month: string): CalendarCell[][] {
  const [year = 0, number = 1] = month.split('-').map(Number);
  const first = Date.UTC(year, number - 1, 1);
  const last = Date.UTC(year, number, 0);
  // getUTCDay counts from Sunday; Monday-first puts Sunday last.
  const start = first - ((new Date(first).getUTCDay() + 6) % 7) * dayLength;
  const end = last + ((7 - new Date(last).getUTCDay()) % 7) * dayLength;
  const weeks: CalendarCell[][] = [];
  for (let time = start; time <= end; time += 7 * dayLength) {
    weeks.push(
      Array.from({ length: 7 }, (_, index) => {
        const day = isoDay(time + index * dayLength);
        return { day, inMonth: day.slice(0, 7) === month };
      }),
    );
  }
  return weeks;
}
