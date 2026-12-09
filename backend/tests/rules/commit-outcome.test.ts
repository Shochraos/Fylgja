import { expect, test } from 'bun:test';
import type { AccountState } from '../../src/banking/account-store';
import { runWithSingleCommit } from '../../src/banking/commit-outcome';
import { ValidationError } from '../../src/banking/fints/checks';

const next: AccountState = { authHalted: true, session: null, committed: null };

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error instanceof ValidationError ? error.reason : error;
  }
}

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
