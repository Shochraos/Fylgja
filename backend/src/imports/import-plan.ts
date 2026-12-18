import type { DateRange } from '../banking/account-store';
import { earliestRequestDay } from '../banking/lookback-limit';
import { syncLookbackDays } from '../banking/sync-window';
import { addDays } from '../dates/calendar-month';
import type { ImportFile, ImportRow } from './import-file';

/**
 * What the account holds before an import: nothing committed yet, or a checkpoint `through` with the first
 * covered day and the balance the stored data implies for the end of the day before it.
 */
export type Baseline =
  | { readonly kind: 'empty' }
  | { readonly kind: 'covered'; readonly through: string; readonly coverageFrom: string; readonly balanceBeforeMinor: bigint };

export type ImportRefusal = 'importAccountMismatch' | 'importGap' | 'importBalanceMismatch';

/**
 * `firstRead` commits the window as the account's first read with a checkpoint on its end; `olderHistory` adds the days
 * before the coverage and leaves the checkpoint; `unchanged` stores nothing. `skipped` counts the file rows not stored.
 */
export type ImportPlan =
  | {
      readonly kind: 'firstRead' | 'olderHistory';
      readonly window: DateRange;
      readonly rows: readonly ImportRow[];
      readonly closingMinor: bigint;
      readonly skipped: number;
    }
  | { readonly kind: 'unchanged'; readonly skipped: number };

type Planned = ImportPlan | { readonly kind: 'refused'; readonly reason: ImportRefusal };

/** The balance at the end of `day` by the file's running balance. */
function dayBalance(file: ImportFile, day: string): bigint {
  for (let index = file.rows.length - 1; index >= 0; index -= 1) {
    const row = file.rows[index];
    if (row !== undefined && row.bookingDate <= day) return row.balanceMinor;
  }
  const oldest = file.rows[0];
  return oldest === undefined ? file.closingMinor : oldest.balanceMinor - oldest.amountMinor;
}

function stored(file: ImportFile, window: DateRange, kind: 'firstRead' | 'olderHistory', closingMinor: bigint): ImportPlan {
  const rows = file.rows.filter((row) => row.bookingDate <= window.to);
  return { kind, window, rows, closingMinor, skipped: file.rows.length - rows.length };
}

function firstRead(file: ImportFile, end: string, today: string): Planned {
  if (end < earliestRequestDay(today, syncLookbackDays)) return { kind: 'refused', reason: 'importGap' };
  if (file.from > end) return { kind: 'unchanged', skipped: file.rows.length };
  return stored(file, { from: file.from, to: end }, 'firstRead', dayBalance(file, end));
}

function olderHistory(file: ImportFile, end: string, baseline: Extract<Baseline, { kind: 'covered' }>): Planned {
  const before = addDays(baseline.coverageFrom, -1);
  if (end < before) return { kind: 'refused', reason: 'importGap' };
  if (file.from > before) return { kind: 'unchanged', skipped: file.rows.length };
  if (dayBalance(file, before) !== baseline.balanceBeforeMinor) return { kind: 'refused', reason: 'importBalanceMismatch' };
  return stored(file, { from: file.from, to: before }, 'olderHistory', baseline.balanceBeforeMinor);
}

/** The file's last closed day: its period's end, or yesterday when it reaches today. */
function usableEnd(file: ImportFile, today: string): string {
  const yesterday = addDays(today, -1);
  if (file.to < yesterday) return file.to;
  return yesterday;
}

/** Decides what a parsed file adds to an account; `today` is the account day of the request (Europe/Berlin). */
export function planImport(file: ImportFile, target: { readonly iban: string }, baseline: Baseline, today: string): Planned {
  if (file.iban !== target.iban) return { kind: 'refused', reason: 'importAccountMismatch' };
  const end = usableEnd(file, today);
  return baseline.kind === 'empty' ? firstRead(file, end, today) : olderHistory(file, end, baseline);
}
