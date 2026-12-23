const dayMillis = 86_400_000;

export function addDays(day: string, n: number): string {
  const start = Date.parse(`${day}T00:00:00.000Z`);
  return new Date(start + n * dayMillis).toISOString().slice(0, 10);
}

/** How many days `to` lies after `from`. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / dayMillis);
}

export function monthOf(day: string): string {
  return day.slice(0, 7);
}

export function lastDayOfPreviousMonth(day: string): string {
  return addDays(`${monthOf(day)}-01`, -1);
}

export function previousMonth(month: string): string {
  return monthOf(addDays(`${month}-01`, -1));
}

export function monthRange(from: string, to: string): string[] {
  const months: string[] = [];
  for (let month = from; month <= to; month = monthOf(addDays(`${month}-01`, 31))) months.push(month);
  return months;
}

export function daysOfMonth(month: string): string[] {
  const days: string[] = [];
  for (let day = `${month}-01`; monthOf(day) === month; day = addDays(day, 1)) days.push(day);
  return days;
}

export function monthEndsBefore(day: string, count: number): string[] {
  const ends: string[] = [];
  let end = day;
  for (let index = 0; index < count; index += 1) {
    end = lastDayOfPreviousMonth(end);
    ends.unshift(end);
  }
  return ends;
}

export function isCalendarMonth(value: unknown): value is string {
  return typeof value === 'string' && /^20\d{2}-(0[1-9]|1[0-2])$/.test(value);
}
