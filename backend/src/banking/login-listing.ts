import type { LoginState, LoginStore, LoginTransaction, StoreFailure } from './account-store';
import type { FailureReason, ReadResult } from './fints/types';

export type ListingFailure = Exclude<ReadResult, { kind: 'complete' } | { kind: 'incomplete' }>;

export type ListAnswer<T> = { readonly kind: 'listed'; readonly session: string; readonly accounts: readonly T[] } | ListingFailure;

export interface LoginLister<T> {
  listAccounts(previousSession?: string): Promise<ListAnswer<T>>;
}

export type LoginListResult<T> =
  | { readonly kind: 'listed'; readonly accounts: readonly T[] }
  | { readonly kind: 'recoveryRequired'; readonly reason: 'interruptedRun' }
  | { readonly kind: 'authHalted'; readonly reason?: FailureReason }
  | { readonly kind: 'actionRequired'; readonly reason: FailureReason }
  | StoreFailure;

function nextState<T>(loaded: LoginState, answer: ListAnswer<T>): LoginState {
  if (answer.kind === 'listed') return { authHalted: false, session: answer.session };
  if (answer.kind === 'failed' && answer.authRejected) return { authHalted: true, session: loaded.session };
  return loaded;
}

function listResult<T>(answer: ListAnswer<T>): LoginListResult<T> {
  if (answer.kind === 'listed') return { kind: 'listed', accounts: answer.accounts };
  if (answer.kind === 'actionRequired') return { kind: 'actionRequired', reason: answer.reason };
  return answer.authRejected ? { kind: 'authHalted', reason: answer.reason } : { kind: 'failed', reason: answer.reason };
}

async function listUnderLogin<T>(tx: LoginTransaction, lister: LoginLister<T>): Promise<LoginListResult<T>> {
  if (tx.interrupted) return { kind: 'recoveryRequired', reason: 'interruptedRun' };
  if (tx.state.authHalted) return { kind: 'authHalted' };
  await tx.openJournal();
  const answer = await lister.listAccounts(tx.state.session ?? undefined);
  await tx.commit(nextState(tx.state, answer));
  return listResult(answer);
}

export function listLogin<T>(store: LoginStore, loginKey: string, lister: LoginLister<T>): Promise<LoginListResult<T>> {
  return store.withLogin<LoginListResult<T>>(loginKey, (tx) => listUnderLogin(tx, lister));
}
