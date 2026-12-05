export const bankKinds = ['checking', 'savings', 'depot', 'creditCard'] as const;

export type BankKind = (typeof bankKinds)[number];

export const entryKinds = ['account', 'depot'] as const;

export type EntryKind = (typeof entryKinds)[number];

export interface ListedEntry<Labels> {
  readonly labels: Labels;
  readonly entryKind: EntryKind;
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
