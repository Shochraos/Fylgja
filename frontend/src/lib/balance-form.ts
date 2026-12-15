import { parseAmountInput } from './amount-input';
import { amountProblemMessage } from './amount-messages';
import { earliestEntryDay } from './berlin-day';
import type { BalanceEntry, ManualAccount } from './manual-banks';

// Reads the Update balances form into the entries the API takes: one day,
// and per account its balance and, for securities only, the amount paid in.
// An account left empty is skipped; every amount is read in the user's locale.

export interface TypedBalance {
  readonly amount: string;
  readonly paidIn: string;
}

export interface BalanceFormErrors {
  readonly day?: string;
  /** Keyed by account id. */
  readonly amounts: Readonly<Record<string, string>>;
  readonly paidIns: Readonly<Record<string, string>>;
  /** Nothing to save. */
  readonly form?: string;
}

export type BalanceForm = { readonly entries: readonly BalanceEntry[] } | { readonly errors: BalanceFormErrors };

const isoDay = /^\d{4}-\d{2}-\d{2}$/;

function dayError(day: string, today: string): string | undefined {
  if (!isoDay.test(day)) return 'Enter a day.';
  if (day > today) return 'Choose today or an earlier day.';
  return day < earliestEntryDay ? 'Choose a day from 1 Jan 1900 on.' : undefined;
}

export function readBalanceForm(
  day: string,
  today: string,
  accounts: readonly ManualAccount[],
  typed: Readonly<Record<string, TypedBalance>>,
  locale: string,
): BalanceForm {
  const amounts: Record<string, string> = {};
  const paidIns: Record<string, string> = {};
  const entries: BalanceEntry[] = [];
  for (const account of accounts) {
    const { amount = '', paidIn = '' } = typed[account.id] ?? {};
    const withPaidIn = account.kind === 'securities' && paidIn.trim() !== '';
    if (amount.trim() === '') {
      if (withPaidIn) amounts[account.id] = 'Enter the balance too.';
      continue;
    }
    const balance = parseAmountInput(amount, locale, account.currency);
    if ('problem' in balance) amounts[account.id] = amountProblemMessage(balance.problem, locale, account.currency);
    const paid = withPaidIn ? parseAmountInput(paidIn, locale, account.currency) : undefined;
    const paidMinor = paid !== undefined && 'minor' in paid ? paid.minor : undefined;
    if (paid !== undefined && 'problem' in paid) paidIns[account.id] = amountProblemMessage(paid.problem, locale, account.currency);
    else if (paidMinor?.startsWith('-')) paidIns[account.id] = 'The amount paid in cannot be negative.';
    if ('minor' in balance && paidIns[account.id] === undefined) {
      entries.push({ accountId: account.id, amountMinor: balance.minor, ...(paidMinor === undefined ? {} : { paidInMinor: paidMinor }) });
    }
  }
  const dayProblem = dayError(day, today);
  const failed = dayProblem !== undefined || Object.keys(amounts).length > 0 || Object.keys(paidIns).length > 0;
  if (failed) return { errors: { ...(dayProblem === undefined ? {} : { day: dayProblem }), amounts, paidIns } };
  if (entries.length === 0) return { errors: { amounts, paidIns, form: 'Enter at least one balance.' } };
  return { entries };
}
