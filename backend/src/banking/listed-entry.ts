import type { AccountLabels } from './fints/ing-account-labels';

export type BankKind = 'checking' | 'savings' | 'depot' | 'creditCard';

export interface ListedEntry {
  readonly labels: AccountLabels;
  readonly entryKind: 'account' | 'depot';
  readonly iban: string | null;
  readonly depotNumber: string | null;
  readonly currency: string | null;
  readonly bankKind: BankKind | null;
  readonly supported: boolean;
}

const kindRanges: readonly (readonly [number, number, BankKind])[] = [
  [1, 9, 'checking'],
  [10, 19, 'savings'],
  [30, 39, 'depot'],
  [50, 59, 'creditCard'],
];

export function bankKindOf(code: number | undefined): BankKind | null {
  if (code === undefined || !Number.isInteger(code)) return null;
  return kindRanges.find(([min, max]) => code >= min && code <= max)?.[2] ?? null;
}
