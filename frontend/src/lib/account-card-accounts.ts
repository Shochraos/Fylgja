import { listedKindLabel } from './account-kinds';
import { bankGroupLabel } from './bank-group-label';
import type { Overview } from './dashboard-reads';
import { maskedNumber } from './masked-number';

// The accounts an Account card can show: the bank accounts of the overview the
// user owns or co-owns, synced or not. The card's reads (`GET /api/transactions`
// and `GET /api/cash-balance`) answer only for owned accounts, and manual
// accounts have no bookings, so viewed and manual accounts are not offered.

type BankAccount = Extract<Overview['banks'][number]['items'][number], { kind: 'account' }>;

export interface AccountCardAccount {
  readonly id: string;
  /** The overview's name of the account, which names its card. */
  readonly label: string;
  /** "ING · Checking · ••3000": its bank, where the overview names one, its kind and its masked number. */
  readonly detail: string;
  /** The parts of `detail`, for a line that wraps only between them. */
  readonly detailParts: readonly string[];
  /** The overview's item, with its balance. */
  readonly account: BankAccount;
}

function detailOf(account: BankAccount, bank: string | null): string[] {
  const kind = account.accountKind === null ? 'Account' : listedKindLabel(account.accountKind);
  return [...(bank === null ? [] : [bank]), kind, maskedNumber(account.iban)];
}

type OverviewItem = Overview['banks'][number]['items'][number] | Overview['shared'][number]['items'][number];

function owned(item: OverviewItem): item is BankAccount {
  return item.kind === 'account' && item.role === 'owner';
}

/** The owned bank accounts of `overview`, bank groups first, then the shared ones, which name no bank. */
export function accountCardAccounts(overview: Overview): AccountCardAccount[] {
  const fromBanks = overview.banks.flatMap((group) =>
    group.items.filter(owned).map((account) => ({ account, bank: bankGroupLabel(group) as string | null })),
  );
  const fromShares = overview.shared.flatMap((group) => group.items.filter(owned).map((account) => ({ account, bank: null })));
  return [...fromBanks, ...fromShares].map(({ account, bank }) => {
    const detailParts = detailOf(account, bank);
    return { id: account.id, label: account.displayName, detail: detailParts.join(' · '), detailParts, account };
  });
}
