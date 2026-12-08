import { beforeEach, expect, test } from 'bun:test';
import type { Delivery, StoredBooking } from '../../src/banking/account-store';
import { fakeIng, fakeIngBank, fakeNow, fakeWindow, privateCanary } from '../../src/banking/fints/fake-ing-bank';
import { createIngReader } from '../../src/banking/fints/ing-reader';
import type { BookedBalance, Booking, PendingEntry, ReadAccount, ReadResult, ReadWindow } from '../../src/banking/fints/types';
import { stateDigest } from '../../src/banking/state-values';
import type { SyncedBooking, SyncResult } from '../../src/banking/sync';
import { syncAccount } from '../../src/banking/sync';
import { syncWindow } from '../../src/banking/sync-window';
import { MemoryAccountStore } from '../fixtures/memory-account-store';
import { expectSafeDiagnostic } from '../fixtures/reason-privacy';

const january = { accountKey: 'synthetic-account', from: '2026-01-01', to: '2026-01-31' } as const;
const loginKey = '50010517';
const balance: BookedBalance = {
  kind: 'booked',
  amountMinor: 9_007_199_254_740_993n,
  currency: 'EUR',
  observedAt: '2026-01-31T10:00:00.000Z',
};
const purchase: Booking = {
  entryStatus: 'booked',
  bookingDate: '2026-01-18',
  valueDate: '2026-01-19',
  amountMinor: -550n,
  currency: 'EUR',
  description: 'synthetic purchase text',
};
const later: Booking = { ...purchase, bookingDate: '2026-01-20', valueDate: '2026-01-21' };

let store: MemoryAccountStore;

beforeEach(() => {
  store = new MemoryAccountStore(january.accountKey);
});

const reserved: PendingEntry = {
  bookingDate: '2026-01-30',
  valueDate: '2026-01-31',
  amountMinor: -1999n,
  currency: 'EUR',
  bankReference: 'synthetic pending reference',
  description: 'synthetic pending text',
};
const undated: PendingEntry = { valueDate: '2026-02-02', amountMinor: 700n, currency: 'EUR' };

function confirmed(
  bookings: readonly Booking[],
  session = 'session-v1',
  observedAt = balance.observedAt,
  pending: readonly PendingEntry[] = [],
  day: string = january.to,
): ReadResult {
  const closingBalance = { day, amountMinor: balance.amountMinor, currency: 'EUR' };
  return { kind: 'complete', bookings, pending, balance: { ...balance, observedAt }, closingBalance, session };
}

function reader(bookings: readonly Booking[], session?: string, observedAt?: string): ReadAccount {
  return async (window) => confirmed(bookings, session, observedAt, [], window.to);
}

function saved(from: MemoryAccountStore = store) {
  const { held: _held, runs: _runs, ...persisted } = from.data;
  return structuredClone(persisted);
}

function lastRun(from: MemoryAccountStore = store) {
  return from.data.runs.at(-1)?.result;
}

function ids(bookings: readonly { readonly id: string }[] | undefined): string[] {
  return (bookings ?? []).map((booking) => booking.id);
}

test('carries exact twin counts across overlapping windows and reopened stores', async () => {
  const earlier = { ...purchase, bookingDate: '2026-01-03', valueDate: '2026-01-03' };
  expect(await syncAccount(store, january, reader([earlier, purchase, purchase]))).toMatchObject({
    kind: 'complete',
    added: 3,
    bookings: [earlier, purchase, purchase],
    balance,
  });

  const overlap = { ...january, from: '2026-01-10', to: '2026-02-05' };
  const freshStore = store.reopen();
  const more: ReadAccount = async (window, session) => {
    expect(window).toEqual(overlap);
    expect(session).toBe('session-v1');
    return confirmed([purchase, purchase, purchase], 'session-v2', overlap.to, [], overlap.to);
  };
  expect(await syncAccount(freshStore, overlap, more)).toMatchObject({ kind: 'complete', added: 1 });
  expect(await syncAccount(freshStore, overlap, reader([purchase, purchase, purchase], undefined, overlap.to))).toMatchObject({
    kind: 'complete',
    added: 0,
  });
  expect(await syncAccount(freshStore, { ...january, to: '2026-01-05' }, reader([earlier], undefined, '2026-01-05'))).toMatchObject({
    kind: 'complete',
    added: 0,
  });
  expect(store.state().committed?.through).toBe('2026-02-05');
  expect(store.data.bookings.size).toBe(4);
});

test('assigns stable IDs that distinguish twins', async () => {
  const first = await syncAccount(store, january, reader([purchase, purchase]));
  if (first.kind !== 'complete') throw new Error('expected a complete sync');
  const firstIds = ids(first.bookings);
  expect(firstIds).toHaveLength(2);
  expect(firstIds[0]).toMatch(/^[0-9a-f]{64}$/);
  expect(firstIds[0]).not.toBe(firstIds[1]);

  const replay = await syncAccount(store, january, reader([purchase, purchase]));
  if (replay.kind !== 'complete') throw new Error('expected a complete sync');
  expect(ids(replay.bookings)).toEqual(firstIds);

  const fresh = await syncAccount(new MemoryAccountStore(january.accountKey), january, reader([purchase, purchase]));
  if (fresh.kind !== 'complete') throw new Error('expected a complete sync');
  expect(ids(fresh.bookings)).toEqual(firstIds);
});

test('reports only bookings above the committed count as new', async () => {
  const first = await syncAccount(store, january, reader([purchase, purchase]));
  if (first.kind !== 'complete') throw new Error('expected a complete sync');
  expect(ids(first.newBookings)).toEqual(ids(first.bookings));
  const earlierIds = ids(first.bookings);

  const next = await syncAccount(store, january, reader([purchase, purchase, purchase]));
  if (next.kind !== 'complete') throw new Error('expected a complete sync');
  expect(next.added).toBe(1);
  expect(next.newBookings).toHaveLength(1);
  expect(earlierIds).not.toContain(next.newBookings[0]?.id);
  expect(ids(next.bookings).filter((id) => earlierIds.includes(id))).toEqual(earlierIds);

  const replay = await syncAccount(store, january, reader([purchase, purchase, purchase]));
  expect(replay).toMatchObject({ kind: 'complete', added: 0, newBookings: [] });
});

test('the same booking in another account gets another ID', async () => {
  const mine = await syncAccount(store, january, reader([purchase]));
  const theirs = await syncAccount(
    new MemoryAccountStore('other-account'),
    { ...january, accountKey: 'other-account' },
    reader([purchase]),
  );
  if (mine.kind !== 'complete' || theirs.kind !== 'complete') throw new Error('expected complete syncs');
  expect(mine.bookings[0]?.id).not.toBe(theirs.bookings[0]?.id);
});

test('commits every window booking with its match key, occurrence and digests together with the checkpoint', async () => {
  const outside = { ...purchase, bookingDate: '2026-01-03', valueDate: '2026-01-03', bankReference: 'outside reference' };
  expect(await syncAccount(store, january, reader([outside, purchase]))).toMatchObject({ kind: 'complete', added: 2 });
  const outsideRow = store.state().committed?.rows.find((row) => row.date === outside.bookingDate);
  const overlap = { ...january, from: '2026-01-10' };
  const twin = { ...purchase, bankReference: 'twin reference' };
  const result = await syncAccount(store, overlap, reader([purchase, twin, later], 'session-v2'));
  if (result.kind !== 'complete') throw new Error('expected a complete sync');

  const key = (booking: Booking) =>
    stateDigest(['booking', booking.bookingDate, booking.valueDate, booking.amountMinor.toString(), booking.currency]);
  const stored = (booking: Booking, occurrence: number): StoredBooking => ({
    ...booking,
    id: stateDigest(['booking-id', january.accountKey, key(booking), occurrence]),
    matchKey: key(booking),
    occurrence,
    textDigest: stateDigest(['text', booking.bankReference ?? null, booking.description ?? null]),
    referenceDigest: booking.bankReference ? stateDigest(['reference', booking.bankReference]) : null,
  });
  const closingBalance = { day: overlap.to, amountMinor: balance.amountMinor, currency: 'EUR' };
  const expected: Delivery = {
    bookings: [stored(purchase, 1), stored(twin, 2), stored(later, 1)],
    balance,
    added: 2,
    pending: [],
    closingBalance,
  };
  expect(store.deliveries.at(-1)).toEqual(expected);
  expect(ids(result.bookings)).toEqual(ids(expected.bookings));
  expect(ids(result.newBookings)).toEqual(ids(expected.bookings.slice(1)));
  expect(store.state()).toMatchObject({ session: 'session-v2', committed: { window: { from: overlap.from, to: overlap.to } } });
  expect(store.state().committed?.rows.find((row) => row.date === outside.bookingDate)).toEqual(outsideRow);
  expect(lastRun()).toBe('complete');
});

test('a replay still commits the window with no new bookings', async () => {
  expect(await syncAccount(store, january, reader([purchase]))).toMatchObject({ kind: 'complete' });
  expect(await syncAccount(store, january, reader([purchase]))).toMatchObject({ kind: 'complete', added: 0 });
  expect(store.deliveries).toHaveLength(2);
  expect(store.deliveries[1]?.added).toBe(0);
  expect(store.deliveries[1]?.bookings).toMatchObject([purchase]);
  expect(store.data.balances).toHaveLength(2);
});

test('a commit failure returns deliveryFailed, the next read sees the old state, and a retry keeps the IDs', async () => {
  expect(await syncAccount(store, january, reader([purchase]))).toMatchObject({ kind: 'complete' });
  const before = saved();
  const state = store.state();
  store.failNextCommit();
  expectSafeDiagnostic(await syncAccount(store, january, reader([purchase, later], 'session-v2'))).toEqual({
    kind: 'deliveryFailed',
    reason: 'deliveryFailed',
  });
  expect(saved()).toEqual(before);
  expect(lastRun()).toBe('rejected');
  const failedIds = ids(store.attempts.at(-1)?.bookings);
  expect(failedIds).toHaveLength(2);

  let seen: string | undefined;
  const retry = await syncAccount(store, january, async (window, session) => {
    seen = session;
    expect(store.data.runs.filter((run) => run.result === null)).toHaveLength(1);
    return reader([purchase, later])(window, session);
  });
  expect(seen).toBe(state.session ?? undefined);
  expect(retry).toMatchObject({ kind: 'complete', added: 1 });
  expect(ids(store.deliveries.at(-1)?.bookings)).toEqual(failedIds);
});

test('a lost commit requires recovery and a reset, then redelivers the same IDs', async () => {
  expect(await syncAccount(store, january, reader([purchase]))).toMatchObject({ kind: 'complete' });
  const before = saved();
  store.failNextCommit('lost');
  expectSafeDiagnostic(await syncAccount(store, january, reader([purchase, later]))).toEqual({
    kind: 'failed',
    reason: 'stateWriteFailed',
  });
  expect(saved()).toEqual(before);
  const attemptedIds = ids(store.attempts.at(-1)?.bookings);

  expect(await syncAccount(store, january, reader([purchase, later]))).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
  expect(await store.recoverInterruptedRun(loginKey, { acknowledgeUnknownOutcome: true })).toEqual({ kind: 'recovered' });
  expect(await store.resetAuth(loginKey)).toEqual({ kind: 'reset' });
  expect(await syncAccount(store, january, reader([purchase, later]))).toMatchObject({ kind: 'complete', added: 1 });
  expect(attemptedIds).toHaveLength(2);
  expect(ids(store.deliveries.at(-1)?.bookings)).toEqual(attemptedIds);
});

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

test('a committed delivery cannot be changed afterwards', async () => {
  const result = await syncAccount(store, january, reader([purchase]));
  const delivery = store.deliveries[0];
  if (!delivery) throw new Error('expected a delivery');
  const attempts: boolean[] = [];
  const attempt = (change: () => void) => {
    try {
      change();
      attempts.push(true);
    } catch {
      attempts.push(false);
    }
  };
  attempt(() => {
    (delivery.bookings[0] as { amountMinor: bigint }).amountMinor = 1n;
  });
  attempt(() => {
    (delivery.bookings as StoredBooking[]).length = 0;
  });
  attempt(() => {
    (delivery as { balance: unknown }).balance = undefined;
  });
  attempt(() => {
    (result as unknown as { bookings: SyncedBooking[] }).bookings.push({ ...later, id: 'forged' });
  });
  attempt(() => {
    (delivery.closingBalance as { amountMinor: bigint }).amountMinor = 1n;
  });
  expect(attempts).toEqual([false, false, false, false, false]);
  expect(result).toMatchObject({ kind: 'complete', added: 1, bookings: [purchase], newBookings: [purchase], balance });
  expect(await syncAccount(store, january, reader([purchase]))).toMatchObject({ kind: 'complete', added: 0 });
});

test('advancing reads must include the committed frontier even after a historical replay', async () => {
  expect(await syncAccount(store, january, reader([purchase]))).toMatchObject({ kind: 'complete', added: 1 });
  expect(await syncAccount(store, { ...january, to: '2026-01-05' }, reader([], undefined, '2026-01-05'))).toMatchObject({
    kind: 'complete',
    added: 0,
  });
  const before = saved();
  const advance = { ...january, from: '2026-02-01', to: '2026-02-05' };
  let calls = 0;
  const observe: ReadAccount = async () => {
    calls++;
    return confirmed([], 'next-session', advance.to, [], advance.to);
  };
  expectSafeDiagnostic(await syncAccount(store, advance, observe)).toEqual({
    kind: 'incomplete',
    reason: 'windowSkipsCheckpoint',
  });
  expect(calls).toBe(0);
  expect(saved()).toEqual(before);

  expect(await syncAccount(store, { ...advance, from: january.to }, observe)).toMatchObject({ kind: 'complete', added: 0 });
  expect(calls).toBe(1);
  expect(store.state().committed?.through).toBe(advance.to);
});

test('a complete read cannot cover dates after its booked balance observation', async () => {
  expect(await syncAccount(store, january, reader([purchase]))).toMatchObject({ kind: 'complete', added: 1 });
  const before = saved();
  const advance = { ...january, from: january.to, to: '2026-02-05' };
  const next = { ...purchase, bookingDate: advance.to, valueDate: advance.to };
  expectSafeDiagnostic(await syncAccount(store, advance, reader([next], 'next-session', '2026-02-04T23:30:00-02:00'))).toEqual({
    kind: 'incomplete',
    reason: 'readResultInvalid',
  });
  expect(saved()).toEqual(before);
  expect(await syncAccount(store, advance, reader([next], 'next-session', '2026-02-05T00:30:00+02:00'))).toMatchObject({
    kind: 'complete',
    added: 1,
  });
  expect(store.state().committed?.through).toBe(advance.to);
});

test.each([
  ['a date-only', '2026-01-31', '2026-01-31T00:00:00.000Z'],
  ['an offset', '2026-01-31T23:30:00-02:00', '2026-02-01T01:30:00.000Z'],
  ['a fractional', '2026-02-01T00:00:00.123456+00:00', '2026-02-01T00:00:00.123Z'],
] as const)('commits and returns %s balance observation as canonical ISO time', async (_name, observedAt, canonical) => {
  const result = await syncAccount(store, january, reader([purchase], undefined, observedAt));
  expect(result).toMatchObject({ kind: 'complete', added: 1, balance: { ...balance, observedAt: canonical } });
  expect(store.deliveries[0]?.balance?.observedAt).toBe(canonical);
  expect(store.state().committed?.balance).toEqual({ amountMinor: balance.amountMinor.toString(), currency: 'EUR', observedAt: canonical });
});

test('an edited description keeps the booking ID and commits the new text', async () => {
  const first = { ...purchase, bankReference: 'reference-A' };
  const second = { ...purchase, bankReference: 'reference-B' };
  const initial = await syncAccount(store, january, reader([first, second]));
  if (initial.kind !== 'complete') throw new Error('expected a complete sync');
  const [originalFirst, originalSecond] = initial.bookings;
  if (!originalFirst || !originalSecond) throw new Error('expected both committed bookings');

  const edited = { ...second, description: 'amended' };
  const result = await syncAccount(store, january, reader([edited, first]));
  const expected = [
    { ...edited, id: originalSecond.id },
    { ...first, id: originalFirst.id },
  ];
  const closingBalance = { day: january.to, amountMinor: balance.amountMinor, currency: 'EUR' };
  expect(result).toEqual({ kind: 'complete', added: 0, bookings: expected, newBookings: [], balance, pending: [], closingBalance });
  expect(store.data.bookings.get(originalSecond.id)).toMatchObject(edited);
});

test('an edited bank reference keeps the booking ID', async () => {
  const first = await syncAccount(store, january, reader([{ ...purchase, bankReference: 'original reference' }]));
  if (first.kind !== 'complete') throw new Error('expected a complete sync');

  const edited = { ...purchase, bankReference: 'corrected reference' };
  const result = await syncAccount(store, january, reader([edited]));
  expect(result.kind).toBe('complete');
  expect(result).toMatchObject({ added: 0, bookings: [{ ...edited, id: first.bookings[0]?.id }], newBookings: [] });
});

test('two same-key bookings both edited keep their ID set', async () => {
  const first = await syncAccount(store, january, reader([purchase, { ...purchase, description: 'original neighbour' }]));
  if (first.kind !== 'complete') throw new Error('expected a complete sync');
  const firstIds = ids(first.bookings);
  const edits = [
    { ...purchase, description: 'edited neighbour' },
    { ...purchase, description: 'edited purchase' },
  ];

  const result = await syncAccount(store, january, reader(edits));
  expect(result.kind).toBe('complete');
  expect(result).toMatchObject({
    added: 0,
    bookings: edits.map((booking, index) => ({ ...booking, id: firstIds[index] })),
    newBookings: [],
  });
});

test('a new same-key booking with unchanged neighbours gets the next ordinal and is the only new booking', async () => {
  const neighbour = { ...purchase, description: 'same-key neighbour' };
  const appended = { ...purchase, description: 'new occurrence' };
  const first = await syncAccount(store, january, reader([purchase, neighbour]));
  if (first.kind !== 'complete') throw new Error('expected a complete sync');

  const next = await syncAccount(store, january, reader([appended, neighbour, purchase]));
  expect(next.kind).toBe('complete');
  const key = stateDigest(['booking', purchase.bookingDate, purchase.valueDate, purchase.amountMinor.toString(), purchase.currency]);
  const third = { ...appended, id: stateDigest(['booking-id', january.accountKey, key, 3]) };
  expect(next).toMatchObject({ added: 1, bookings: [third, first.bookings[1], first.bookings[0]], newBookings: [third] });

  const replay = await syncAccount(store.reopen(), january, reader([neighbour, purchase, appended]));
  expect(replay).toMatchObject({ kind: 'complete', added: 0, bookings: [first.bookings[1], first.bookings[0], third], newBookings: [] });
});

test('a replaced same-key booking is treated as an edit', async () => {
  const original = { ...purchase, bankReference: 'original booking', description: 'original text' };
  const replacement = { ...purchase, bankReference: 'different booking', description: 'different text' };
  const first = await syncAccount(store, january, reader([original]));
  if (first.kind !== 'complete') throw new Error('expected a complete sync');

  const result = await syncAccount(store, january, reader([replacement]));
  expect(result.kind).toBe('complete');
  expect(result).toMatchObject({ added: 0, bookings: [{ ...replacement, id: first.bookings[0]?.id }], newBookings: [] });
});

test('leaves the checkpoint and session intact when a committed twin disappears or changes key', async () => {
  const first = { ...purchase, bankReference: 'reference-A' };
  const second = { ...purchase, bankReference: 'reference-B' };
  expect(await syncAccount(store, january, reader([first, second]))).toMatchObject({ kind: 'complete', added: 2 });
  const before = saved();

  const failures = [
    [first],
    [first, { ...second, amountMinor: 700n }],
    [first, { ...second, bookingDate: '2026-01-17' }],
    [first, { ...second, valueDate: '2026-01-20' }],
    [first, { ...second, currency: 'USD' }],
  ];
  for (const bookings of failures) {
    expectSafeDiagnostic(await syncAccount(store, january, reader(bookings, 'new-session'))).toEqual({
      kind: 'ambiguous',
      reason: 'committedBookingMissing',
    });
    expect(saved()).toEqual(before);
  }
  expect(store.attempts).toHaveLength(1);
  expect(await syncAccount(store, january, reader([second, first]))).toMatchObject({ kind: 'complete', added: 0 });
});

test('does not accept a new row reusing a reference outside the requested window', async () => {
  const oldRow = { ...purchase, bankReference: 'reused-reference' };
  const newRow = { ...oldRow, bookingDate: '2026-02-05', valueDate: '2026-02-06' };
  const february = { ...january, from: '2026-02-01', to: '2026-02-28' };
  expect(await syncAccount(store, january, reader([oldRow]))).toMatchObject({ kind: 'complete' });
  const before = saved();
  expectSafeDiagnostic(await syncAccount(store, { ...february, from: january.to }, reader([newRow], undefined, february.to))).toEqual({
    kind: 'ambiguous',
    reason: 'referenceReused',
  });
  expect(saved()).toEqual(before);

  const bothDates = { ...january, to: february.to };
  expect(await syncAccount(store, bothDates, reader([newRow, oldRow], undefined, bothDates.to))).toMatchObject({
    kind: 'complete',
    added: 1,
  });
  expect(await syncAccount(store, february, reader([newRow], undefined, february.to))).toMatchObject({
    kind: 'complete',
    added: 0,
  });
});

test('an edited committed occurrence may reuse a reference outside the window but a new one may not', async () => {
  const earlier = { ...purchase, bookingDate: '2026-01-05', valueDate: '2026-01-05' };
  const referenced = { ...earlier, bankReference: 'outside reference' };
  const first = await syncAccount(store, january, reader([earlier, referenced, purchase]));
  if (first.kind !== 'complete') throw new Error('expected a complete sync');
  const before = saved();
  const overlap = { ...january, from: '2026-01-10' };
  const edited = { ...purchase, bankReference: referenced.bankReference };
  const appended = { ...purchase, description: 'new occurrence' };

  expectSafeDiagnostic(await syncAccount(store, overlap, reader([edited, purchase]))).toEqual({
    kind: 'ambiguous',
    reason: 'referenceReused',
  });
  expect(saved()).toEqual(before);
  const result = await syncAccount(store, overlap, reader([edited, appended]));
  expect(result.kind).toBe('complete');
  expect(result).toMatchObject({ added: 1, bookings: [{ ...edited, id: first.bookings[2]?.id }, appended], newBookings: [appended] });
});

test('accepts an authoritative empty booked period and refuses a pending row among the bookings', async () => {
  const pendingRow = { ...purchase, entryStatus: 'pending', description: privateCanary } as unknown as Booking;
  expect(await syncAccount(store, january, reader([]))).toMatchObject({ kind: 'complete', added: 0, bookings: [], balance });
  expect(store.deliveries[0]?.bookings).toEqual([]);
  expect(await syncAccount(store, january, reader([purchase]))).toMatchObject({
    kind: 'complete',
    added: 1,
    bookings: [purchase],
    balance,
  });
  const before = saved();
  for (const bookings of [[pendingRow], [purchase, pendingRow]]) {
    const result = await syncAccount(store, january, reader(bookings));
    expectSafeDiagnostic(result).toEqual({ kind: 'incomplete', reason: 'readResultInvalid' });
    expect(JSON.stringify(result)).not.toContain(privateCanary);
    expect(saved()).toEqual(before);
    expect(lastRun()).toBe('noChange');
  }
  expect(store.deliveries).toHaveLength(2);
});

test.each(['mt940', 'camt'] as const)(
  '%s: a confirmed empty period advances the checkpoint and stores its closing balance',
  async (format) => {
    const emptyStore = new MemoryAccountStore(fakeIng.accountKey);
    const reader = createIngReader(fakeIng, fakeIngBank('empty-period', format).exchange, fakeNow);
    const closingBalance = { day: fakeWindow.to, amountMinor: 10000n, currency: 'EUR' };
    expect(await syncAccount(emptyStore, fakeWindow, reader)).toMatchObject({ kind: 'complete', added: 0, bookings: [], closingBalance });
    expect(emptyStore.data.checkpoint?.through).toBe(fakeWindow.to);
    expect(emptyStore.data.closingBalances).toEqual([closingBalance]);
  },
);

test('passes checked copies of the pending entries to the delivery and the result', async () => {
  const extra = { ...reserved, entryStatus: 'pending', note: privateCanary } as PendingEntry;
  const result = await syncAccount(store, january, async () => confirmed([purchase], 'session-v1', balance.observedAt, [extra, undated]));
  if (result.kind !== 'complete') throw new Error('expected a complete sync');
  expect(result.pending).toEqual([reserved, undated]);
  expect(result.pending.every((entry) => Object.isFrozen(entry))).toBe(true);
  expect(store.deliveries.at(-1)?.pending).toEqual([reserved, undated]);
  expect(store.data.pending).toEqual([reserved, undated]);
  expect(JSON.stringify(result, (_key, value) => (typeof value === 'bigint' ? value.toString() : value))).not.toContain(privateCanary);

  const cleared = await syncAccount(store, january, reader([purchase]));
  expect(cleared).toMatchObject({ kind: 'complete', added: 0, pending: [] });
  expect(store.deliveries.at(-1)?.pending).toEqual([]);
  expect(store.data.pending).toEqual([]);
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

function withClosing(closingBalance: unknown, bookings: readonly Booking[] = [purchase, later]): ReadAccount {
  return async () => ({ ...confirmed(bookings, 'session-v2'), closingBalance }) as unknown as ReadResult;
}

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

test('a complete read delivers its closing balance', async () => {
  const closingBalance = { day: january.to, amountMinor: -9_007_199_254_740_993n, currency: 'EUR' };
  const result = await syncAccount(store, january, withClosing({ ...closingBalance, note: privateCanary }));
  if (result.kind !== 'complete') throw new Error('expected a complete sync');
  expect(result.closingBalance).toEqual(closingBalance);
  expect(Object.isFrozen(result.closingBalance)).toBe(true);
  expect(store.deliveries.at(-1)?.closingBalance).toEqual(closingBalance);
  expect(store.data.closingBalances).toEqual([closingBalance]);
  expect(JSON.stringify(result, (_key, value) => (typeof value === 'bigint' ? value.toString() : value))).not.toContain(privateCanary);
});

test('a complete read without a closing balance is incomplete and saves nothing', async () => {
  const { closingBalance: _closing, ...withoutClosing } = confirmed([purchase, later], 'session-v2') as Extract<
    ReadResult,
    { kind: 'complete' }
  >;
  await expectNothingSaved(async () => withoutClosing as unknown as ReadResult);
});

test('a closing balance on another day than the window end is incomplete', async () => {
  await expectNothingSaved(withClosing({ day: '2026-01-30', amountMinor: balance.amountMinor, currency: 'EUR' }));
});

test('a closing balance in another currency than the booked balance is incomplete', async () => {
  await expectNothingSaved(withClosing({ day: january.to, amountMinor: balance.amountMinor, currency: 'USD' }));
});

test.each([
  ['null', null],
  ['a list', [january.to, balance.amountMinor, 'EUR']],
  ['an invalid day', { day: '2026-02-30', amountMinor: 1n, currency: 'EUR' }],
  ['a day after the window end', { day: '2026-02-01', amountMinor: 1n, currency: 'EUR' }],
  ['a number amount', { day: january.to, amountMinor: 1, currency: 'EUR' }],
  ['a string amount', { day: january.to, amountMinor: '1', currency: 'EUR' }],
  ['an oversized amount', { day: january.to, amountMinor: 10n ** 200n, currency: 'EUR' }],
  ['a lower-case currency', { day: january.to, amountMinor: 1n, currency: 'eur' }],
  ['no currency', { day: january.to, amountMinor: 1n }],
] as const)('a closing balance with %s is incomplete and saves nothing', async (_name, closingBalance) => {
  await expectNothingSaved(withClosing(closingBalance));
});

test('a failed delivery keeps the stored pending entries', async () => {
  expect(await syncAccount(store, january, async () => confirmed([purchase], 'session-v1', balance.observedAt, [reserved]))).toMatchObject({
    kind: 'complete',
  });
  store.failNextCommit('rejected');
  const result = await syncAccount(store, january, async () => confirmed([purchase], 'session-v2', balance.observedAt, [undated]));
  expect(result).toEqual({ kind: 'deliveryFailed', reason: 'deliveryFailed' });
  expect(store.attempts.at(-1)?.pending).toEqual([undated]);
  expect(store.data.pending).toEqual([reserved]);
});

test('pending entries leave the added count, the bookings and the committed evidence unchanged', async () => {
  const plain = new MemoryAccountStore(january.accountKey);
  expect(await syncAccount(store, january, reader([purchase]))).toMatchObject({ kind: 'complete' });
  expect(await syncAccount(plain, january, reader([purchase]))).toMatchObject({ kind: 'complete' });
  const withPending = await syncAccount(store, january, async () =>
    confirmed([purchase, later, later], 'session-v1', balance.observedAt, [reserved, undated]),
  );
  const withoutPending = await syncAccount(plain, january, async () =>
    confirmed([purchase, later, later], 'session-v1', balance.observedAt, []),
  );
  if (withPending.kind !== 'complete' || withoutPending.kind !== 'complete') throw new Error('expected complete syncs');
  expect(withPending.added).toBe(2);
  expect(withPending.added).toBe(withoutPending.added);
  expect(withPending.bookings).toEqual(withoutPending.bookings);
  expect(withPending.newBookings).toEqual(withoutPending.newBookings);
  expect(store.deliveries.at(-1)?.bookings).toEqual(plain.deliveries.at(-1)?.bookings);
  expect(store.deliveries.at(-1)?.added).toBe(plain.deliveries.at(-1)?.added);
  expect(store.state().committed?.rows).toEqual(plain.state().committed?.rows);
  expect([...store.data.bookings.values()]).toEqual([...plain.data.bookings.values()]);
  expect(store.data.pending).toEqual([reserved, undated]);
  expect(plain.data.pending).toEqual([]);
});

test('a pending entry in a foreign currency fails the delivery and keeps the stored state and pending entries', async () => {
  expect(await syncAccount(store, january, async () => confirmed([purchase], 'session-v1', balance.observedAt, [reserved]))).toMatchObject({
    kind: 'complete',
  });
  const before = saved();
  const foreign: PendingEntry = { ...undated, currency: 'USD', description: privateCanary };
  const result = await syncAccount(store, january, async () =>
    confirmed([purchase, later], 'session-v2', balance.observedAt, [undated, foreign]),
  );
  expectSafeDiagnostic(result).toEqual({ kind: 'deliveryFailed', reason: 'deliveryFailed' });
  expect(JSON.stringify(result)).not.toContain(privateCanary);
  expect(store.attempts.at(-1)?.pending).toEqual([undated, foreign]);
  expect(saved()).toEqual(before);
  expect(store.data.pending).toEqual([reserved]);
  expect(lastRun()).toBe('rejected');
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

const retryWindow = { accountKey: 'synthetic-fresh-process', from: '2026-01-01', to: '2026-01-31' };
const retryText = {
  first: { description: 'original first', bankReference: 'reference-first' },
  second: { description: 'original second', bankReference: 'reference-second' },
  edit: { description: 'edited first', bankReference: 'reference-edited' },
  third: { description: 'new third', bankReference: 'reference-third' },
};

function retryReader(text: readonly { description: string; bankReference: string }[]): ReadAccount {
  return reader(
    text.map((booking) => ({
      ...booking,
      bookingDate: '2026-01-18',
      valueDate: '2026-01-19',
      amountMinor: -550n,
      currency: 'EUR',
      entryStatus: 'booked',
    })),
    'synthetic-session',
  );
}

function textById(bookings: readonly SyncedBooking[] | readonly StoredBooking[] | undefined) {
  return new Map((bookings ?? []).map(({ id, description, bankReference }) => [id, { description, bankReference }]));
}

test.each([
  ['rejected', 'deliveryFailed', 'deliveryFailed'],
  ['lost', 'failed', 'stateWriteFailed'],
] as const)('a reopened store retries a %s commit with the edited twin and the new occurrence', async (failure, kind, reason) => {
  const initialStore = new MemoryAccountStore(retryWindow.accountKey);
  const initial = await syncAccount(initialStore, retryWindow, retryReader([retryText.first, retryText.second]));
  if (initial.kind !== 'complete') throw new Error('expected a complete sync');
  const [first, second] = initial.bookings;
  if (!first || !second || first.id === second.id) throw new Error('Missing initial bookings');
  const before = saved(initialStore);

  const failing = initialStore.reopen();
  failing.failNextCommit(failure);
  const changed = retryReader([retryText.second, retryText.edit, retryText.third]);
  expect(await syncAccount(failing, retryWindow, changed)).toEqual({ kind, reason });
  expect(saved(failing)).toEqual(before);
  const attempted = failing.attempts[0];
  const third = attempted?.bookings.find((booking) => booking.id !== first.id && booking.id !== second.id);
  if (!attempted || !third) throw new Error('Missing attempted delivery');

  const retrying = failing.reopen();
  if (failure === 'lost') {
    expect(await syncAccount(retrying, retryWindow, changed)).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
    expect(await retrying.recoverInterruptedRun(loginKey, { acknowledgeUnknownOutcome: true })).toEqual({
      kind: 'recovered',
    });
    expect(await syncAccount(retrying, retryWindow, changed)).toEqual({ kind: 'authHalted' });
    expect(await retrying.resetAuth(loginKey)).toEqual({ kind: 'reset' });
  }
  const retried = await syncAccount(retrying, retryWindow, changed);
  if (retried.kind !== 'complete') throw new Error('expected a complete retry');
  const expected = new Map([
    [first.id, retryText.edit],
    [second.id, retryText.second],
    [third.id, retryText.third],
  ]);
  expect({
    added: retried.added,
    attempted: Bun.deepEquals(textById(attempted.bookings), expected),
    retried: Bun.deepEquals(textById(retried.bookings), expected),
    newBookings: ids(retried.newBookings),
  }).toEqual({ added: 1, attempted: true, retried: true, newBookings: [third.id] });
});
