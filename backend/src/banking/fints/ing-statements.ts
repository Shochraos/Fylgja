import { euroMinor, isIngDate, isRecord, isUnknownArray, requireValid } from './checks';
import type { Booking, ClosingBalance, FailureReason, ReadWindow } from './types';

export type StatementOrder = 'HKKAZ' | 'HKCAZ';
export const ingCamtFormat = 'urn:iso:std:iso:20022:tech:xsd:camt.052.001.08';

function isStorableText(value: unknown): value is string {
  return typeof value === 'string' && !value.includes('\u0000');
}

function bookingDay(monthDay: unknown, { from, to }: ReadWindow): string {
  requireValid(typeof monthDay === 'string' && /^\d{4}$/.test(monthDay), 'bookingInvalid');
  const suffix = `-${monthDay.slice(0, 2)}-${monthDay.slice(2)}`;
  const years = new Set([from.slice(0, 4), to.slice(0, 4)]);
  const calendarDays = [...years].map((year) => year + suffix).filter(isIngDate);
  requireValid(calendarDays.length > 0, 'bookingInvalid');
  const days = calendarDays.filter((day) => day >= from && day <= to);
  const day = days[0];
  requireValid(days.length === 1 && day, 'bookingOutsideWindow');
  return day;
}

function statementBalance(balance: unknown) {
  requireValid(isRecord(balance), 'statementUnbalanced');
  const { currency, dateText, amountText } = balance;
  requireValid(currency === 'EUR', 'statementUnbalanced');
  requireValid(isIngDate(dateText), 'statementUnbalanced');
  return { date: dateText, amountMinor: euroMinor(amountText, 'statementUnbalanced'), type: balance.type };
}

function pageOf(statement: Record<string, unknown>, order: StatementOrder, openingType: unknown, closingType: unknown) {
  const reference = statement.transactionReference;
  requireValid(typeof reference === 'string' && reference.length > 0, 'statementSequenceBroken');
  if (order === 'HKKAZ') {
    requireValid(typeof statement.number === 'string', 'statementSequenceBroken');
    const fields = statement.number.match(/^(\d{1,5})(?:\/(\d{1,5}))?$/);
    requireValid(fields, 'statementSequenceBroken');
    const page = Number(fields[2] ?? '1');
    const last = closingType === '62F';
    requireValid(page > 0, 'statementSequenceBroken');
    requireValid(openingType === (page === 1 ? '60F' : '60M'), 'statementSequenceBroken');
    requireValid(last || closingType === '62M', 'statementSequenceBroken');
    return { reference, period: Number(fields[1]), page, last };
  }
  requireValid(statement.accountCurrency === 'EUR', 'statementUnbalanced');
  requireValid(openingType === 'OPBD' && closingType === 'CLBD', 'statementUnbalanced');
  const paging = statement.pagination;
  requireValid(isRecord(paging), 'statementSequenceBroken');
  const { page, period, last } = paging;
  requireValid(typeof page === 'string' && /^[1-9]\d{0,9}$/.test(page), 'statementSequenceBroken');
  requireValid(typeof period === 'string' && /^\d{1,18}$/.test(period), 'statementSequenceBroken');
  requireValid(typeof last === 'boolean', 'statementSequenceBroken');
  return { reference, period: BigInt(period), page: Number(page), last };
}

export function entryTexts(entry: Record<string, unknown>, reason: FailureReason): { bankReference?: string; description?: string } {
  const { purpose, bookingText, bankReference } = entry;
  const description = purpose || bookingText;
  requireValid(description === undefined || isStorableText(description), reason);
  requireValid(bankReference === undefined || isStorableText(bankReference), reason);
  return { ...(bankReference ? { bankReference } : {}), ...(description ? { description } : {}) };
}

function bookingCounterparty(entry: Record<string, unknown>): { counterparty?: string } {
  const name = isStorableText(entry.remoteName) ? entry.remoteName.trim() : '';
  return name ? { counterparty: name } : {};
}

function readBooking(entry: unknown, order: StatementOrder, window: ReadWindow, opening: string, closing: string): Booking {
  requireValid(isRecord(entry), 'bookingInvalid');
  const bookingDate = order === 'HKCAZ' ? entry.bookingDateText : bookingDay(entry.bookingMonthDay, window);
  const valueDate = entry.valueDateText;
  requireValid(isIngDate(bookingDate) && isIngDate(valueDate), 'bookingInvalid');
  const inWindow = bookingDate >= window.from && bookingDate <= window.to;
  const inStatement = bookingDate >= opening && bookingDate <= closing;
  requireValid(inWindow && inStatement, 'bookingOutsideWindow');
  const isEuro = order === 'HKCAZ' ? entry.currency === 'EUR' : !entry.fundsCode || entry.fundsCode === 'R';
  requireValid(isEuro, 'bookingInvalid');
  const amountMinor = euroMinor(entry.amountText, 'bookingInvalid');
  const texts = { ...entryTexts(entry, 'bookingInvalid'), ...bookingCounterparty(entry) };
  return { amountMinor, currency: 'EUR', bookingDate, valueDate, entryStatus: 'booked', ...texts };
}

export function reconcileIngStatements(
  statements: readonly unknown[],
  order: StatementOrder,
  window: ReadWindow,
  matchesAccount: (account: string) => boolean,
): { readonly bookings: Booking[]; readonly closing: ClosingBalance } {
  const bookings: Booking[] = [];
  const seenPages = new Set<string>();
  const bookingStatements = new Map<string, number>();
  let statementIndex = 0;
  let previous: { page: ReturnType<typeof pageOf>; closing: ReturnType<typeof statementBalance> } | undefined;
  for (const statement of statements) {
    requireValid(isRecord(statement), 'replyMalformed');
    const identity = statement.account;
    requireValid(typeof identity === 'string' && identity.length > 0 && matchesAccount(identity), 'statementAccountMismatch');
    const opening = statementBalance(statement.openingBalance);
    const closing = statementBalance(statement.closingBalance);
    const page = pageOf(statement, order, opening.type, closing.type);
    const boundaries = [opening, closing].flatMap(({ type, date, amountMinor }) => [type, date, amountMinor.toString()]);
    const pageKey = JSON.stringify(
      order === 'HKKAZ' ? [page.period.toString(), page.page, ...boundaries] : [page.period.toString(), page.reference, page.page],
    );
    requireValid(!seenPages.has(pageKey), 'statementSequenceBroken');
    seenPages.add(pageKey);
    requireValid(opening.date <= closing.date && closing.date <= window.to, 'statementSequenceBroken');
    if (previous) {
      const prior = previous.page;
      requireValid(opening.date === previous.closing.date, 'statementSequenceBroken');
      requireValid(opening.amountMinor === previous.closing.amountMinor, 'statementUnbalanced');
      const isNextPage = page.period === prior.period && page.page === prior.page + 1 && page.reference === prior.reference;
      requireValid(prior.last ? page.page === 1 : isNextPage, 'statementSequenceBroken');
    } else {
      requireValid(page.page === 1 && opening.date <= window.from, 'statementSequenceBroken');
    }
    requireValid(isUnknownArray(statement.transactions), 'replyMalformed');
    let running = opening.amountMinor;
    for (const entry of statement.transactions) {
      const booking = readBooking(entry, order, window, opening.date, closing.date);
      const bookingKey = JSON.stringify([booking.bookingDate, booking.valueDate, booking.amountMinor.toString(), booking.currency]);
      requireValid((bookingStatements.get(bookingKey) ?? statementIndex) === statementIndex, 'statementSequenceBroken');
      bookingStatements.set(bookingKey, statementIndex);
      running += booking.amountMinor;
      bookings.push(booking);
    }
    requireValid(running === closing.amountMinor, 'statementUnbalanced');
    previous = { page, closing };
    if (page.last) statementIndex++;
  }
  requireValid(previous?.page.last, 'statementSequenceBroken');
  requireValid(previous.closing.date === window.to, 'statementEndNotCovered');
  return { bookings, closing: { day: previous.closing.date, amountMinor: previous.closing.amountMinor, currency: 'EUR' } };
}
