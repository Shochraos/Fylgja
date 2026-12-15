import type { BankListing } from './bank-listing';
import type { ManualAccount } from './manual-banks';

// The kinds of account a user picks, with their names on screen: the three a
// bank account takes when tracked, and the five of a manual account.

export type TrackedKind = 'checking' | 'savings' | 'creditCard';

export type ManualKind = ManualAccount['kind'];

export type ListedKind = NonNullable<BankListing['entries'][number]['bankKind']>;

export interface KindOption<K extends string> {
  readonly value: K;
  readonly label: string;
}

export const trackedKinds: readonly KindOption<TrackedKind>[] = [
  { value: 'checking', label: 'Checking' },
  { value: 'savings', label: 'Savings' },
  { value: 'creditCard', label: 'Credit card' },
];

export const manualKinds: readonly KindOption<ManualKind>[] = [
  { value: 'checking', label: 'Checking' },
  { value: 'savings', label: 'Savings' },
  { value: 'securities', label: 'Securities' },
  { value: 'creditCard', label: 'Credit card' },
  { value: 'cash', label: 'Cash' },
];

const listedKindLabels: Readonly<Record<ListedKind, string>> = {
  checking: 'Checking',
  savings: 'Savings',
  depot: 'Depot',
  creditCard: 'Credit card',
};

export function listedKindLabel(kind: ListedKind): string {
  return listedKindLabels[kind];
}

export function manualKindLabel(kind: ManualKind): string {
  return manualKinds.find(({ value }) => value === kind)?.label ?? kind;
}
