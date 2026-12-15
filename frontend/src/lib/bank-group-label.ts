import type { Overview } from './dashboard-reads';

// What a bank group on the dashboard is called. A held login has its own
// label; a group without one is named from its bank code until the API names
// banks itself (#57).

type BankGroup = Overview['banks'][number];

const bankNames: Readonly<Record<string, string>> = { '50010517': 'ING' };

/** The login's label; "ING" or "Bank <code>" from the bank code; "Bank login" for a login the user does not hold. */
export function bankGroupLabel(group: BankGroup): string {
  if ('label' in group) return group.label;
  if ('bankCode' in group) return bankNames[group.bankCode] ?? `Bank ${group.bankCode}`;
  return 'Bank login';
}
