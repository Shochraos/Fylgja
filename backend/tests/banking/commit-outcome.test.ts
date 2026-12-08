import { expect, test } from 'bun:test';
import type { AccountState } from '../../src/banking/account-store';
import { type CommitAttempt, runWithSingleCommit } from '../../src/banking/commit-outcome';
import { ValidationError } from '../../src/banking/fints/checks';

const next: AccountState = { authHalted: true, session: null, committed: null };

function attempting(result: CommitAttempt<string>, calls: AccountState[] = []) {
  return async (state: AccountState) => {
    calls.push(state);
    await Promise.resolve();
    return result;
  };
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error instanceof ValidationError ? error.reason : error;
  }
}

test('returns the op value with no commit', async () => {
  expect(await runWithSingleCommit(async () => 'value', attempting({ kind: 'committed', staged: 'x' }))).toEqual({
    value: 'value',
    outcome: { kind: 'none' },
  });
});

test('returns the staged value of a committed attempt', async () => {
  const calls: AccountState[] = [];
  const result = await runWithSingleCommit(
    async (commit) => {
      await commit(next);
      return 'value';
    },
    attempting({ kind: 'committed', staged: 'staged' }, calls),
  );
  expect(result).toEqual({ value: 'value', outcome: { kind: 'committed', staged: 'staged' } });
  expect(calls).toEqual([next]);
});

test('a rejection the op observed returns the op value', async () => {
  const result = await runWithSingleCommit((commit) => failure(commit(next)), attempting({ kind: 'rejected' }));
  expect(result).toEqual({ value: 'stateWriteFailed', outcome: { kind: 'rejected' } });
});

test('a rejection the op did not wait for fails the transaction', async () => {
  const run = runWithSingleCommit(
    async (commit) => {
      void commit(next).catch(() => {});
      return 'early';
    },
    attempting({ kind: 'rejected' }),
  );
  expect(await failure(run)).toBe('stateWriteFailed');
});

test('a lost attempt fails the transaction even if the op observed it', async () => {
  const run = runWithSingleCommit((commit) => failure(commit(next)), attempting({ kind: 'lost' }));
  expect(await failure(run)).toBe('stateWriteFailed');
});

test('an attempt that throws counts as lost', async () => {
  const run = runWithSingleCommit(
    (commit) => failure(commit(next)),
    async () => {
      throw new Error('attempt failed');
    },
  );
  expect(await failure(run)).toBe('stateWriteFailed');
});

test('an op that throws fails with its own error after the attempt settled', async () => {
  let settled = false;
  const thrown = new ValidationError('accountKeyMismatch');
  const run = runWithSingleCommit(
    async (commit) => {
      void commit(next).catch(() => {});
      throw thrown;
    },
    async () => {
      await Bun.sleep(20);
      settled = true;
      return { kind: 'committed', staged: 'x' } as const;
    },
  );
  expect(await failure(run)).toBe('accountKeyMismatch');
  expect(settled).toBe(true);
});

test('a second commit and a commit after the op returned are rejected without an attempt', async () => {
  const calls: AccountState[] = [];
  let late: ((state: AccountState) => Promise<void>) | undefined;
  const result = await runWithSingleCommit(
    async (commit) => {
      late = commit;
      await commit(next);
      return failure(commit(next));
    },
    attempting({ kind: 'committed', staged: 'first' }, calls),
  );
  expect(result).toEqual({ value: 'stateWriteFailed', outcome: { kind: 'committed', staged: 'first' } });
  expect(await failure(late?.(next) ?? Promise.resolve())).toBe('stateWriteFailed');
  expect(calls).toHaveLength(1);
});
