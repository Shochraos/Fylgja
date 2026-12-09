import { beforeEach, expect, test } from 'bun:test';
import { fakeIng, privateCanary } from '../../src/banking/fints/fake-ing-bank';
import type { ReadAccount, ReadResult, ReadWindow } from '../../src/banking/fints/types';
import type { SyncResult } from '../../src/banking/sync';
import { syncAccount } from '../../src/banking/sync';
import { syncWindow } from '../../src/banking/sync-window';
import { MemoryAccountStore } from '../fixtures/memory-account-store';
import { expectSafeDiagnostic } from '../fixtures/reason-privacy';
import {
  balance,
  confirmed,
  january,
  lastResult,
  later,
  loginKey,
  persisted,
  purchase,
  reader,
  reserved,
  undated,
  withClosing,
} from '../fixtures/sync-reads';

let store: MemoryAccountStore;

beforeEach(() => {
  store = new MemoryAccountStore(january.accountKey);
});

const saved = (from: MemoryAccountStore = store) => persisted(from);
const lastRun = (from: MemoryAccountStore = store) => lastResult(from);

test('an auth halt is committed without a delivery', async () => {
  expect(await syncAccount(store, january, reader([purchase]))).toMatchObject({ kind: 'complete' });
  const committed = store.state().committed;
  expectSafeDiagnostic(
    await syncAccount(store, january, async () => ({ kind: 'failed', authRejected: true, reason: 'loginRejected' })),
  ).toEqual({
    kind: 'authHalted',
    reason: 'loginRejected',
  });
  expect(store.attempts).toHaveLength(1);
  expect(lastRun()).toBe('stateUpdated');
  expect(store.state()).toEqual({ authHalted: true, session: 'session-v1', committed });
});

test('a rejected auth halt leaves the run unfinished so recovery halts authentication', async () => {
  store.failNextCommit();
  expectSafeDiagnostic(
    await syncAccount(store, january, async () => ({ kind: 'failed', authRejected: true, reason: 'loginRejected' })),
  ).toEqual({
    kind: 'failed',
    reason: 'stateWriteFailed',
  });
  expect(store.state().authHalted).toBe(false);
  let called = false;
  const read: ReadAccount = async (window) => {
    called = true;
    return reader([purchase])(window);
  };
  expect(await syncAccount(store.reopen(), january, read)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
  expect(called).toBe(false);
  expect(await store.recoverInterruptedRun(loginKey, { acknowledgeUnknownOutcome: true })).toEqual({ kind: 'recovered' });
  expectSafeDiagnostic(await syncAccount(store, january, read)).toEqual({ kind: 'authHalted' });
  expect(called).toBe(false);
});

test('outcomes other than complete never deliver', async () => {
  expect(await syncAccount(store, january, reader([purchase]))).toMatchObject({ kind: 'complete' });
  const outcomes: [ReadAccount, SyncResult][] = [
    [async () => ({ kind: 'actionRequired', reason: 'approvalRequired' }), { kind: 'actionRequired', reason: 'approvalRequired' }],
    [async () => ({ kind: 'incomplete', reason: 'statementSequenceBroken' }), { kind: 'incomplete', reason: 'statementSequenceBroken' }],
    [async () => ({ kind: 'failed', authRejected: false, reason: 'transportFailed' }), { kind: 'failed', reason: 'transportFailed' }],
    [reader([]), { kind: 'ambiguous', reason: 'committedBookingMissing' }],
    [
      async () => ({ kind: 'failed', authRejected: true, reason: 'initializationRefused' }),
      { kind: 'authHalted', reason: 'initializationRefused' },
    ],
    [reader([purchase]), { kind: 'authHalted' }],
  ];
  for (const [read, expected] of outcomes) {
    expectSafeDiagnostic(await syncAccount(store, january, read)).toEqual(expected);
  }
  expect(store.attempts).toHaveLength(1);
});

test.each([
  ['a missing pending list', undefined],
  ['a null pending list', null],
  ['a pending object', { 0: reserved }],
  ['a null entry', [null]],
  ['an entry without dates', [{ amountMinor: -1n, currency: 'EUR', description: privateCanary }]],
  ['a number amount', [{ ...reserved, amountMinor: -1999 }]],
  ['a string amount', [{ ...reserved, amountMinor: '-1999' }]],
  ['an invalid booking date', [{ ...reserved, bookingDate: '2026-02-30' }]],
  ['an invalid value date', [{ ...undated, valueDate: '20260202' }]],
  ['a null booking date', [{ ...undated, bookingDate: null }]],
  ['an invalid currency', [{ ...reserved, currency: 'euro' }]],
  ['a number description', [{ ...reserved, description: 7 }]],
  ['a number bank reference', [{ ...reserved, bankReference: 7 }]],
] as const)('a complete read with %s is invalid and commits nothing', async (_name, pending) => {
  expect(await syncAccount(store, january, async () => confirmed([purchase], 'session-v1', balance.observedAt, [reserved]))).toMatchObject({
    kind: 'complete',
  });
  const before = saved();
  const { pending: _valid, ...withoutPending } = {
    kind: 'complete',
    bookings: [purchase, later],
    pending: [],
    balance,
    closingBalance: { day: january.to, amountMinor: balance.amountMinor, currency: 'EUR' },
    session: 'session-v2',
  } as const;
  const read = pending === undefined ? withoutPending : { ...withoutPending, pending };
  const result = await syncAccount(store, january, async () => read as unknown as ReadResult);
  expectSafeDiagnostic(result).toEqual({ kind: 'incomplete', reason: 'readResultInvalid' });
  expect(JSON.stringify(result)).not.toContain(privateCanary);
  expect(saved()).toEqual(before);
  expect(store.data.pending).toEqual([reserved]);
  expect(lastRun()).toBe('noChange');
});

async function expectNothingSaved(read: ReadAccount) {
  expect(await syncAccount(store, january, reader([purchase]))).toMatchObject({ kind: 'complete' });
  const before = saved();
  const checkpoint = store.state().committed;
  const deliveries = store.deliveries.length;
  const result = await syncAccount(store, january, read);
  expectSafeDiagnostic(result).toEqual({ kind: 'incomplete', reason: 'readResultInvalid' });
  expect(saved()).toEqual(before);
  expect(store.state().committed).toEqual(checkpoint);
  expect(store.data.bookings.size).toBe(1);
  expect(store.deliveries).toHaveLength(deliveries);
  expect(lastRun()).toBe('noChange');
}

const missing = Symbol('missing closing balance');

test.each([
  ['missing', missing],
  ['on another day than the window end', { day: '2026-01-30', amountMinor: balance.amountMinor, currency: 'EUR' }],
  ['in another currency than the booked balance', { day: january.to, amountMinor: balance.amountMinor, currency: 'USD' }],
  ['null', null],
  ['a list', [january.to, balance.amountMinor, 'EUR']],
  ['on an invalid day', { day: '2026-02-30', amountMinor: 1n, currency: 'EUR' }],
  ['after the window end', { day: '2026-02-01', amountMinor: 1n, currency: 'EUR' }],
  ['a number amount', { day: january.to, amountMinor: 1, currency: 'EUR' }],
  ['a string amount', { day: january.to, amountMinor: '1', currency: 'EUR' }],
  ['an oversized amount', { day: january.to, amountMinor: 10n ** 200n, currency: 'EUR' }],
  ['in a lower-case currency', { day: january.to, amountMinor: 1n, currency: 'eur' }],
  ['without currency', { day: january.to, amountMinor: 1n }],
] as const)('a complete read whose closing balance is %s is incomplete and saves nothing', async (_name, closingBalance) => {
  if (closingBalance !== missing) return expectNothingSaved(withClosing(closingBalance));
  const { closingBalance: _closing, ...withoutClosing } = confirmed([purchase, later], 'session-v2') as Extract<
    ReadResult,
    { kind: 'complete' }
  >;
  return expectNothingSaved(async () => withoutClosing as unknown as ReadResult);
});

test('unconfirmed and malformed reads cannot commit a new snapshot', async () => {
  expect(await syncAccount(store, january, reader([purchase]))).toMatchObject({ kind: 'complete' });
  const before = saved();
  const cases: ReadResult[] = [
    { kind: 'actionRequired', reason: 'approvalRequired' },
    { kind: 'incomplete', reason: 'statementUnbalanced' },
    { kind: 'failed', authRejected: false, reason: 'transportFailed' },
    confirmed([purchase], 'session\nwire-message'),
    confirmed([{ ...purchase, bookingDate: '2026-02-01' }]),
    {
      kind: 'complete',
      bookings: [purchase],
      pending: [],
      balance: { ...balance, observedAt: '2026-02-30' },
      closingBalance: { day: january.to, amountMinor: balance.amountMinor, currency: 'EUR' },
      session: 'session-v2',
    },
  ];
  for (const result of cases) {
    const synced = await syncAccount(store, january, async () => result);
    expectSafeDiagnostic(synced);
    if (result.kind === 'complete') {
      expectSafeDiagnostic(synced).toEqual({ kind: 'incomplete', reason: 'readResultInvalid' });
    } else {
      expect(synced.kind).toBe(result.kind);
      expect(synced).toHaveProperty('reason', result.reason);
    }
    expect(saved()).toEqual(before);
    expect(lastRun()).toBe('noChange');
  }
});

test('a throwing reader fails and finishes its run', async () => {
  expect(await syncAccount(store, january, reader([purchase]))).toMatchObject({ kind: 'complete' });
  const before = saved();
  expectSafeDiagnostic(
    await syncAccount(store, january, async () => {
      throw new Error(`${privateCanary} ${fakeIng.pin} ${fakeIng.userId} ${fakeIng.iban} ${purchase.amountMinor}`);
    }),
  ).toEqual({ kind: 'failed', reason: 'readerThrew' });
  expect(saved()).toEqual(before);
  expect(lastRun()).toBe('noChange');
  expect(await syncAccount(store.reopen(), january, reader([purchase, later]))).toMatchObject({ kind: 'complete', added: 1 });
});

test('a window from a checkpoint after yesterday, as after the clock went back, fails with invalidWindow without calling the reader', async () => {
  let calls = 0;
  const window = { accountKey: january.accountKey, ...syncWindow('2026-03-15', '2026-03-15') };
  const result = await syncAccount(store, window, async () => {
    calls++;
    return confirmed([]);
  });
  expectSafeDiagnostic(result).toEqual({ kind: 'failed', reason: 'invalidWindow' });
  expect(calls).toBe(0);
  expect(store.data.runs).toEqual([]);
});

test('invalid windows do not call the reader or start a run', async () => {
  let calls = 0;
  const windows: ReadWindow[] = [
    { ...january, from: '2026-02-30' },
    { ...january, to: '2025-12-31' },
    { ...january, accountKey: ' ' },
  ];
  for (const window of windows) {
    expectSafeDiagnostic(
      await syncAccount(store, window, async () => {
        calls++;
        return confirmed([]);
      }),
    ).toEqual({ kind: 'failed', reason: 'invalidWindow' });
  }
  expect(calls).toBe(0);
  expect(store.data.runs).toEqual([]);
});

test('another account key fails before the reader is called', async () => {
  let called = false;
  expectSafeDiagnostic(
    await syncAccount(store, { ...january, accountKey: 'another-account' }, async () => {
      called = true;
      return confirmed([]);
    }),
  ).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
  expect(called).toBe(false);
  expect(store.data.runs).toEqual([]);
});

test('explicit auth rejection halts reopened stores until the owner resets that account', async () => {
  expect(await syncAccount(store, january, reader([purchase]))).toMatchObject({ kind: 'complete' });
  expectSafeDiagnostic(
    await syncAccount(store, january, async () => ({ kind: 'failed', authRejected: false, reason: 'transportFailed' })),
  ).toEqual({
    kind: 'failed',
    reason: 'transportFailed',
  });
  expectSafeDiagnostic(
    await syncAccount(store, january, async () => ({ kind: 'failed', authRejected: true, reason: 'loginRejected' })),
  ).toEqual({
    kind: 'authHalted',
    reason: 'loginRejected',
  });

  const freshStore = store.reopen();
  let calls = 0;
  const observeReset: ReadAccount = async (_window, session) => {
    calls++;
    expect(session).toBeUndefined();
    return confirmed([purchase]);
  };
  expectSafeDiagnostic(await syncAccount(freshStore, january, observeReset)).toEqual({ kind: 'authHalted' });
  expectSafeDiagnostic(await freshStore.resetAuth('different-account')).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
  expectSafeDiagnostic(await syncAccount(freshStore, january, observeReset)).toEqual({ kind: 'authHalted' });
  expect(calls).toBe(0);
  expect(await freshStore.resetAuth(loginKey)).toEqual({ kind: 'reset' });
  expect(await syncAccount(freshStore, january, observeReset)).toMatchObject({ kind: 'complete', added: 0 });
  expect(calls).toBe(1);
});

test('does not propagate a malformed reader result or a forged reason', async () => {
  const secret = `${privateCanary} ${fakeIng.pin} ${fakeIng.userId} ${fakeIng.iban} ${purchase.amountMinor}`;
  for (const payload of [null, { kind: 'failed', authRejected: true, reason: secret }, { kind: 'actionRequired', reason: secret }]) {
    const result = await syncAccount(store, january, async () => JSON.parse(JSON.stringify(payload)));
    expectSafeDiagnostic(result).toEqual({ kind: 'failed', reason: 'readResultInvalid' });
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(store.state()).toEqual({ authHalted: false, session: null, committed: null });
  }
});

test.each(['transportFailed', 'approvalRequired', 'unexpectedError'] as const)(
  'refuses a rejected login with the non-halting reason %p without halting',
  async (reason) => {
    const result = await syncAccount(store, january, async () => ({ kind: 'failed', authRejected: true, reason }));
    expectSafeDiagnostic(result).toEqual({ kind: 'failed', reason: 'readResultInvalid' });
    expect(store.state()).toEqual({ authHalted: false, session: null, committed: null });
  },
);

test('validates and returns the same reason even if a reader exposes a getter', async () => {
  let reads = 0;
  const result = await syncAccount(store, january, async () => ({
    kind: 'actionRequired',
    get reason() {
      return reads++ === 0 ? 'approvalRequired' : JSON.parse(JSON.stringify(privateCanary));
    },
  }));
  expect(reads).toBe(1);
  expectSafeDiagnostic(result).toEqual({ kind: 'actionRequired', reason: 'approvalRequired' });
  expect(JSON.stringify(result).includes(privateCanary)).toBe(false);
});

test.each(['reason', 'booking'] as const)('a throwing %s getter in a returned read does not require recovery', async (field) => {
  expect(await syncAccount(store, january, reader([purchase]))).toMatchObject({ kind: 'complete', added: 1 });
  const before = saved();
  const fault = (): never => {
    throw new Error(privateCanary);
  };
  const throwing: ReadAccount = async () =>
    field === 'reason'
      ? {
          kind: 'failed',
          authRejected: true,
          get reason() {
            return fault();
          },
        }
      : confirmed([
          {
            ...purchase,
            get amountMinor() {
              return fault();
            },
          },
        ]);
  const result = await syncAccount(store, january, throwing);
  const after = saved();
  const run = lastRun();
  const retry = await syncAccount(store.reopen(), january, reader([purchase, later]));
  expectSafeDiagnostic(result);
  expect({ result, run, retryKind: retry.kind }).toEqual({
    result: { kind: 'failed', reason: 'readResultInvalid' },
    run: 'noChange',
    retryKind: 'complete',
  });
  expect(after).toEqual(before);
  expect(retry).toMatchObject({ kind: 'complete', added: 1 });
});

test('a throwing window getter fails before opening the store', async () => {
  const window = {
    ...january,
    get to(): string {
      throw new Error(privateCanary);
    },
  };
  let reads = 0;
  const result = await syncAccount(store, window, async () => {
    reads++;
    return confirmed([]);
  }).catch(() => undefined);
  expect(result).toBeDefined();
  if (result) expectSafeDiagnostic(result).toEqual({ kind: 'failed', reason: 'invalidWindow' });
  expect({ reads, runs: store.data.runs }).toEqual({ reads: 0, runs: [] });
});
