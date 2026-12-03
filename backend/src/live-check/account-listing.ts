import type { LoginStore, LoginTransaction, StoreFailure } from '../banking/account-store';
import type { AccountLabels } from '../banking/fints/ing-account-labels';
import type { AccountListResult, IngConnection } from '../banking/fints/ing-connection';
import { ingBankCode } from '../banking/fints/ing-reader';
import type { FailureReason } from '../banking/fints/types';

export type ListingResult =
  | { readonly kind: 'listed'; readonly accounts: readonly AccountLabels[] }
  | { readonly kind: 'recoveryRequired'; readonly reason: 'interruptedRun' }
  | { readonly kind: 'authHalted'; readonly reason?: FailureReason }
  | { readonly kind: 'actionRequired'; readonly reason: FailureReason }
  | StoreFailure;

type AccountLister = Pick<IngConnection, 'listAccounts'>;

function nextState(tx: LoginTransaction, result: AccountListResult) {
  if (result.kind === 'listed') return { authHalted: false, session: result.session };
  if (result.kind === 'failed' && result.authRejected) return { authHalted: true, session: tx.state.session };
  return tx.state;
}

function listingResult(result: AccountListResult): ListingResult {
  if (result.kind === 'listed') return { kind: 'listed', accounts: result.accounts };
  if (result.kind === 'actionRequired') return result;
  return result.authRejected ? { kind: 'authHalted', reason: result.reason } : { kind: 'failed', reason: result.reason };
}

async function listUnderLogin(tx: LoginTransaction, connection: AccountLister): Promise<ListingResult> {
  if (tx.interrupted) return { kind: 'recoveryRequired', reason: 'interruptedRun' };
  if (tx.state.authHalted) return { kind: 'authHalted' };
  await tx.openJournal();
  const result = await connection.listAccounts(tx.state.session ?? undefined);
  await tx.commit(nextState(tx, result));
  return listingResult(result);
}

export function listAccounts(store: LoginStore, connection: AccountLister): Promise<ListingResult> {
  return store.withLogin<ListingResult>(ingBankCode, (tx) => listUnderLogin(tx, connection));
}

function yesNo(value: boolean): string {
  return value ? 'yes' : 'no';
}

export function describeAccount(labels: AccountLabels): string {
  const { position, type, currency, iban, statements, balance, depot, supported, configured } = labels;
  return `account ${position}: type=${type} currency=${currency} iban=${iban} statements=${yesNo(statements)} balance=${yesNo(balance)} depot=${yesNo(depot)} supported=${yesNo(supported)} configured=${configured ?? 'no'}`;
}
