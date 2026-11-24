import type { Statement } from 'lib-fints';
import type { Booking, ReadWindow } from './types';

export type StatementOrder = 'HKKAZ' | 'HKCAZ';
export const ingCamtFormat = 'urn:iso:std:iso:20022:tech:xsd:camt.052.001.08';
const berlinDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' });

export function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid ING FinTS data');
}

export function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function accountDay(date: Date): string {
  const day = berlinDate.format(date);
  requireValid(isDate(day));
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

function bookingDay(monthDay: string | undefined, { from, to }: ReadWindow): string {
  requireValid(monthDay && /^\d{4}$/.test(monthDay));
  const suffix = `-${monthDay.slice(0, 2)}-${monthDay.slice(2)}`;
  const years = new Set([from.slice(0, 4), to.slice(0, 4)]);
  const days = [...years].map(year => year + suffix).filter(day => isDate(day) && day >= from && day <= to);
  const day = days[0];
  requireValid(days.length === 1 && day);
  return day;
}

function statementBalance(balance: Statement['openingBalance'] | undefined) {
  requireValid(balance?.currency === 'EUR' && isDate(balance.dateText));
  return { date: balance.dateText, amountMinor: euroMinor(balance.amountText) };
}

function pageOf(statement: Statement, order: StatementOrder) {
  const reference = statement.transactionReference;
  requireValid(reference);
  if (order === 'HKKAZ') {
    const fields = statement.number?.match(/^(\d{1,5})(?:\/(\d{1,5}))?$/);
    requireValid(fields);
    const page = Number(fields[2] ?? '1');
    const last = statement.closingBalance?.type === '62F';
    requireValid(page > 0 && statement.openingBalance?.type === (page === 1 ? '60F' : '60M') &&
      (last || statement.closingBalance?.type === '62M'));
    return { reference, period: Number(fields[1]), page, last };
  }
  const paging = statement.pagination;
  requireValid(statement.accountCurrency === 'EUR' && statement.openingBalance?.type === 'OPBD' &&
    statement.closingBalance?.type === 'CLBD' && paging &&
    /^[1-9]\d{0,9}$/.test(paging.page) && /^\d{1,18}$/.test(paging.period));
  return { reference, period: BigInt(paging.period), page: Number(paging.page), last: paging.last };
}

export function reconcileIngStatements(
  statements: readonly Statement[], order: StatementOrder, window: ReadWindow, matchesAccount: (account: string) => boolean,
): Booking[] {
  const bookings: Booking[] = [];
  const seenPages = new Set<string>();
  let previous: { page: ReturnType<typeof pageOf>; closing: ReturnType<typeof statementBalance> } | undefined;
  for (const statement of statements) {
    requireValid(statement.account && matchesAccount(statement.account));
    const page = pageOf(statement, order);
    const pageKey = JSON.stringify([page.period.toString(), page.reference, page.page]);
    requireValid(!seenPages.has(pageKey));
    seenPages.add(pageKey);
    const opening = statementBalance(statement.openingBalance);
    const closing = statementBalance(statement.closingBalance);
    requireValid(opening.date <= closing.date && closing.date <= window.to);
    if (previous) {
      const prior = previous.page;
      requireValid(opening.date === previous.closing.date && opening.amountMinor === previous.closing.amountMinor);
      requireValid(prior.last
        ? page.page === 1
        : page.period === prior.period && page.page === prior.page + 1 && page.reference === prior.reference);
    } else {
      requireValid(page.page === 1 && opening.date <= window.from);
    }
    let running = opening.amountMinor;
    for (const entry of statement.transactions) {
      const bookingDate = order === 'HKCAZ' ? entry.bookingDateText : bookingDay(entry.bookingMonthDay, window);
      const valueDate = entry.valueDateText;
      requireValid(isDate(bookingDate) && isDate(valueDate) && bookingDate >= window.from && bookingDate <= window.to &&
        bookingDate >= opening.date && bookingDate <= closing.date);
      requireValid(order === 'HKCAZ' ? entry.currency === 'EUR' : !entry.fundsCode || entry.fundsCode === 'R');
      const amountMinor = euroMinor(entry.amountText);
      running += amountMinor;
      const description = entry.purpose || entry.bookingText;
      bookings.push({ amountMinor, currency: 'EUR', bookingDate, valueDate, entryStatus: 'booked',
        ...(entry.bankReference ? { bankReference: entry.bankReference } : {}),
        ...(description ? { description } : {}),
      });
    }
    requireValid(running === closing.amountMinor);
    previous = { page, closing };
  }
  requireValid(previous?.page.last && previous.closing.date === window.to);
  return bookings;
}
