export const challengeCodes = new Set([30, 3955, 3956, 3957]);
export const authCodes = new Set([9340, 9930, 9941, 9942]);
const berlinDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' });

export function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid ING FinTS data');
}

export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.length !== 10) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function isIngDate(value: unknown): value is string {
  return isCalendarDate(value) && value.startsWith('20');
}

export function accountDay(date: Date): string {
  const day = berlinDate.format(date);
  requireValid(isIngDate(day));
  return day;
}

export function daysBefore(day: string, days: number): string {
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

export function euroMinor(value: string | undefined): bigint {
  const match = value?.match(/^(-?)(\d{1,18})(?:\.(\d{0,2}))?$/);
  requireValid(match?.[2]);
  const minor = BigInt(match[2] + (match[3] ?? '').padEnd(2, '0'));
  return match[1] === '-' ? -minor : minor;
}
