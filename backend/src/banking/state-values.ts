import { createHash } from 'node:crypto';
import { isCalendarDate as isDate } from './fints/checks';

export { isDate };

export function isOptionalDate(value: unknown): value is string | undefined {
  return value === undefined || isDate(value);
}

export function stateDigest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function isObservationTime(value: unknown): value is string {
  if (isDate(value)) return true;
  return (
    typeof value === 'string' &&
    isDate(value.slice(0, 10)) &&
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value) &&
    !/\s/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

export function isCurrency(value: unknown): value is string {
  return typeof value === 'string' && value.length === 3 && /^[A-Z]{3}$/.test(value);
}

export function isAccountKey(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 512 && value.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(value);
}

export function isSession(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[^\x21-\x7e]/.test(value);
}
