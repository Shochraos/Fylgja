import { beforeEach, expect, test } from 'bun:test';
import type { AccountState, Delivery } from '../../src/banking/account-store';
import { ValidationError } from '../../src/banking/fints/checks';
import type { PendingEntry, ReadAccount } from '../../src/banking/fints/types';
import { syncAccount } from '../../src/banking/sync';
import { emptyBankData, MemoryAccountStore } from '../fixtures/memory-account-store';
import { expectSafeDiagnostic } from '../fixtures/reason-privacy';

const window = { accountKey: 'state-test-account', from: '2026-01-01', to: '2026-01-31' } as const;
const loginKey = '50010517';
const range = { from: window.from, to: window.to } as const;
const acknowledge = { acknowledgeUnknownOutcome: true } as const;
const read: ReadAccount = async (request) => ({
  kind: 'complete',
  session: 'fixture-session',
  pending: [],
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
  closingBalance: { day: request.to, amountMinor: 9_007_199_254_740_993n, currency: 'EUR' },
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
  const reset = await other.resetAuth(loginKey);
  const recovery = await other.recoverInterruptedRun(loginKey, acknowledge);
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
  const reset = await store.resetAuth(loginKey);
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
  expectSafeDiagnostic(await store.resetAuth(loginKey)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
  expectSafeDiagnostic(await store.recoverInterruptedRun('different-account', acknowledge)).toEqual({
    kind: 'failed',
    reason: 'accountKeyMismatch',
  });
  const noAcknowledgement = JSON.parse('{"acknowledgeUnknownOutcome":false}');
  expectSafeDiagnostic(await store.recoverInterruptedRun(loginKey, noAcknowledgement)).toEqual({
    kind: 'failed',
    reason: 'recoveryAcknowledgementRequired',
  });
  expect(store.state()).toEqual(before);

  const recoveries = await Promise.all([store, store.reopen()].map((candidate) => candidate.recoverInterruptedRun(loginKey, acknowledge)));
  expect(recoveries.filter(({ kind }) => kind === 'recovered')).toHaveLength(1);
  expect(recoveries.every(({ kind }) => kind === 'recovered' || kind === 'busy' || kind === 'notNeeded')).toBe(true);
  expect(await store.recoverInterruptedRun(loginKey, acknowledge)).toEqual({ kind: 'notNeeded' });
  expect(store.state()).toEqual({ ...before, authHalted: true });
  expectSafeDiagnostic(await syncAccount(store, window, noRead)).toEqual({ kind: 'authHalted' });
  expect(await store.resetAuth(loginKey)).toEqual({ kind: 'reset' });
  expect(store.state()).toEqual({ ...before, session: null });
  expect(await syncAccount(store, window, twins)).toMatchObject({ kind: 'complete', added: 0 });
});

test('resetAuth with discardSession discards a readable session and keeps the checkpoint, plain resetAuth keeps the session', async () => {
  expect(await syncAccount(store, window, read)).toMatchObject({ kind: 'complete', added: 1 });
  const before = store.state();
  expect(before.session).toBe('fixture-session');
  expect(await store.resetAuth(loginKey)).toEqual({ kind: 'reset' });
  expect(store.state()).toEqual(before);
  expect(await store.resetAuth(loginKey, { discardSession: true })).toEqual({ kind: 'reset' });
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
  expect(await store.recoverInterruptedRun(loginKey, acknowledge)).toEqual({ kind: 'recovered' });
  expect(store.state()).toEqual({ ...before, authHalted: true });
});

test('an interruption during an auth reset cannot clear the previous rejection', async () => {
  expectSafeDiagnostic(
    await syncAccount(store, window, async () => ({ kind: 'failed', authRejected: true, reason: 'loginRejected' })),
  ).toEqual({
    kind: 'authHalted',
    reason: 'loginRejected',
  });
  expect(await store.recoverInterruptedRun(loginKey, acknowledge)).toEqual({ kind: 'notNeeded' });
  expectSafeDiagnostic(await syncAccount(store, window, read)).toEqual({ kind: 'authHalted' });
  await interrupt(store, async (state, commit) => {
    await commit({ ...state, authHalted: false });
  });
  expectSafeDiagnostic(await syncAccount(store, window, read)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
  expect(await store.recoverInterruptedRun(loginKey, acknowledge)).toEqual({ kind: 'recovered' });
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
  expect(await store.resetAuth(loginKey)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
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
  expect(await store.resetAuth(loginKey)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
});

test('an invalid profile is refused before the lock, after an invalid key', async () => {
  const invalid = new MemoryAccountStore({ accountKey: window.accountKey, bankCode: '50010517', iban: 'not an iban', currency: 'EUR' });
  expect(await invalid.withAccount(window.accountKey, range, async () => 'ran')).toEqual({ kind: 'failed', reason: 'invalidProfile' });
  expect(await invalid.resetAuth(loginKey)).toEqual({ kind: 'failed', reason: 'invalidProfile' });
  expect(await invalid.recoverInterruptedRun(loginKey, acknowledge)).toEqual({ kind: 'failed', reason: 'invalidProfile' });
  expect(await invalid.withAccount(' ', range, async () => 'ran')).toEqual({ kind: 'failed', reason: 'invalidWindow' });
  expect({ logins: invalid.bank.logins.size, accounts: invalid.bank.accounts.size }).toEqual({ logins: 0, accounts: 0 });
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

test('a delivery whose closing day is not the run window end is refused and saves nothing', async () => {
  expect(await syncAccount(store, window, read)).toMatchObject({ kind: 'complete' });
  const delivery = store.deliveries[0];
  if (!delivery?.closingBalance) throw new Error('expected a delivery with a closing balance');
  const before = structuredClone({ ...store.data, held: false, runs: [] });
  const state = store.state();
  const commitClosing = (day: string) =>
    store.withAccount(window.accountKey, range, ({ state: current, commit }) =>
      commit(current, { ...delivery, closingBalance: { ...delivery.closingBalance, day } } as Delivery).then(
        () => 'committed',
        () => 'rejected',
      ),
    );
  expect(await commitClosing('2026-01-30')).toBe('rejected');
  expect(structuredClone({ ...store.data, held: false, runs: [] })).toEqual(before);
  expect(store.state()).toEqual(state);
  expect(store.data.runs.at(-1)?.result).toBe('rejected');
  expect(await commitClosing(window.to)).toBe('committed');
  expect(store.data.closingBalances.map((closing) => closing.day)).toEqual([window.to, window.to]);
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

const held: PendingEntry = {
  bookingDate: '2026-01-30',
  valueDate: '2026-01-31',
  amountMinor: -2500n,
  currency: 'EUR',
  bankReference: 'fixture pending reference',
  description: 'fixture pending text',
};
const queued: PendingEntry = { bookingDate: '2026-02-01', amountMinor: 300n, currency: 'EUR' };

async function bookedDelivery(): Promise<Delivery> {
  expect(await syncAccount(store, window, read)).toMatchObject({ kind: 'complete', added: 1 });
  const delivery = store.deliveries[0];
  if (!delivery) throw new Error('expected a delivery');
  const { pending: _pending, ...rest } = delivery;
  return { ...rest, added: 0 };
}

function deliver(delivery: Delivery | undefined): Promise<string | object> {
  return store.withAccount(window.accountKey, range, ({ state, commit }) =>
    commit(state, delivery).then(
      () => 'committed',
      () => 'rejected',
    ),
  );
}

test('a committed delivery replaces the pending rows, an empty list clears them and a delivery without pending leaves them', async () => {
  const delivery = await bookedDelivery();
  expect(store.data.pending).toEqual([]);
  expect(await deliver({ ...delivery, pending: [held, queued] })).toBe('committed');
  expect(store.data.pending).toEqual([held, queued]);
  expect(await deliver({ ...delivery, pending: [queued] })).toBe('committed');
  expect(store.data.pending).toEqual([queued]);
  expect(await deliver(delivery)).toBe('committed');
  expect(await deliver(undefined)).toBe('committed');
  expect(store.data.pending).toEqual([queued]);
  expect(await deliver({ ...delivery, pending: [] })).toBe('committed');
  expect(store.data.pending).toEqual([]);
});

test('stored pending rows are frozen copies with only the known fields', async () => {
  const delivery = await bookedDelivery();
  const extra = { ...held, entryStatus: 'pending', note: 'fixture extra field' } as PendingEntry;
  const sent = [extra];
  expect(await deliver({ ...delivery, pending: sent })).toBe('committed');
  sent.push(queued);
  expect(store.data.pending).toEqual([held]);
  expect(Object.isFrozen(store.data.pending) && store.data.pending.every((entry) => Object.isFrozen(entry))).toBe(true);
});

test.each(['rejected', 'lost'] as const)('a %s commit leaves the pending rows', async (failure) => {
  const delivery = await bookedDelivery();
  expect(await deliver({ ...delivery, pending: [held] })).toBe('committed');
  store.failNextCommit(failure);
  await deliver({ ...delivery, pending: [queued] });
  expect(store.data.pending).toEqual([held]);
});

test('a commit rejected because the state does not read back leaves the pending rows', async () => {
  const delivery = await bookedDelivery();
  expect(await deliver({ ...delivery, pending: [held] })).toBe('committed');
  const outcome = await store.withAccount(window.accountKey, range, ({ state, commit }) =>
    commit({ ...state, committed: state.committed && { ...state.committed, rows: [] } }, { ...delivery, pending: [queued] }).then(
      () => 'committed',
      () => 'rejected',
    ),
  );
  expect(outcome).toBe('rejected');
  expect(store.data.pending).toEqual([held]);
});

test('a run that does not complete leaves the pending rows', async () => {
  const delivery = await bookedDelivery();
  expect(await deliver({ ...delivery, pending: [held] })).toBe('committed');
  expectSafeDiagnostic(await syncAccount(store, window, async () => ({ kind: 'incomplete', reason: 'pendingIncomplete' }))).toEqual({
    kind: 'incomplete',
    reason: 'pendingIncomplete',
  });
  expect(store.data.pending).toEqual([held]);
});

test.each([
  ['another currency', [{ ...held, currency: 'USD' }]],
  ['an invalid currency', [{ ...held, currency: 'EURO' }]],
  ['no date', [{ amountMinor: 1n, currency: 'EUR' }]],
  ['a number amount', [{ ...held, amountMinor: 1 }]],
  ['an invalid booking date', [{ ...held, bookingDate: '2026-02-30' }]],
  ['an invalid value date', [{ ...queued, valueDate: '20260201' }]],
  ['a number description', [{ ...held, description: 1 }]],
  ['a number bank reference', [{ ...held, bankReference: 1 }]],
  ['a null entry', [held, null]],
  ['a pending object', { 0: held }],
] as const)('a delivery with pending rows with %s is rejected and leaves the stored ones', async (_name, pending) => {
  const delivery = await bookedDelivery();
  expect(await deliver({ ...delivery, pending: [queued] })).toBe('committed');
  const before = store.state();
  expect(await deliver({ ...delivery, pending: pending as unknown as readonly PendingEntry[] })).toBe('rejected');
  expect(store.data.pending).toEqual([queued]);
  expect(store.state()).toEqual(before);
  expect(store.data.runs.at(-1)?.result).toBe('rejected');
});

const first = { accountKey: window.accountKey as string, bankCode: loginKey, iban: 'DE02500105170000000000', currency: 'EUR' };
const second = { ...first, accountKey: 'state-test-second', iban: 'DE89370400440532013000' };
const otherLogin = '12030000';
const otherLoginAccount = { accountKey: 'state-test-other-login', bankCode: otherLogin, iban: 'DE02120300000000202051', currency: 'EUR' };

function halt(target: MemoryAccountStore, accountKey: string) {
  return target.withAccount(accountKey, null, async ({ state, commit }) => {
    await commit({ ...state, authHalted: true });
    return 'halted';
  });
}

test('two accounts of one login share the auth halt and the session', async () => {
  const login = new MemoryAccountStore([first, second]);
  expect(await syncAccount(login, window, read)).toMatchObject({ kind: 'complete', added: 1 });
  expect(login.state(second.accountKey)).toEqual({ authHalted: false, session: 'fixture-session', committed: null });
  expect(await halt(login, second.accountKey)).toBe('halted');
  expect(login.state(first.accountKey)).toMatchObject({ authHalted: true, session: 'fixture-session' });
  expect(await login.withLogin(loginKey, async (tx) => tx.state)).toEqual({ authHalted: true, session: 'fixture-session' });
  expect([...login.bank.logins.keys()]).toEqual([loginKey]);
  expect(login.account(first.accountKey).login).toBe(login.account(second.accountKey).login);
});

test('withLogin holds the login lock: another store is busy, the same store still runs its accounts', async () => {
  const holder = new MemoryAccountStore([first, second]);
  const other = holder.reopen();
  let called = false;
  const result = await holder.withLogin(loginKey, async (tx) => {
    const seen = {
      account: await other.withAccount(second.accountKey, range, async () => {
        called = true;
      }),
      login: await other.withLogin(loginKey, async () => 'ran'),
      reset: await other.resetAuth(loginKey),
      recovery: await other.recoverInterruptedRun(loginKey, acknowledge),
    };
    const sync = await syncAccount(holder, window, read);
    const session = await holder.withAccount(second.accountKey, null, async (inner) => inner.state.session);
    return { seen, sync: sync.kind, session, state: tx.state, interrupted: tx.interrupted };
  });
  expect(result).toEqual({
    seen: { account: { kind: 'busy' }, login: { kind: 'busy' }, reset: { kind: 'busy' }, recovery: { kind: 'busy' } },
    sync: 'complete',
    session: 'fixture-session',
    state: { authHalted: false, session: null },
    interrupted: false,
  });
  expect(called).toBe(false);
  expect(holder.account(second.accountKey).runs).toEqual([]);
});

test('interrupted is true when any account of the login has an unfinished run', async () => {
  const login = new MemoryAccountStore([first, second]);
  expect(await login.withLogin(loginKey, async (tx) => tx.interrupted)).toBe(false);
  const crashed = await login.withAccount(second.accountKey, range, async () => {
    throw new Error('Synthetic crash after the reader started');
  });
  expectSafeDiagnostic(crashed as { kind: string }).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
  expect(await login.withLogin(loginKey, async (tx) => tx.interrupted)).toBe(true);
  expect(await login.resetAuth(loginKey)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
  const empty = new MemoryAccountStore([], login.bank, undefined, loginKey);
  expect(await empty.withLogin(loginKey, async (tx) => tx.interrupted)).toBe(true);
});

test('saveSession returns halted after an account transaction set the halt, otherwise saves the session', async () => {
  const login = new MemoryAccountStore([first, second]);
  const refused = await login.withLogin(loginKey, async (tx) => {
    expect(await halt(login, first.accountKey)).toBe('halted');
    return tx.saveSession('fresh-session');
  });
  expect(refused).toBe('halted');
  expect(await login.withLogin(loginKey, async (tx) => tx.state)).toEqual({ authHalted: true, session: null });
  expect(await login.resetAuth(loginKey)).toEqual({ kind: 'reset' });
  expect(await login.withLogin(loginKey, (tx) => tx.saveSession('fresh-session'))).toBe('saved');
  expect(login.state(second.accountKey)).toEqual({ authHalted: false, session: 'fresh-session', committed: null });
  const twice = await login.withLogin(loginKey, async (tx) => {
    await tx.saveSession('third-session');
    return tx.commit({ authHalted: true, session: null }).then(
      () => 'second committed',
      () => 'second rejected',
    );
  });
  expect(twice).toBe('second rejected');
  expect(await login.withLogin(loginKey, async (tx) => tx.state)).toEqual({ authHalted: false, session: 'third-session' });
});

test('a login commit is single-use, checked and rolled back when the op throws', async () => {
  const login = new MemoryAccountStore([first, second]);
  const invalid = await login.withLogin(loginKey, (tx) =>
    tx.commit({ authHalted: 'yes', session: null } as unknown as { authHalted: boolean; session: null }).then(
      () => 'committed',
      () => 'rejected',
    ),
  );
  expect(invalid).toBe('rejected');
  const thrown = await login.withLogin(loginKey, async (tx) => {
    await tx.commit({ authHalted: true, session: 'login-session' });
    throw new Error('private op text');
  });
  expectSafeDiagnostic(thrown as { kind: string }).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
  expect(await login.withLogin(loginKey, async (tx) => tx.state)).toEqual({ authHalted: false, session: null });
  login.failNextCommit('lost');
  const lost = await login.withLogin(loginKey, (tx) => tx.commit({ authHalted: true, session: null }).catch(() => 'observed'));
  expectSafeDiagnostic(lost as { kind: string }).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
  const twice = await login.withLogin(loginKey, async (tx) => {
    await tx.commit({ authHalted: true, session: 'login-session' });
    return tx.commit({ authHalted: false, session: null }).then(
      () => 'second committed',
      () => 'second rejected',
    );
  });
  expect(twice).toBe('second rejected');
  expect(login.state(first.accountKey)).toEqual({ authHalted: true, session: 'login-session', committed: null });
});

test('recoverInterruptedRun closes the unfinished runs of every account of the login and halts the login', async () => {
  const login = new MemoryAccountStore([first, second]);
  expect(await syncAccount(login, window, read)).toMatchObject({ kind: 'complete' });
  await login.withAccount(first.accountKey, range, async () => {
    throw new Error('Synthetic crash');
  });
  login.account(second.accountKey).runs.push({ window: range, result: null });
  expect(await login.recoverInterruptedRun(loginKey, acknowledge)).toEqual({ kind: 'recovered' });
  expect(await login.recoverInterruptedRun(loginKey, acknowledge)).toEqual({ kind: 'notNeeded' });
  expect(login.account(first.accountKey).runs.map((run) => run.result)).toEqual(['complete', 'interrupted']);
  expect(login.account(second.accountKey).runs.map((run) => run.result)).toEqual(['interrupted']);
  expect(login.state(first.accountKey).authHalted).toBe(true);
  expect(login.state(second.accountKey).authHalted).toBe(true);
});

test('resetAuth works per login and leaves another login halted', async () => {
  const login = new MemoryAccountStore([first, second]);
  const other = new MemoryAccountStore([otherLoginAccount], login.bank);
  expect(await syncAccount(login, window, read)).toMatchObject({ kind: 'complete' });
  const before = login.state(first.accountKey);
  expect(await halt(login, second.accountKey)).toBe('halted');
  expect(await halt(other, otherLoginAccount.accountKey)).toBe('halted');
  expect(await login.resetAuth(otherLogin)).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
  expect(await login.resetAuth(loginKey)).toEqual({ kind: 'reset' });
  expect(login.state(first.accountKey)).toEqual({ ...before, session: null });
  expect(login.state(second.accountKey).authHalted).toBe(false);
  expect(other.state(otherLoginAccount.accountKey).authHalted).toBe(true);
});

test('a new session key gives sessionUnreadable for every account of the login until one resetAuth clears it', async () => {
  const login = new MemoryAccountStore([first, second]);
  expect(await syncAccount(login, window, read)).toMatchObject({ kind: 'complete' });
  expect(await syncAccount(login, { ...window, accountKey: second.accountKey }, read)).toMatchObject({ kind: 'complete' });
  const firstBefore = login.state(first.accountKey);
  const secondBefore = login.state(second.accountKey);
  const rekeyed = new MemoryAccountStore([first, second], login.bank, 'another-session-key');
  for (const accountKey of [first.accountKey, second.accountKey]) {
    expectSafeDiagnostic((await rekeyed.withAccount(accountKey, range, async () => 'ran')) as { kind: string }).toEqual({
      kind: 'failed',
      reason: 'sessionUnreadable',
    });
  }
  expect(await rekeyed.withLogin(loginKey, async () => 'ran')).toEqual({ kind: 'failed', reason: 'sessionUnreadable' });
  expect(await rekeyed.resetAuth(loginKey)).toEqual({ kind: 'reset' });
  expect(rekeyed.state(first.accountKey)).toEqual({ ...firstBefore, session: null });
  expect(rekeyed.state(second.accountKey)).toEqual({ ...secondBefore, session: null });
  expect(await rekeyed.resetAuth(loginKey)).toEqual({ kind: 'reset' });
  expect(rekeyed.login).toMatchObject({ authHalted: false, session: null, sessionKey: null });
});

test('constructor misuse gives invalidProfile for every operation', async () => {
  const misuses: [string, readonly (typeof first)[], string | undefined][] = [
    ['duplicate account keys', [first, { ...second, accountKey: first.accountKey }], undefined],
    ['mixed bank codes', [first, otherLoginAccount], undefined],
    ['login bank code differs from the accounts', [first], otherLogin],
    ['empty list without a login bank code', [], undefined],
    ['malformed login bank code', [], '5001051'],
  ];
  const invalid = { kind: 'failed', reason: 'invalidProfile' } as const;
  for (const [name, accounts, loginBankCode] of misuses) {
    const bank = emptyBankData();
    const misused = new MemoryAccountStore(accounts, bank, undefined, loginBankCode);
    const outcomes = {
      account: await misused.withAccount(first.accountKey, range, async () => 'ran'),
      login: await misused.withLogin(loginKey, async () => 'ran'),
      reset: await misused.resetAuth(loginKey),
      recovery: await misused.recoverInterruptedRun(loginKey, acknowledge),
    };
    expect({ name, outcomes }).toEqual({ name, outcomes: { account: invalid, login: invalid, reset: invalid, recovery: invalid } });
    expect({ name, logins: bank.logins.size, accounts: bank.accounts.size }).toEqual({ name, logins: 0, accounts: 0 });
  }
});

test('an empty account list with a login bank code allows only the login operations', async () => {
  const login = new MemoryAccountStore([], undefined, undefined, loginKey);
  expect(await login.withLogin(loginKey, async (tx) => ({ state: tx.state, interrupted: tx.interrupted }))).toEqual({
    state: { authHalted: false, session: null },
    interrupted: false,
  });
  expect(await login.withLogin(otherLogin, async () => 'ran')).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
  expect(await login.recoverInterruptedRun(otherLogin, acknowledge)).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
  expect(await login.withLogin(' ', async () => 'ran')).toEqual({ kind: 'failed', reason: 'invalidWindow' });
  expect(await login.resetAuth(loginKey)).toEqual({ kind: 'reset' });
  expect(await login.recoverInterruptedRun(loginKey, acknowledge)).toEqual({ kind: 'notNeeded' });
  expect(await login.withAccount(first.accountKey, null, async () => 'ran')).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
  expect([...login.bank.accounts.keys()]).toEqual([]);
});

test('a stored account that belongs to another login gives accountKeyMismatch', async () => {
  const other = new MemoryAccountStore([{ ...first, bankCode: otherLogin, iban: otherLoginAccount.iban }]);
  const login = new MemoryAccountStore([first], other.bank);
  expect(await login.withAccount(first.accountKey, range, async () => 'ran')).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
  expect(login.account(first.accountKey).runs).toEqual([]);
});

test('a new account key for an IBAN another account of the login already has gives accountKeyMismatch and writes nothing', async () => {
  const login = new MemoryAccountStore([first]);
  expect(await syncAccount(login, window, read)).toMatchObject({ kind: 'complete', added: 1 });
  const renamed = new MemoryAccountStore([{ ...first, accountKey: 'state-test-renamed' }], login.bank);
  let called = false;
  const outcomes = {
    account: await renamed.withAccount('state-test-renamed', range, async () => {
      called = true;
    }),
    login: await renamed.withLogin(loginKey, async () => {
      called = true;
    }),
  };
  const mismatch = { kind: 'failed', reason: 'accountKeyMismatch' } as const;
  expect({ outcomes, called }).toEqual({ outcomes: { account: mismatch, login: mismatch }, called: false });
  expect([...login.bank.accounts.keys()]).toEqual([first.accountKey]);
  expect(login.account(first.accountKey).runs.map((run) => run.result)).toEqual(['complete']);
  expect(login.account(first.accountKey).bookings.size).toBe(1);
});

test.each([
  [
    'an open login journal',
    async (login: MemoryAccountStore) => {
      await login.withLogin(loginKey, async (tx) => {
        await tx.openJournal();
        throw new Error('Synthetic crash after the bank call');
      });
    },
  ],
  [
    'an unfinished run of another account',
    async (login: MemoryAccountStore) => {
      await login.withAccount(second.accountKey, range, async () => {
        throw new Error('Synthetic crash after the reader started');
      });
    },
  ],
] as const)('withAccount outside a login op returns recoveryRequired after %s without calling the op', async (_name, interrupt) => {
  const login = new MemoryAccountStore([first, second]);
  await interrupt(login);
  let called = false;
  const result = await login.withAccount(first.accountKey, range, async () => {
    called = true;
  });
  expectSafeDiagnostic(result as { kind: string }).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
  expect({ called, runs: login.account(first.accountKey).runs }).toEqual({ called: false, runs: [] });
  expect(await syncAccount(login.reopen(), window, noRead)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
});
