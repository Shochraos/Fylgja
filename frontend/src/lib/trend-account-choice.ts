import type { Overview } from './dashboard-reads';

// Which accounts the page settings offer for the month trend and which are
// checked. The trend sums accounts of one currency, keeps at least one account
// and takes at most the API's limit; manual accounts cannot be in it.

export type BankAccount = Extract<Overview['shared'][number]['items'][number], { kind: 'account' }>;

/** The most accounts `trendAccounts` takes. */
export const maxTrendAccounts = 20;

export interface TrendChoice {
  /** The accounts offered: those in the trend's currency, or every one while the trend has none. */
  readonly listed: readonly BankAccount[];
  readonly checked: ReadonlySet<string>;
}

/** Every bank account the user can see, once each, in the overview's order. */
function visibleBankAccounts(overview: Overview): BankAccount[] {
  const accounts = new Map<string, BankAccount>();
  for (const group of [...overview.banks, ...overview.shared])
    for (const item of group.items) if (item.kind === 'account' && !accounts.has(item.id)) accounts.set(item.id, item);
  return [...accounts.values()];
}

/** The one currency of the `chosen` accounts; `null` for none or for several. */
function soleCurrency(accounts: readonly BankAccount[], chosen: ReadonlySet<string>): string | null {
  const currencies = new Set(accounts.filter(({ id }) => chosen.has(id)).map(({ currency }) => currency));
  return currencies.size === 1 ? ([...currencies][0] ?? null) : null;
}

/**
 * The trend list of `overview`. `trendAccounts` `null` means the owned checking
 * accounts, as the API reads it. The currency is the cash balance's answer for
 * these accounts (`answered`); while that answer is not there (a change has
 * just saved, or the read failed), the chosen accounts' currency stands in, so
 * the list does not jump while the trend reads again. Chosen accounts in
 * several currencies (default checking accounts the API refuses to sum) give
 * the trend no currency: every account is offered, so one click repairs it.
 */
export function trendChoice(overview: Overview, trendAccounts: readonly string[] | null, answered: string | null | undefined): TrendChoice {
  const accounts = visibleBankAccounts(overview);
  const chosen = new Set(
    trendAccounts ?? accounts.filter((account) => account.role === 'owner' && account.accountKind === 'checking').map(({ id }) => id),
  );
  const currency = answered !== undefined ? answered : soleCurrency(accounts, chosen);
  if (currency === null) return { listed: accounts, checked: new Set() };
  const listed = accounts.filter((account) => account.currency === currency);
  return { listed, checked: new Set(listed.filter(({ id }) => chosen.has(id)).map(({ id }) => id)) };
}

/** Whether the account's box cannot change: the last account in the trend, or one more past the limit. */
export function isFixedChoice({ checked }: TrendChoice, id: string): boolean {
  return checked.has(id) ? checked.size === 1 : checked.size >= maxTrendAccounts;
}

/** Whether the list offers nothing to choose: it is empty, or its single account is in the trend, so its box is locked. */
export function offersNoChoice({ listed, checked }: TrendChoice): boolean {
  return listed.length === 0 || (listed.length === 1 && checked.size === 1);
}

/** The trend accounts once `id` is checked (`on`) or unchecked: the listed accounts checked then, in the list's order. */
export function toggledTrendAccounts({ listed, checked }: TrendChoice, id: string, on: boolean): string[] {
  return listed.filter((account) => (account.id === id ? on : checked.has(account.id))).map((account) => account.id);
}
