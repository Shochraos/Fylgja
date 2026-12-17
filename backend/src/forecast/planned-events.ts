import { isCalendarDate } from '../dates/calendar-date';
import type { PlannedEvent, ScheduledEntry } from './forecast-types';

/** The planned events' days after today through `lastDay` in the forecast currency (R6). */
export function expandEvents(events: readonly PlannedEvent[], today: string, lastDay: string, currency: string): readonly ScheduledEntry[] {
  const entries: ScheduledEntry[] = [];
  for (const event of events) {
    if (event.currency !== currency) continue;
    const days = event.repeat === 'once' ? [event.day] : yearlyDays(event.day, today, lastDay);
    for (const day of days) {
      if (day > today && day <= lastDay) {
        entries.push({ day, kind: 'planned', name: event.name, amountMinor: event.amountMinor, accountId: null, sourceId: event.id });
      }
    }
  }
  return entries.sort(compareEntries);
}

function yearlyDays(start: string, today: string, lastDay: string): readonly string[] {
  const monthDay = start.slice(5);
  const days: string[] = [];
  for (let year = Math.max(yearOf(start), yearOf(today)); year <= yearOf(lastDay); year += 1) {
    const day = dayInYear(year, monthDay);
    if (day >= start) days.push(day);
  }
  return days;
}

function dayInYear(year: number, monthDay: string): string {
  const day = `${String(year).padStart(4, '0')}-${monthDay}`;
  return isCalendarDate(day) ? day : `${String(year).padStart(4, '0')}-02-28`;
}

function yearOf(day: string): number {
  return Number(day.slice(0, 4));
}

function compareEntries(left: ScheduledEntry, right: ScheduledEntry): number {
  return compareText(left.day, right.day) || compareText(left.name, right.name) || compareText(left.sourceId, right.sourceId);
}

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}
