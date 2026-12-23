import type { CoveredAccount } from './forecast-types';

/** The last day through which every one of the accounts was read, or today without any such day. */
export function lastReadDay(accounts: readonly Pick<CoveredAccount, 'through'>[], today: string): string {
  return accounts.map((account) => account.through ?? today).sort()[0] ?? today;
}
