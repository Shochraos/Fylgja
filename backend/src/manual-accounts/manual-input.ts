import { parseDisplayLabel } from '../banking/display-label';
import { isCalendarDate } from '../dates/calendar-date';
import { maxAmountMagnitude } from './manual-limits';

const canonicalInteger = /^(0|-?[1-9][0-9]*)$/;

const currencyCode = /^[A-Z]{3}$/;

const earliestEntryDay = '1900-01-01';

function boundedAmount(value: unknown): bigint | null {
  if (typeof value !== 'string' || !canonicalInteger.test(value)) return null;
  const amount = BigInt(value);
  return amount <= maxAmountMagnitude && amount >= -maxAmountMagnitude ? amount : null;
}

export function parseBankName(value: unknown): { readonly name: string } | { readonly reason: 'nameInvalid' } {
  const name = parseDisplayLabel(value);
  return name === undefined ? { reason: 'nameInvalid' } : { name };
}

export function parseAccountName(value: unknown): { readonly displayName: string } | { readonly reason: 'displayNameInvalid' } {
  const displayName = parseDisplayLabel(value);
  return displayName === undefined ? { reason: 'displayNameInvalid' } : { displayName };
}

export function parseCurrency(value: unknown): { readonly currency: string } | { readonly reason: 'currencyInvalid' } {
  return typeof value === 'string' && currencyCode.test(value) ? { currency: value } : { reason: 'currencyInvalid' };
}

export function parseAmount(value: unknown): { readonly amountMinor: bigint } | { readonly reason: 'amountInvalid' } {
  const amountMinor = boundedAmount(value);
  return amountMinor === null ? { reason: 'amountInvalid' } : { amountMinor };
}

export function parsePaidIn(value: unknown): { readonly paidInMinor: bigint } | { readonly reason: 'amountInvalid' } {
  const paidInMinor = boundedAmount(value);
  return paidInMinor === null || paidInMinor < 0n ? { reason: 'amountInvalid' } : { paidInMinor };
}

export function isEntryDay(value: unknown): value is string {
  return isCalendarDate(value) && value >= earliestEntryDay;
}

export function parseEntryDay(value: unknown, today: string): { readonly day: string } | { readonly reason: 'dayInvalid' } {
  return isEntryDay(value) && value <= today ? { day: value } : { reason: 'dayInvalid' };
}
