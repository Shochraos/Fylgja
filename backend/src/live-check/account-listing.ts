import type { AccountLabels } from '../banking/fints/ing-account-labels';

function yesNo(value: boolean): string {
  return value ? 'yes' : 'no';
}

export function describeAccount(labels: AccountLabels): string {
  const { position, type, currency, iban, statements, balance, depot, supported, configured } = labels;
  return `account ${position}: type=${type} currency=${currency} iban=${iban} statements=${yesNo(statements)} balance=${yesNo(balance)} depot=${yesNo(depot)} supported=${yesNo(supported)} configured=${configured ?? 'no'}`;
}
