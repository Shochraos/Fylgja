import type { AccountState, Delivery } from './account-store';
import { ValidationError } from './fints/checks';

export type CommitAttempt<T> =
  | { readonly kind: 'committed'; readonly staged: T }
  | { readonly kind: 'rejected' }
  | { readonly kind: 'lost' };
export type CommitOutcome<T> =
  | { readonly kind: 'none' }
  | { readonly kind: 'rejected' }
  | { readonly kind: 'committed'; readonly staged: T };
export type Commit<N = AccountState, D = Delivery> = (next: N, delivery?: D) => Promise<void>;
type Attempt<T, N, D> = (next: N, delivery?: D) => Promise<CommitAttempt<T>>;

const lost = { kind: 'lost' } as const;

function writeFailed(): ValidationError {
  return new ValidationError('stateWriteFailed');
}

export async function runWithSingleCommit<R, T, N = AccountState, D = Delivery>(
  op: (commit: Commit<N, D>) => Promise<R>,
  attempt: Attempt<T, N, D>,
): Promise<{ readonly value: R; readonly outcome: CommitOutcome<T> }> {
  let active = true;
  let settled = false;
  let pending: Promise<CommitAttempt<T>> | undefined;
  const commit: Commit<N, D> = (next, delivery) => {
    if (!active || pending) return Promise.reject(writeFailed());
    const current = attempt(next, delivery).catch(() => lost);
    pending = current;
    void current.finally(() => {
      settled = true;
    });
    return current.then((result) => {
      if (result.kind !== 'committed') throw writeFailed();
    });
  };
  let result: { readonly value: R } | { readonly error: unknown };
  try {
    result = { value: await op(commit) };
  } catch (error) {
    result = { error };
  }
  active = false;
  const observed = settled;
  const outcome = await pending;
  if ('error' in result) throw result.error;
  if (outcome === undefined) return { value: result.value, outcome: { kind: 'none' } };
  if (outcome.kind === 'lost' || (outcome.kind === 'rejected' && !observed)) throw writeFailed();
  return { value: result.value, outcome };
}
