import { isCalendarDate } from '../banking/fints/checks';
import type { DateRange } from '../storage/postgres-account-reads';

const limitPattern = /^[1-9][0-9]{0,3}$/;
const statementIdPattern = /^[1-9][0-9]{0,14}$/;

export function parseLimit(value: string | null, fallback: number, max: number): number | 'invalidRequest' {
  if (value === null) return fallback;
  if (!limitPattern.test(value)) return 'invalidRequest';
  const limit = Number(value);
  return limit <= max ? limit : 'invalidRequest';
}

function optionalDate(value: string | null): string | undefined | 'invalidRequest' {
  if (value === null) return undefined;
  return isCalendarDate(value) ? value : 'invalidRequest';
}

export function parseDateRange(query: URLSearchParams): DateRange | 'invalidRequest' {
  const from = optionalDate(query.get('from'));
  const to = optionalDate(query.get('to'));
  if (from === 'invalidRequest' || to === 'invalidRequest') return 'invalidRequest';
  if (from !== undefined && to !== undefined && from > to) return 'invalidRequest';
  return { from, to };
}

export function parseStatementId(value: string | undefined): number | undefined {
  return value !== undefined && statementIdPattern.test(value) ? Number(value) : undefined;
}
