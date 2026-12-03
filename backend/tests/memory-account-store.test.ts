import { beforeEach, expect, test } from 'bun:test';
import type { AccountState } from '../src/banking/account-store';
import { ValidationError } from '../src/banking/fints/checks';
import type { ReadAccount } from '../src/banking/fints/types';
import { syncAccount } from '../src/banking/sync';
import { MemoryAccountStore } from './fixtures/memory-account-store';
import { expectSafeDiagnostic } from './fixtures/reason-privacy';

const window = { accountKey: 'state-test-account', from: '2026-01-01', to: '2026-01-31' } as const;
const range = { from: window.from, to: window.to } as const;
const acknowledge = { acknowledgeUnknownOutcome: true } as const;
const read: ReadAccount = async () => ({
  kind: 'complete',
  session: 'fixture-session',
  bookings: [
    {
      bookingDate: '2026-01-11',
      valueDate: '2026-01-12',
      entryStatus: 'booked',
      amountMinor: -155n,
      currency: 'EUR',
      description: 'unique fixture transaction text',
      bankReference: 'unique fixture bank reference',
    },
  ],
  balance: { kind: 'booked', amountMinor: 9_007_199_254_740_993n, currency: 'EUR', observedAt: '2026-01-31T00:00:00.000Z' },
});
const twins: ReadAccount = async (request, session) => {
  const result = await read(request, session);
  if (result.kind !== 'complete') throw new Error('Fixture did not complete');
  return { ...result, bookings: [...result.bookings, ...result.bookings] };
};
const noRead: ReadAccount = async () => {
  throw new Error('Reader must not be called');
};

let store: MemoryAccountStore;

beforeEach(() => {
  store = new MemoryAccountStore(window.accountKey);
});

async function interrupt(
  target: MemoryAccountStore,
  op: (state: AccountState, commit: (next: AccountState) => Promise<void>) => Promise<void>,
) {
  const result = await target.withAccount(window.accountKey, range, async ({ state, commit }) => {
    await op(state, commit);
    throw new Error('Synthetic crash after the reader started');
  });
  expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
}

test('another store on the same account is busy while the lock is held, then the run completes', async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const first = syncAccount(store, window, async (request, session) => {
    entered.resolve();
    await release.promise;
    return read(request, session);
  });
  await entered.promise;
  const other = store.reopen();
  let called = false;
  const sync = await syncAccount(other, window, async () => {
    called = true;
    return read(window);
  });
  const reset = await other.resetAuth(window.accountKey);
  const recovery = await other.recoverInterruptedRun(window.accountKey, acknowledge);
  release.resolve();
  expect({ sync, reset, recovery, called }).toEqual({
    sync: { kind: 'busy' },
    reset: { kind: 'busy' },
    recovery: { kind: 'busy' },
    called: false,
  });
  expect(await first).toMatchObject({ kind: 'complete', added: 1 });
  expect(await syncAccount(other, window, read)).toMatchObject({ kind: 'complete', added: 0 });
});

test('an unfinished run reports recoveryRequired, not busy, for reads and resets', async () => {
  await interrupt(store, async () => {});
  let called = false;
  const sync = await syncAccount(store.reopen(), window, async () => {
    called = true;
    return read(window);
  });
  const reset = await store.resetAuth(window.accountKey);
  expectSafeDiagnostic(sync);
  expectSafeDiagnostic(reset);
  expect({ sync, reset, called }).toEqual({
    sync: { kind: 'recoveryRequired', reason: 'interruptedRun' },
    reset: { kind: 'recoveryRequired', reason: 'interruptedRun' },
    called: false,
  });
});

test('an interrupted reader requires deliberate recovery and a separate auth reset before replay', async () => {
  expect(await syncAccount(store, window, twins)).toMatchObject({ kind: 'complete', added: 2 });
  const before = store.state();
  await interrupt(store, async () => {});
  expectSafeDiagnostic(await syncAccount(store, window, noRead)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
  expectSafeDiagnostic(await store.resetAuth(window.accountKey)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
  expectSafeDiagnostic(await store.recoverInterruptedRun('different-account', acknowledge)).toEqual({
    kind: 'failed',
    reason: 'accountKeyMismatch',
  });
  const noAcknowledgement = JSON.parse('{"acknowledgeUnknownOutcome":false}');
  expectSafeDiagnostic(await store.recoverInterruptedRun(window.accountKey, noAcknowledgement)).toEqual({
    kind: 'failed',
    reason: 'recoveryAcknowledgementRequired',
  });
  expect(store.state()).toEqual(before);

  const recoveries = await Promise.all(
    [store, store.reopen()].map((candidate) => candidate.recoverInterruptedRun(window.accountKey, acknowledge)),
  );
  expect(recoveries.filter(({ kind }) => kind === 'recovered')).toHaveLength(1);
  expect(recoveries.every(({ kind }) => kind === 'recovered' || kind === 'busy' || kind === 'notNeeded')).toBe(true);
  expect(await store.recoverInterruptedRun(window.accountKey, acknowledge)).toEqual({ kind: 'notNeeded' });
  expect(store.state()).toEqual({ ...before, authHalted: true });
  expectSafeDiagnostic(await syncAccount(store, window, noRead)).toEqual({ kind: 'authHalted' });
  expect(await store.resetAuth(window.accountKey)).toEqual({ kind: 'reset' });
  expect(store.state()).toEqual({ ...before, session: null });
  expect(await syncAccount(store, window, twins)).toMatchObject({ kind: 'complete', added: 0 });
});

test('resetAuth with discardSession discards a readable session and keeps the checkpoint, plain resetAuth keeps the session', async () => {
  expect(await syncAccount(store, window, read)).toMatchObject({ kind: 'complete', added: 1 });
  const before = store.state();
  expect(before.session).toBe('fixture-session');
  expect(await store.resetAuth(window.accountKey)).toEqual({ kind: 'reset' });
  expect(store.state()).toEqual(before);
  expect(await store.resetAuth(window.accountKey, { discardSession: true })).toEqual({ kind: 'reset' });
  expect(store.state()).toEqual({ ...before, session: null });
  expect(store.data.runs).toHaveLength(1);
});

test('recovery keeps the previous checkpoint after an interrupted run committed a replacement', async () => {
  expect(await syncAccount(store, window, read)).toMatchObject({ kind: 'complete', added: 1 });
  const before = store.state();
  await interrupt(store, async (state, commit) => {
    await commit({ ...state, authHalted: true, session: null }).catch(() => {});
  });
  expect(store.state()).toEqual(before);
  expect(await store.recoverInterruptedRun(window.accountKey, acknowledge)).toEqual({ kind: 'recovered' });
  expect(store.state()).toEqual({ ...before, authHalted: true });
});

test('an interruption during an auth reset cannot clear the previous rejection', async () => {
  expectSafeDiagnostic(
    await syncAccount(store, window, async () => ({ kind: 'failed', authRejected: true, reason: 'loginRejected' })),
  ).toEqual({
    kind: 'authHalted',
    reason: 'loginRejected',
  });
  expect(await store.recoverInterruptedRun(window.accountKey, acknowledge)).toEqual({ kind: 'notNeeded' });
  expectSafeDiagnostic(await syncAccount(store, window, read)).toEqual({ kind: 'authHalted' });
  await interrupt(store, async (state, commit) => {
    await commit({ ...state, authHalted: false });
  });
  expectSafeDiagnostic(await syncAccount(store, window, read)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
  expect(await store.recoverInterruptedRun(window.accountKey, acknowledge)).toEqual({ kind: 'recovered' });
  expectSafeDiagnostic(await syncAccount(store, window, read)).toEqual({ kind: 'authHalted' });
});

test('a rejected commit returns to the op, writes nothing and finishes the run', async () => {
  expect(await syncAccount(store, window, read)).toMatchObject({ kind: 'complete' });
  const before = store.state();
  store.failNextCommit();
  const outcome = await store.withAccount(window.accountKey, range, async ({ state, commit }) =>
    commit({ ...state, authHalted: true }).then(
      () => 'committed',
      () => 'rejected',
    ),
  );
  expect(outcome).toBe('rejected');
  expect(store.state()).toEqual(before);
  expect(store.data.runs.at(-1)?.result).toBe('rejected');
  expect(await store.withAccount(window.accountKey, range, async ({ state }) => state)).toEqual(before);
});

test('a rejection the op did not wait for fails the run', async () => {
  store.failNextCommit();
  const result = await store.withAccount(window.accountKey, range, async ({ state, commit }) => {
    void commit({ ...state, authHalted: true }).catch(() => {});
    return 'returned early';
  });
  expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
  expect(await store.resetAuth(window.accountKey)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
});

test('a commit must equal what the store reads back', async () => {
  expect(await syncAccount(store, window, read)).toMatchObject({ kind: 'complete' });
  const before = store.state();
  const committed = before.committed;
  const delivery = store.deliveries[0];
  if (!committed || !delivery) throw new Error('expected a committed state');
  const [row] = committed.rows;
  const [booking] = delivery.bookings;
  const delivered = delivery.balance;
  if (!row || !booking || !delivered) throw new Error('expected one row and a balance');
  const cases: [AccountState, typeof delivery | undefined][] = [
    [{ ...before, committed: { ...committed, through: '2026-02-28' } }, undefined],
    [{ ...before, committed: { ...committed, rows: [] } }, delivery],
    [
      { ...before, committed: { ...committed, balance: { ...committed.balance, observedAt: '2026-01-31' } } },
      { ...delivery, balance: { ...delivered, observedAt: '2026-01-31' } },
    ],
    [{ ...before, committed: { ...committed, balance: { ...committed.balance, amountMinor: '1' } } }, delivery],
    [before, { ...delivery, bookings: [{ ...booking, occurrence: 2, id: booking.id.replace(/^./, '0') }] }],
    [{ ...before, committed: { ...committed, rows: [{ ...row, occurrences: [...row.occurrences, ...row.occurrences] }] } }, delivery],
    [{ ...before, committed: null, session: 'kept' }, undefined],
  ];
  for (const [next, sent] of cases) {
    const outcome = await store.withAccount(window.accountKey, range, ({ commit }) =>
      commit(next, sent).then(
        () => 'committed',
        () => 'rejected',
      ),
    );
    expect(outcome).toBe('rejected');
    expect(store.state()).toEqual(before);
  }
  expect(store.data.runs.filter((run) => run.result === 'rejected')).toHaveLength(cases.length);
});

test('a second commit and a commit after the op returned are rejected', async () => {
  let late: ((next: AccountState) => Promise<void>) | undefined;
  const result = await store.withAccount(window.accountKey, range, async ({ state, commit }) => {
    late = commit;
    await commit({ ...state, authHalted: true });
    return commit({ ...state, authHalted: false }).then(
      () => 'second committed',
      () => 'second rejected',
    );
  });
  expect(result).toBe('second rejected');
  expect(await late?.({ authHalted: false, session: null, committed: null }).catch(() => 'late rejected')).toBe('late rejected');
  expect(store.state().authHalted).toBe(true);
});

test('rejects an invalid account key or window before starting a run', async () => {
  expectSafeDiagnostic(await store.resetAuth(' ')).toEqual({ kind: 'failed', reason: 'invalidWindow' });
  expectSafeDiagnostic(await store.recoverInterruptedRun(' ', acknowledge)).toEqual({ kind: 'failed', reason: 'invalidWindow' });
  expect(await store.withAccount(window.accountKey, { from: '2026-02-01', to: '2026-01-01' }, async () => 'ran')).toEqual({
    kind: 'failed',
    reason: 'invalidWindow',
  });
  expect(store.data.runs).toEqual([]);
});

test.each([
  ['a plain error', () => new Error('private op text'), 'stateWriteFailed'],
  ['accountKeyMismatch', () => new ValidationError('accountKeyMismatch'), 'accountKeyMismatch'],
  ['stateUnreadable', () => new ValidationError('stateUnreadable'), 'stateUnreadable'],
  ['sessionUnreadable', () => new ValidationError('sessionUnreadable'), 'sessionUnreadable'],
  ['sessionFormatUnknown', () => new ValidationError('sessionFormatUnknown'), 'sessionFormatUnknown'],
  ['another fixed reason', () => new ValidationError('transportFailed'), 'stateWriteFailed'],
] as const)('an op that throws %s fails with the store reason and leaves the run open', async (_name, error, reason) => {
  const result = await store.withAccount(window.accountKey, range, async () => {
    throw error();
  });
  expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'failed', reason });
  expect(await store.resetAuth(window.accountKey)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
});

test('an invalid profile is refused before the lock, after an invalid key', async () => {
  const invalid = new MemoryAccountStore({ accountKey: window.accountKey, bankCode: '50010517', iban: 'not an iban', currency: 'EUR' });
  expect(await invalid.withAccount(window.accountKey, range, async () => 'ran')).toEqual({ kind: 'failed', reason: 'invalidProfile' });
  expect(await invalid.resetAuth(window.accountKey)).toEqual({ kind: 'failed', reason: 'invalidProfile' });
  expect(await invalid.recoverInterruptedRun(window.accountKey, acknowledge)).toEqual({ kind: 'failed', reason: 'invalidProfile' });
  expect(await invalid.withAccount(' ', range, async () => 'ran')).toEqual({ kind: 'failed', reason: 'invalidWindow' });
  expect(invalid.data.runs).toEqual([]);
});

test('a delivered booking with a known ID updates only its text, digests and last-seen run', async () => {
  expect(await syncAccount(store, window, read)).toMatchObject({ kind: 'complete', added: 1 });
  const delivery = store.deliveries[0];
  const [booking] = delivery?.bookings ?? [];
  if (!delivery || !booking) throw new Error('expected one delivered booking');
  const before = store.state();
  const changed = { ...booking, amountMinor: 1n, valueDate: '2026-01-20', description: 'edited text' };
  const outcome = await store.withAccount(window.accountKey, range, ({ state, commit }) =>
    commit(state, { ...delivery, bookings: [changed], added: 0 }).then(() => 'committed'),
  );
  expect(outcome).toBe('committed');
  expect(store.state()).toEqual(before);
  expect(store.data.bookings.get(booking.id)).toEqual({ ...booking, description: 'edited text', firstSeenRun: 1, lastSeenRun: 2 });
});

test('a delivery outside a run is rejected', async () => {
  expect(await syncAccount(store, window, read)).toMatchObject({ kind: 'complete' });
  const delivery = store.deliveries[0];
  if (!delivery) throw new Error('expected a delivery');
  const outcome = await store.withAccount(window.accountKey, null, ({ state, commit }) =>
    commit(state, delivery).then(
      () => 'committed',
      () => 'rejected',
    ),
  );
  expect(outcome).toBe('rejected');
  expect(store.data.balances).toHaveLength(1);
});

test('a delivery without a balance keeps the latest snapshot and adds none', async () => {
  expect(await syncAccount(store, window, read)).toMatchObject({ kind: 'complete', added: 1 });
  const before = store.state();
  const delivery = store.deliveries[0];
  const [booking] = delivery?.bookings ?? [];
  if (!before.committed || !booking) throw new Error('expected a committed booking');
  const outcome = await store.withAccount(window.accountKey, range, ({ state, commit }) =>
    commit(state, { bookings: [booking], added: 0 }).then(() => 'committed'),
  );
  expect(outcome).toBe('committed');
  expect(store.state()).toEqual(before);
  expect(store.data.balances).toHaveLength(1);
});

test('a delivery without a balance is rejected while no balance is saved', async () => {
  const outcome = await store.withAccount(window.accountKey, range, ({ commit }) =>
    commit(
      {
        authHalted: false,
        session: null,
        committed: {
          window: range,
          through: range.to,
          rows: [],
          balance: { amountMinor: '0', currency: 'EUR', observedAt: '2026-01-31T00:00:00.000Z' },
        },
      },
      { bookings: [], added: 0 },
    ).then(
      () => 'committed',
      () => 'rejected',
    ),
  );
  expect(outcome).toBe('rejected');
  expect(store.data.balances).toHaveLength(0);
  expect(store.data.checkpoint).toBeNull();
});
