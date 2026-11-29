import { afterEach, beforeEach, expect, test } from 'bun:test';
import { chmod, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeIng, privateCanary } from '../src/banking/fints/fake-ing-bank';
import type { BookedBalance, Booking, ReadAccount, ReadResult, ReadWindow } from '../src/banking/fints/types';
import { LocalStateStore, stateDigest } from '../src/banking/state-store';
import type { DeliverBatch, SyncBatch, SyncedBooking, SyncResult } from '../src/banking/sync';
import { syncAccount } from '../src/banking/sync';
import { expectSafeDiagnostic } from './fixtures/reason-privacy';
import type { RetryMode, RetryReceipt } from './fixtures/sync-retry-process';
import { retryText, retryWindow } from './fixtures/sync-retry-process';

const january = { accountKey: 'synthetic-account', from: '2026-01-01', to: '2026-01-31' } as const;
const balance: BookedBalance = { kind: 'booked', amountMinor: 9_007_199_254_740_993n, currency: 'EUR', observedAt: '2026-01-31T10:00:00Z' };
const purchase: Booking = {
  entryStatus: 'booked',
  bookingDate: '2026-01-18',
  valueDate: '2026-01-19',
  amountMinor: -550n,
  currency: 'EUR',
  description: 'synthetic purchase text',
};

const discard: DeliverBatch = () => {};

let directory: string;
let store: LocalStateStore;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'finance-sync-'));
  store = new LocalStateStore(directory);
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function confirmed(bookings: readonly Booking[], session = 'session-v1', observedAt = balance.observedAt): ReadResult {
  return { kind: 'complete', bookings, balance: { ...balance, observedAt }, session };
}

function reader(bookings: readonly Booking[], session?: string, observedAt?: string): ReadAccount {
  return async () => confirmed(bookings, session, observedAt);
}

function stateBytes() {
  return readFile(join(directory, 'state.json'), 'utf8');
}

test('carries exact twin counts across overlapping windows and process state reloads', async () => {
  const earlier = { ...purchase, bookingDate: '2026-01-03', valueDate: '2026-01-03' };
  expect(await syncAccount(store, january, reader([earlier, purchase, purchase]), discard)).toMatchObject({
    kind: 'complete',
    added: 3,
    bookings: [earlier, purchase, purchase],
    balance,
  });

  const overlap = { ...january, from: '2026-01-10', to: '2026-02-05' };
  const freshStore = new LocalStateStore(directory);
  const more: ReadAccount = async (window, session) => {
    expect(window).toEqual(overlap);
    expect(session).toBe('session-v1');
    return confirmed([purchase, purchase, purchase], 'session-v2', overlap.to);
  };
  expect(await syncAccount(freshStore, overlap, more, discard)).toMatchObject({ kind: 'complete', added: 1 });
  expect(await syncAccount(freshStore, overlap, reader([purchase, purchase, purchase], undefined, overlap.to), discard)).toMatchObject({
    kind: 'complete',
    added: 0,
  });
  expect(
    await syncAccount(freshStore, { ...january, to: '2026-01-05' }, reader([earlier], undefined, '2026-01-05'), discard),
  ).toMatchObject({ kind: 'complete', added: 0 });
  expect(JSON.parse(await stateBytes()).state.committed.through).toBe('2026-02-05');
});

test('assigns stable IDs that distinguish twins', async () => {
  const first = await syncAccount(store, january, reader([purchase, purchase]), discard);
  if (first.kind !== 'complete') throw new Error('expected a complete sync');
  const ids = first.bookings.map((booking) => booking.id);
  expect(ids).toHaveLength(2);
  expect(ids[0]).toMatch(/^[0-9a-f]{64}$/);
  expect(ids[0]).not.toBe(ids[1]);

  const replay = await syncAccount(store, january, reader([purchase, purchase]), discard);
  if (replay.kind !== 'complete') throw new Error('expected a complete sync');
  expect(replay.bookings.map((booking) => booking.id)).toEqual(ids);

  const otherDirectory = await mkdtemp(join(tmpdir(), 'finance-sync-'));
  try {
    const fresh = await syncAccount(new LocalStateStore(otherDirectory), january, reader([purchase, purchase]), discard);
    if (fresh.kind !== 'complete') throw new Error('expected a complete sync');
    expect(fresh.bookings.map((booking) => booking.id)).toEqual(ids);
  } finally {
    await rm(otherDirectory, { recursive: true, force: true });
  }
});

test('reports only bookings above the committed count as new', async () => {
  const first = await syncAccount(store, january, reader([purchase, purchase]), discard);
  if (first.kind !== 'complete') throw new Error('expected a complete sync');
  expect(first.newBookings.map((booking) => booking.id)).toEqual(first.bookings.map((booking) => booking.id));
  const earlierIds = first.bookings.map((booking) => booking.id);

  const next = await syncAccount(store, january, reader([purchase, purchase, purchase]), discard);
  if (next.kind !== 'complete') throw new Error('expected a complete sync');
  expect(next.added).toBe(1);
  expect(next.newBookings).toHaveLength(1);
  expect(earlierIds).not.toContain(next.newBookings[0]?.id);
  expect(next.bookings.map((booking) => booking.id).filter((id) => earlierIds.includes(id))).toEqual(earlierIds);

  const replay = await syncAccount(store, january, reader([purchase, purchase, purchase]), discard);
  expect(replay).toMatchObject({ kind: 'complete', added: 0, newBookings: [] });
});

test('the same booking in another account gets another ID', async () => {
  const mine = await syncAccount(store, january, reader([purchase]), discard);
  const otherDirectory = await mkdtemp(join(tmpdir(), 'finance-sync-'));
  try {
    const theirs = await syncAccount(
      new LocalStateStore(otherDirectory),
      { ...january, accountKey: 'other-account' },
      reader([purchase]),
      discard,
    );
    if (mine.kind !== 'complete' || theirs.kind !== 'complete') throw new Error('expected complete syncs');
    expect(mine.bookings[0]?.id).not.toBe(theirs.bookings[0]?.id);
  } finally {
    await rm(otherDirectory, { recursive: true, force: true });
  }
});

const later: Booking = { ...purchase, bookingDate: '2026-01-20', valueDate: '2026-01-21' };

test('delivers before the checkpoint advances', async () => {
  expect(await syncAccount(store, january, reader([purchase]), discard)).toMatchObject({ kind: 'complete' });
  const before = await stateBytes();
  let delivered: SyncBatch | undefined;
  let stateDuringDelivery: string | undefined;
  const result = await syncAccount(store, january, reader([purchase, later]), async (batch) => {
    delivered = batch;
    stateDuringDelivery = await stateBytes();
  });
  if (result.kind !== 'complete') throw new Error('expected a complete sync');
  expect(stateDuringDelivery).toBe(before);
  expect(await stateBytes()).not.toBe(before);
  expect(delivered).toEqual({ bookings: result.bookings, newBookings: result.newBookings, balance: result.balance });
  expect(delivered?.newBookings).toMatchObject([later]);
});

test('a replay still delivers the window with no new bookings', async () => {
  expect(await syncAccount(store, january, reader([purchase]), discard)).toMatchObject({ kind: 'complete' });
  const batches: SyncBatch[] = [];
  expect(
    await syncAccount(store, january, reader([purchase]), (batch) => {
      batches.push(batch);
    }),
  ).toMatchObject({ kind: 'complete', added: 0 });
  expect(batches).toHaveLength(1);
  expect(batches[0]?.newBookings).toEqual([]);
  expect(batches[0]?.bookings).toMatchObject([purchase]);
});

test.each(['rejects', 'throws'] as const)('a delivery that %s commits nothing and is retried with the same IDs', async (mode) => {
  expect(await syncAccount(store, january, reader([purchase]), discard)).toMatchObject({ kind: 'complete' });
  const before = await stateBytes();
  let failedIds: string[] = [];
  const failing: DeliverBatch =
    mode === 'rejects'
      ? async (batch) => {
          failedIds = batch.newBookings.map((booking) => booking.id);
          throw new Error(`${privateCanary} ${fakeIng.pin} ${fakeIng.userId} ${fakeIng.iban} ${purchase.amountMinor}`);
        }
      : (batch) => {
          failedIds = batch.newBookings.map((booking) => booking.id);
          throw new Error(`${privateCanary} ${fakeIng.pin} ${fakeIng.userId} ${fakeIng.iban} ${purchase.amountMinor}`);
        };
  expectSafeDiagnostic(await syncAccount(store, january, reader([purchase, later]), failing)).toEqual({
    kind: 'deliveryFailed',
    reason: 'deliveryFailed',
  });
  expect(await stateBytes()).toBe(before);
  expect(await readdir(directory)).toEqual(['state.json']);

  let retriedIds: string[] = [];
  expect(
    await syncAccount(store, january, reader([purchase, later]), (batch) => {
      retriedIds = batch.newBookings.map((booking) => booking.id);
    }),
  ).toMatchObject({ kind: 'complete', added: 1 });
  expect(failedIds).toHaveLength(1);
  expect(retriedIds).toEqual(failedIds);
});

test('a checkpoint failure after delivery is recovered and redelivers the same IDs', async () => {
  expect(await syncAccount(store, january, reader([purchase]), discard)).toMatchObject({ kind: 'complete' });
  let deliveredIds: string[] = [];
  const blocked = await syncAccount(store, january, reader([purchase, later]), async (batch) => {
    deliveredIds = batch.newBookings.map((booking) => booking.id);
    await chmod(directory, 0o500);
  });
  await chmod(directory, 0o700);
  expectSafeDiagnostic(blocked).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
  expect(await readdir(directory)).toContain('interrupted-run.json');

  expect(await store.recoverInterruptedRun(january.accountKey, { acknowledgeUnknownOutcome: true })).toEqual({ kind: 'recovered' });
  expect(await store.resetAuth(january.accountKey)).toEqual({ kind: 'reset' });
  let retriedIds: string[] = [];
  expect(
    await syncAccount(store, january, reader([purchase, later]), (batch) => {
      retriedIds = batch.newBookings.map((booking) => booking.id);
    }),
  ).toMatchObject({ kind: 'complete', added: 1 });
  expect(deliveredIds).toHaveLength(1);
  expect(retriedIds).toEqual(deliveredIds);
});

test('outcomes other than complete never deliver', async () => {
  expect(await syncAccount(store, january, reader([purchase]), discard)).toMatchObject({ kind: 'complete' });
  let deliveries = 0;
  const count: DeliverBatch = () => {
    deliveries++;
  };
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
    expectSafeDiagnostic(await syncAccount(store, january, read, count)).toEqual(expected);
  }
  expect(deliveries).toBe(0);
});

test('a delivery cannot change the result or the checkpoint', async () => {
  const attempts: boolean[] = [];
  const attempt = (change: () => void) => {
    try {
      change();
      attempts.push(true);
    } catch {
      attempts.push(false);
    }
  };
  const result = await syncAccount(store, january, reader([purchase]), (batch) => {
    attempt(() => {
      (batch.newBookings[0] as { amountMinor: bigint }).amountMinor = 1n;
    });
    attempt(() => {
      (batch.bookings as SyncedBooking[]).length = 0;
    });
    attempt(() => {
      (batch.newBookings as SyncedBooking[]).push({ ...later, id: 'forged' });
    });
    attempt(() => {
      (batch as { balance: unknown }).balance = undefined;
    });
  });
  expect(attempts).toEqual([false, false, false, false]);
  expect(result).toMatchObject({ kind: 'complete', added: 1, bookings: [purchase], newBookings: [purchase], balance });
  expect(await syncAccount(store, january, reader([purchase]), discard)).toMatchObject({ kind: 'complete', added: 0 });
});

test('advancing reads must include the committed frontier even after a historical replay', async () => {
  expect(await syncAccount(store, january, reader([purchase]), discard)).toMatchObject({ kind: 'complete', added: 1 });
  expect(await syncAccount(store, { ...january, to: '2026-01-05' }, reader([], undefined, '2026-01-05'), discard)).toMatchObject({
    kind: 'complete',
    added: 0,
  });
  const before = await stateBytes();
  const advance = { ...january, from: '2026-02-01', to: '2026-02-05' };
  let calls = 0;
  const observe: ReadAccount = async () => {
    calls++;
    return confirmed([], 'next-session', advance.to);
  };
  expectSafeDiagnostic(await syncAccount(store, advance, observe, discard)).toEqual({
    kind: 'incomplete',
    reason: 'windowSkipsCheckpoint',
  });
  expect(calls).toBe(0);
  expect(await stateBytes()).toBe(before);

  expect(await syncAccount(store, { ...advance, from: january.to }, observe, discard)).toMatchObject({ kind: 'complete', added: 0 });
  expect(calls).toBe(1);
  expect(JSON.parse(await stateBytes()).state.committed.through).toBe(advance.to);
});

test('a complete read cannot cover dates after its booked balance observation', async () => {
  expect(await syncAccount(store, january, reader([purchase]), discard)).toMatchObject({ kind: 'complete', added: 1 });
  const before = await stateBytes();
  const advance = { ...january, from: january.to, to: '2026-02-05' };
  const later = { ...purchase, bookingDate: advance.to, valueDate: advance.to };
  expectSafeDiagnostic(await syncAccount(store, advance, reader([later], 'next-session', '2026-02-04T23:30:00-02:00'), discard)).toEqual({
    kind: 'incomplete',
    reason: 'readResultInvalid',
  });
  expect(await stateBytes()).toBe(before);
  expect(await syncAccount(store, advance, reader([later], 'next-session', '2026-02-05T00:30:00+02:00'), discard)).toMatchObject({
    kind: 'complete',
    added: 1,
  });
  expect(JSON.parse(await stateBytes()).state.committed.through).toBe(advance.to);
});

test('an edited description keeps the booking ID and delivers the new text', async () => {
  const first = { ...purchase, bankReference: 'reference-A' };
  const second = { ...purchase, bankReference: 'reference-B' };
  const initial = await syncAccount(store, january, reader([first, second]), discard);
  if (initial.kind !== 'complete') throw new Error('expected a complete sync');
  const [originalFirst, originalSecond] = initial.bookings;
  if (!originalFirst || !originalSecond) throw new Error('expected both committed bookings');

  const edited = { ...second, description: 'amended' };
  const batches: SyncBatch[] = [];
  const result = await syncAccount(store, january, reader([edited, first]), (batch) => {
    batches.push(batch);
  });
  expect(result.kind).toBe('complete');
  const expected = [
    { ...edited, id: originalSecond.id },
    { ...first, id: originalFirst.id },
  ];
  expect(result).toEqual({ kind: 'complete', added: 0, bookings: expected, newBookings: [], balance });
  expect(batches).toEqual([{ bookings: expected, newBookings: [], balance }]);
});

test('an edited bank reference keeps the booking ID', async () => {
  const first = await syncAccount(store, january, reader([{ ...purchase, bankReference: 'original reference' }]), discard);
  if (first.kind !== 'complete') throw new Error('expected a complete sync');

  const edited = { ...purchase, bankReference: 'corrected reference' };
  const result = await syncAccount(store, january, reader([edited]), discard);
  expect(result.kind).toBe('complete');
  expect(result).toMatchObject({ added: 0, bookings: [{ ...edited, id: first.bookings[0]?.id }], newBookings: [] });
});

test('two same-key bookings both edited keep their ID set', async () => {
  const first = await syncAccount(store, january, reader([purchase, { ...purchase, description: 'original neighbour' }]), discard);
  if (first.kind !== 'complete') throw new Error('expected a complete sync');
  const ids = first.bookings.map((booking) => booking.id);
  const edits = [
    { ...purchase, description: 'edited neighbour' },
    { ...purchase, description: 'edited purchase' },
  ];

  const result = await syncAccount(store, january, reader(edits), discard);
  expect(result.kind).toBe('complete');
  expect(result).toMatchObject({ added: 0, bookings: edits.map((booking, index) => ({ ...booking, id: ids[index] })), newBookings: [] });
});

test('a new same-key booking with unchanged neighbours gets the next ordinal and is the only new booking', async () => {
  const neighbour = { ...purchase, description: 'same-key neighbour' };
  const appended = { ...purchase, description: 'new occurrence' };
  const first = await syncAccount(store, january, reader([purchase, neighbour]), discard);
  if (first.kind !== 'complete') throw new Error('expected a complete sync');

  const next = await syncAccount(store, january, reader([appended, neighbour, purchase]), discard);
  expect(next.kind).toBe('complete');
  const key = stateDigest(['booking', purchase.bookingDate, purchase.valueDate, purchase.amountMinor.toString(), purchase.currency]);
  const third = { ...appended, id: stateDigest(['booking-id', january.accountKey, key, 3]) };
  expect(next).toMatchObject({ added: 1, bookings: [third, first.bookings[1], first.bookings[0]], newBookings: [third] });

  const replay = await syncAccount(new LocalStateStore(directory), january, reader([neighbour, purchase, appended]), discard);
  expect(replay).toMatchObject({ kind: 'complete', added: 0, bookings: [first.bookings[1], first.bookings[0], third], newBookings: [] });
});

test('a replaced same-key booking is treated as an edit', async () => {
  const original = { ...purchase, bankReference: 'original booking', description: 'original text' };
  const replacement = { ...purchase, bankReference: 'different booking', description: 'different text' };
  const first = await syncAccount(store, january, reader([original]), discard);
  if (first.kind !== 'complete') throw new Error('expected a complete sync');

  const result = await syncAccount(store, january, reader([replacement]), discard);
  expect(result.kind).toBe('complete');
  expect(result).toMatchObject({ added: 0, bookings: [{ ...replacement, id: first.bookings[0]?.id }], newBookings: [] });
});

test('leaves the checkpoint and session intact when a committed twin disappears or changes key', async () => {
  const first = { ...purchase, bankReference: 'reference-A' };
  const second = { ...purchase, bankReference: 'reference-B' };
  expect(await syncAccount(store, january, reader([first, second]), discard)).toMatchObject({ kind: 'complete', added: 2 });
  const before = await stateBytes();

  const failures = [
    [first],
    [first, { ...second, amountMinor: 700n }],
    [first, { ...second, bookingDate: '2026-01-17' }],
    [first, { ...second, valueDate: '2026-01-20' }],
    [first, { ...second, currency: 'USD' }],
  ];
  for (const bookings of failures) {
    expectSafeDiagnostic(await syncAccount(store, january, reader(bookings, 'new-session'), discard)).toEqual({
      kind: 'ambiguous',
      reason: 'committedBookingMissing',
    });
    expect(await stateBytes()).toBe(before);
  }
  expect(await syncAccount(store, january, reader([second, first]), discard)).toMatchObject({ kind: 'complete', added: 0 });
});

test('does not accept a new row reusing a reference outside the requested window', async () => {
  const oldRow = { ...purchase, bankReference: 'reused-reference' };
  const newRow = { ...oldRow, bookingDate: '2026-02-05', valueDate: '2026-02-06' };
  const february = { ...january, from: '2026-02-01', to: '2026-02-28' };
  expect(await syncAccount(store, january, reader([oldRow]), discard)).toMatchObject({ kind: 'complete' });
  const before = await stateBytes();
  expectSafeDiagnostic(
    await syncAccount(store, { ...february, from: january.to }, reader([newRow], undefined, february.to), discard),
  ).toEqual({ kind: 'ambiguous', reason: 'referenceReused' });
  expect(await stateBytes()).toBe(before);

  const bothDates = { ...january, to: february.to };
  expect(await syncAccount(store, bothDates, reader([newRow, oldRow], undefined, bothDates.to), discard)).toMatchObject({
    kind: 'complete',
    added: 1,
  });
  expect(await syncAccount(store, february, reader([newRow], undefined, february.to), discard)).toMatchObject({
    kind: 'complete',
    added: 0,
  });
});

test('an edited committed occurrence may reuse a reference outside the window but a new one may not', async () => {
  const earlier = { ...purchase, bookingDate: '2026-01-05', valueDate: '2026-01-05' };
  const referenced = { ...earlier, bankReference: 'outside reference' };
  const first = await syncAccount(store, january, reader([earlier, referenced, purchase]), discard);
  if (first.kind !== 'complete') throw new Error('expected a complete sync');
  const before = await stateBytes();
  const overlap = { ...january, from: '2026-01-10' };
  const edited = { ...purchase, bankReference: referenced.bankReference };
  const appended = { ...purchase, description: 'new occurrence' };

  expectSafeDiagnostic(await syncAccount(store, overlap, reader([edited, purchase]), discard)).toEqual({
    kind: 'ambiguous',
    reason: 'referenceReused',
  });
  expect(await stateBytes()).toBe(before);
  const result = await syncAccount(store, overlap, reader([edited, appended]), discard);
  expect(result.kind).toBe('complete');
  expect(result).toMatchObject({ added: 1, bookings: [{ ...edited, id: first.bookings[2]?.id }, appended], newBookings: [appended] });
});

test('does not count pending rows and accepts an authoritative empty booked period', async () => {
  const pending = { ...purchase, entryStatus: 'pending' } as const;
  expect(await syncAccount(store, january, reader([pending]), discard)).toMatchObject({
    kind: 'complete',
    added: 0,
    bookings: [],
    balance,
  });
  expect(await syncAccount(store, january, reader([purchase]), discard)).toMatchObject({
    kind: 'complete',
    added: 1,
    bookings: [purchase],
    balance,
  });
  expectSafeDiagnostic(await syncAccount(store, january, reader([pending]), discard)).toEqual({
    kind: 'ambiguous',
    reason: 'committedBookingMissing',
  });
});

test('unconfirmed and malformed reads cannot commit a new snapshot', async () => {
  expect(await syncAccount(store, january, reader([purchase]), discard)).toMatchObject({ kind: 'complete' });
  const before = await stateBytes();
  const cases: ReadResult[] = [
    { kind: 'actionRequired', reason: 'approvalRequired' },
    { kind: 'incomplete', reason: 'statementUnbalanced' },
    { kind: 'failed', authRejected: false, reason: 'transportFailed' },
    confirmed([purchase], 'session\nwire-message'),
    confirmed([{ ...purchase, bookingDate: '2026-02-01' }]),
    { kind: 'complete', bookings: [purchase], balance: { ...balance, observedAt: '2026-02-30' }, session: 'session-v2' },
  ];
  for (const result of cases) {
    const synced = await syncAccount(store, january, async () => result, discard);
    expectSafeDiagnostic(synced);
    if (result.kind === 'complete') {
      expectSafeDiagnostic(synced).toEqual({ kind: 'incomplete', reason: 'readResultInvalid' });
    } else {
      expect(synced.kind).toBe(result.kind);
      expect(synced).toHaveProperty('reason', result.reason);
    }
    expect(await stateBytes()).toBe(before);
  }
});

test('a throwing reader fails without leaving the interrupted-run marker', async () => {
  expect(await syncAccount(store, january, reader([purchase]), discard)).toMatchObject({ kind: 'complete' });
  const before = await stateBytes();
  let deliveries = 0;
  expectSafeDiagnostic(
    await syncAccount(
      store,
      january,
      async () => {
        throw new Error(`${privateCanary} ${fakeIng.pin} ${fakeIng.userId} ${fakeIng.iban} ${purchase.amountMinor}`);
      },
      () => {
        deliveries++;
      },
    ),
  ).toEqual({ kind: 'failed', reason: 'readerThrew' });
  expect(deliveries).toBe(0);
  expect(await stateBytes()).toBe(before);
  expect(await readdir(directory)).toEqual(['state.json']);
  expect(await syncAccount(new LocalStateStore(directory), january, reader([purchase, later]), discard)).toMatchObject({
    kind: 'complete',
    added: 1,
  });
});

test('invalid windows do not call the reader', async () => {
  let calls = 0;
  const windows: ReadWindow[] = [
    { ...january, from: '2026-02-30' },
    { ...january, to: '2025-12-31' },
    { ...january, accountKey: ' ' },
  ];
  for (const window of windows) {
    expectSafeDiagnostic(
      await syncAccount(
        store,
        window,
        async () => {
          calls++;
          return confirmed([]);
        },
        discard,
      ),
    ).toEqual({ kind: 'failed', reason: 'invalidWindow' });
  }
  expect(calls).toBe(0);
});

test('explicit auth rejection halts fresh stores until the owner resets that account', async () => {
  expect(await syncAccount(store, january, reader([purchase]), discard)).toMatchObject({ kind: 'complete' });
  expectSafeDiagnostic(
    await syncAccount(store, january, async () => ({ kind: 'failed', authRejected: false, reason: 'transportFailed' }), discard),
  ).toEqual({ kind: 'failed', reason: 'transportFailed' });
  expectSafeDiagnostic(
    await syncAccount(store, january, async () => ({ kind: 'failed', authRejected: true, reason: 'loginRejected' }), discard),
  ).toEqual({ kind: 'authHalted', reason: 'loginRejected' });

  const freshStore = new LocalStateStore(directory);
  let calls = 0;
  const observeReset: ReadAccount = async (_window, session) => {
    calls++;
    expect(session).toBeUndefined();
    return confirmed([purchase]);
  };
  expectSafeDiagnostic(await syncAccount(freshStore, january, observeReset, discard)).toEqual({ kind: 'authHalted' });
  expectSafeDiagnostic(await freshStore.resetAuth('different-account')).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
  expectSafeDiagnostic(await syncAccount(freshStore, january, observeReset, discard)).toEqual({ kind: 'authHalted' });
  expect(calls).toBe(0);
  expect(await freshStore.resetAuth(january.accountKey)).toEqual({ kind: 'reset' });
  expect(await syncAccount(freshStore, january, observeReset, discard)).toMatchObject({ kind: 'complete', added: 0 });
  expect(calls).toBe(1);
});

test('does not propagate a malformed reader result or a forged reason', async () => {
  const secret = `${privateCanary} ${fakeIng.pin} ${fakeIng.userId} ${fakeIng.iban} ${purchase.amountMinor}`;
  for (const payload of [null, { kind: 'failed', authRejected: true, reason: secret }, { kind: 'actionRequired', reason: secret }]) {
    const result = await syncAccount(store, january, async () => JSON.parse(JSON.stringify(payload)), discard);
    expectSafeDiagnostic(result).toEqual({ kind: 'failed', reason: 'readResultInvalid' });
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(await readdir(directory)).toEqual([]);
  }
});
test('validates and returns the same reason even if a reader exposes a getter', async () => {
  let reads = 0;
  const result = await syncAccount(
    store,
    january,
    async () => ({
      kind: 'actionRequired',
      get reason() {
        return reads++ === 0 ? 'approvalRequired' : JSON.parse(JSON.stringify(privateCanary));
      },
    }),
    discard,
  );
  expect(reads).toBe(1);
  expectSafeDiagnostic(result).toEqual({ kind: 'actionRequired', reason: 'approvalRequired' });
  expect(JSON.stringify(result).includes(privateCanary)).toBe(false);
});

test.each(['reason', 'booking'] as const)('a throwing %s getter in a returned read does not require recovery', async (field) => {
  expect(await syncAccount(store, january, reader([purchase]), discard)).toMatchObject({ kind: 'complete', added: 1 });
  const before = await stateBytes();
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
  let deliveries = 0;
  const result = await syncAccount(store, january, throwing, () => {
    deliveries++;
  });
  const after = await stateBytes();
  const files = await readdir(directory);
  const retry = await syncAccount(new LocalStateStore(directory), january, reader([purchase, later]), discard);
  expectSafeDiagnostic(result);
  expect({ result, files, retryKind: retry.kind }).toEqual({
    result: { kind: 'failed', reason: 'readResultInvalid' },
    files: ['state.json'],
    retryKind: 'complete',
  });
  expect(deliveries).toBe(0);
  expect(after).toBe(before);
  expect(retry).toMatchObject({ kind: 'complete', added: 1 });
});

test('a throwing window getter fails before opening sync state', async () => {
  const window = {
    ...january,
    get to(): string {
      throw new Error(privateCanary);
    },
  };
  let reads = 0;
  let deliveries = 0;
  const result = await syncAccount(
    store,
    window,
    async () => {
      reads++;
      return confirmed([]);
    },
    () => {
      deliveries++;
    },
  ).catch(() => undefined);
  expect(result).toBeDefined();
  if (result) expectSafeDiagnostic(result).toEqual({ kind: 'failed', reason: 'invalidWindow' });
  expect({ reads, deliveries, files: await readdir(directory) }).toEqual({ reads: 0, deliveries: 0, files: [] });
});

const retryScript = fileURLToPath(new URL('./fixtures/sync-retry-process.ts', import.meta.url));

function runRetry(directory: string, mode: RetryMode): RetryReceipt {
  const child = Bun.spawnSync([process.execPath, '--no-env-file', retryScript, directory, mode], {
    env: { TMPDIR: tmpdir() },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(child.exitCode).toBe(0);
  expect(child.stderr.toString()).toBe('');
  return JSON.parse(child.stdout.toString());
}

test.each([
  ['delivery-failure', 'deliveryFailed', 'deliveryFailed'],
  ['checkpoint-failure', 'failed', 'stateWriteFailed'],
] as const)('fresh-process retry after %s preserves the edited twin and the new occurrence', async (failure, kind, reason) => {
  const initial = runRetry(directory, 'initial');
  expect({ kind: initial.kind, added: initial.added, batches: initial.batches.length }).toEqual({
    kind: 'complete',
    added: 2,
    batches: 1,
  });
  const original = initial.batches[0];
  const [first, second] = original?.bookings ?? [];
  if (!first || !second) throw new Error('Missing initial deliveries');
  expect(first.id === second.id).toBe(false);
  expect(Bun.deepEquals(first, { id: first.id, ...retryText.first })).toBe(true);
  expect(Bun.deepEquals(second, { id: second.id, ...retryText.second })).toBe(true);
  const before = await stateBytes();

  let failed: RetryReceipt;
  try {
    failed = runRetry(directory, failure);
  } finally {
    if (failure === 'checkpoint-failure') await chmod(directory, 0o700);
  }
  expect({ kind: failed.kind, reason: failed.reason, batches: failed.batches.length }).toEqual({ kind, reason, batches: 1 });
  expect(await stateBytes()).toBe(before);
  if (failure === 'checkpoint-failure') {
    expect(runRetry(directory, 'retry')).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun', batches: [] });
    expect(await store.recoverInterruptedRun(retryWindow.accountKey, { acknowledgeUnknownOutcome: true })).toEqual({ kind: 'recovered' });
    expect(runRetry(directory, 'retry')).toEqual({ kind: 'authHalted', batches: [] });
    expect(await store.resetAuth(retryWindow.accountKey)).toEqual({ kind: 'reset' });
  } else {
    expect(await readdir(directory)).toEqual(['state.json']);
  }

  const retried = runRetry(directory, 'retry');
  expect({ kind: retried.kind, added: retried.added, batches: retried.batches.length }).toEqual({
    kind: 'complete',
    added: 1,
    batches: 1,
  });
  const attempted = failed.batches[0];
  const delivered = retried.batches[0];
  const third = attempted?.newBookings[0];
  if (!attempted || !delivered || !third) throw new Error('Missing retry deliveries');
  expect([first.id, second.id].includes(third.id)).toBe(false);
  const mapping = ({ bookings }: typeof delivered) => new Map(bookings.map(({ id, ...text }) => [id, text]));
  const expected = new Map([
    [first.id, retryText.edit],
    [second.id, retryText.second],
    [third.id, retryText.third],
  ]);
  expect({
    attemptedCount: attempted.bookings.length,
    deliveredCount: delivered.bookings.length,
    editedMapping: Bun.deepEquals(mapping(attempted), expected),
    retriedMapping: Bun.deepEquals(mapping(delivered), mapping(attempted)),
    newOccurrence: Bun.deepEquals(attempted.newBookings, [{ id: third.id, ...retryText.third }]),
    sameNewBookings: Bun.deepEquals(delivered.newBookings, attempted.newBookings),
  }).toEqual({
    attemptedCount: 3,
    deliveredCount: 3,
    editedMapping: true,
    retriedMapping: true,
    newOccurrence: true,
    sameNewBookings: true,
  });
});
