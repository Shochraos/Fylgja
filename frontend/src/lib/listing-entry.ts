import { listedKindLabel, type TrackedKind } from './account-kinds';
import type { ListedEntry } from './bank-listing';
import type { BankLogin } from './sync-state';

// How one entry of a bank login's listing reads in Choose accounts: its title,
// the tracked item of this login it stands for, and the name it gets when the
// user tracks it without typing one.

export interface TrackedItem {
  readonly kind: 'account' | 'depot';
  readonly id: string;
  readonly displayName: string;
}

/** The account or depot of this login that the entry stands for, if the login tracks it. */
export function trackedItemOf(login: BankLogin, entry: ListedEntry): TrackedItem | undefined {
  if (entry.entryKind === 'account') {
    const account = login.accounts.find(({ iban }) => iban === entry.iban);
    return account === undefined ? undefined : { kind: 'account', id: account.id, displayName: account.displayName };
  }
  const depot = login.depots.find(({ depotNumber }) => depotNumber === entry.depotNumber);
  return depot === undefined ? undefined : { kind: 'depot', id: depot.id, displayName: depot.displayName };
}

/** `DE89 3704 0044 0532 0130 00`: an IBAN in groups of four, as banks print it. */
export function groupedIban(iban: string): string {
  return iban.replace(/(.{4})(?=.)/g, '$1 ');
}

/** The IBAN in groups, or `Depot 5550001234`. */
export function listedTitleOf(entry: ListedEntry): string {
  if (entry.entryKind === 'depot') return `Depot ${entry.depotNumber ?? ''}`.trim();
  return entry.iban === null ? 'Account' : groupedIban(entry.iban);
}

/** `EUR · Savings`: what else the bank said about the entry. */
export function listedDetailOf(entry: ListedEntry): string {
  return [entry.currency, entry.bankKind === null ? null : listedKindLabel(entry.bankKind)].filter((part) => part !== null).join(' · ');
}

const defaultNouns: Readonly<Record<TrackedKind, string>> = {
  checking: 'Checking account',
  savings: 'Savings account',
  creditCard: 'Credit card',
};

/** `Savings account ···2051`, `Depot ···1234`: the name an entry gets when the user leaves the name empty. */
export function defaultNameOf(entry: ListedEntry, kind: TrackedKind | undefined): string {
  const number = (entry.entryKind === 'depot' ? entry.depotNumber : entry.iban) ?? '';
  const noun = entry.entryKind === 'depot' ? 'Depot' : kind === undefined ? 'Account' : defaultNouns[kind];
  return number === '' ? noun : `${noun} ···${number.slice(-4)}`;
}

/** The kind the bank gave for an account entry, if it is one the API tracks. */
export function listedAccountKind(entry: ListedEntry): TrackedKind | undefined {
  return entry.bankKind === null || entry.bankKind === 'depot' ? undefined : entry.bankKind;
}
