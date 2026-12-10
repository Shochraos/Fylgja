import { euroMinor, isIngDate, isRecord, isUnknownArray, requireValid } from './checks';
import { entryTexts, type StatementOrder } from './ing-statements';
import type { PendingEntry } from './types';

const dayMs = 86_400_000;

function bookingDayNear(monthDay: unknown, valueDate: string): string | undefined {
  if (monthDay === undefined) return undefined;
  requireValid(typeof monthDay === 'string' && /^\d{4}$/.test(monthDay), 'pendingInvalid');
  const valueYear = Number(valueDate.slice(0, 4));
  const suffix = `-${monthDay.slice(0, 2)}-${monthDay.slice(2)}`;
  const distance = (day: string) => Math.abs(Date.parse(day) - Date.parse(valueDate)) / dayMs;
  const candidates = [valueYear - 1, valueYear, valueYear + 1]
    .map((year) => `${year}${suffix}`)
    .filter(isIngDate)
    .sort((a, b) => distance(a) - distance(b) || a.localeCompare(b));
  const day = candidates[0];
  requireValid(day, 'pendingInvalid');
  return day;
}

function optionalDate(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  requireValid(isIngDate(value), 'pendingInvalid');
  return value;
}

function entryDates(entry: Record<string, unknown>, order: StatementOrder) {
  if (order === 'HKKAZ') {
    const valueDate = entry.valueDateText;
    requireValid(isIngDate(valueDate), 'pendingInvalid');
    requireValid(!entry.fundsCode || entry.fundsCode === 'R', 'pendingInvalid');
    return { bookingDate: bookingDayNear(entry.bookingMonthDay, valueDate), valueDate };
  }
  requireValid(entry.currency === 'EUR', 'pendingInvalid');
  const bookingDate = optionalDate(entry.bookingDateText);
  const valueDate = optionalDate(entry.valueDateText);
  requireValid(bookingDate || valueDate, 'pendingInvalid');
  return { bookingDate, valueDate };
}

function readPendingEntry(entry: unknown, order: StatementOrder): PendingEntry {
  requireValid(isRecord(entry), 'pendingInvalid');
  const { bookingDate, valueDate } = entryDates(entry, order);
  const amountMinor = euroMinor(entry.amountText, 'pendingInvalid');
  return {
    amountMinor,
    currency: 'EUR',
    ...(bookingDate ? { bookingDate } : {}),
    ...(valueDate ? { valueDate } : {}),
    ...entryTexts(entry, 'pendingInvalid'),
  };
}

function checkFloorLimits(floors: unknown) {
  requireValid(isUnknownArray(floors) && floors.length >= 1 && floors.length <= 2, 'pendingInvalid');
  for (const floor of floors) {
    requireValid(isRecord(floor) && floor.currency === 'EUR', 'pendingInvalid');
    requireValid(floor.mark === undefined || floor.mark === 'D' || floor.mark === 'C', 'pendingInvalid');
    requireValid(euroMinor(floor.amountText, 'pendingInvalid') >= 0n, 'pendingInvalid');
  }
}

interface SignedEntry {
  readonly entry: PendingEntry;
  readonly debit: boolean;
}

function checkSummary(summary: unknown, signed: readonly SignedEntry[], debit: boolean) {
  if (summary === undefined) return;
  requireValid(isRecord(summary) && summary.currency === 'EUR', 'pendingInvalid');
  const { count } = summary;
  requireValid(typeof count === 'number' && Number.isInteger(count) && count >= 0, 'pendingInvalid');
  const sum = euroMinor(summary.amountText, 'pendingInvalid');
  const counted = signed.filter((item) => item.debit === debit).map(({ entry }) => entry.amountMinor);
  const total = counted.reduce((amount, minor) => amount + (minor < 0n ? -minor : minor), 0n);
  requireValid(
    !(count === 0 && sum === 0n && counted.length > 0),
    'pendingIncomplete',
    debit ? 'pendingDebitSummaryZero' : 'pendingCreditSummaryZero',
  );
  requireValid(count === counted.length, 'pendingIncomplete', debit ? 'pendingDebitCount' : 'pendingCreditCount');
  requireValid(sum === total, 'pendingIncomplete', debit ? 'pendingDebitSum' : 'pendingCreditSum');
}

function readPendingStatement(statement: unknown, order: StatementOrder, matchesAccount: (identity: string) => boolean): PendingEntry[] {
  requireValid(isRecord(statement), 'replyMalformed');
  const identity = statement.account;
  requireValid(typeof identity === 'string' && identity.length > 0 && matchesAccount(identity), 'statementAccountMismatch');
  const reference = statement.transactionReference;
  requireValid(typeof reference === 'string' && reference.length > 0, 'pendingInvalid');
  const transactions = statement.transactions;
  requireValid(isUnknownArray(transactions), 'replyMalformed');
  if (order === 'HKKAZ') {
    checkFloorLimits(statement.floorLimits);
  } else {
    const currency = statement.accountCurrency;
    requireValid(currency === undefined || currency === 'EUR', 'pendingInvalid');
  }
  const signed = transactions.map((raw) => ({
    entry: readPendingEntry(raw, order),
    debit: isRecord(raw) && typeof raw.amountText === 'string' && raw.amountText.startsWith('-'),
  }));
  if (order === 'HKKAZ') {
    checkSummary(statement.debitSummary, signed, true);
    checkSummary(statement.creditSummary, signed, false);
  }
  return signed.map(({ entry }) => entry);
}

export function readPendingEntries(
  noted: unknown,
  order: StatementOrder,
  notedParts: number,
  matchesAccount: (identity: string) => boolean,
): PendingEntry[] {
  requireValid(isUnknownArray(noted), 'replyMalformed');
  requireValid(notedParts === 0 ? noted.length === 0 : noted.length >= notedParts, 'pendingInvalid');
  return noted.flatMap((statement) => readPendingStatement(statement, order, matchesAccount));
}
