import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BookedBalance, Booking, ReadAccount, ReadResult, ReadWindow } from '../src/banking/fints/types';
import { LocalStateStore } from '../src/banking/state-store';
import { syncAccount } from '../src/banking/sync';

const january = { accountKey: 'synthetic-account', from: '2026-01-01', to: '2026-01-31' } as const;
const balance: BookedBalance = { kind: 'booked', amountMinor: 9_007_199_254_740_993n, currency: 'EUR', observedAt: '2026-01-31T10:00:00Z' };
const purchase: Booking = {
  entryStatus: 'booked', bookingDate: '2026-01-18', valueDate: '2026-01-19',
  amountMinor: -550n, currency: 'EUR', description: 'synthetic purchase text',
};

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
  expect(await syncAccount(store, january, reader([earlier, purchase, purchase]))).toMatchObject({
    kind: 'complete', added: 3, bookings: [earlier, purchase, purchase], balance,
  });

  const overlap = { ...january, from: '2026-01-10', to: '2026-02-05' };
  const freshStore = new LocalStateStore(directory);
  const more: ReadAccount = async (window, session) => {
    expect(window).toEqual(overlap);
    expect(session).toBe('session-v1');
    return confirmed([purchase, purchase, purchase], 'session-v2', overlap.to);
  };
  expect(await syncAccount(freshStore, overlap, more)).toMatchObject({ kind: 'complete', added: 1 });
  expect(await syncAccount(freshStore, overlap, reader([purchase, purchase, purchase], undefined, overlap.to)))
    .toMatchObject({ kind: 'complete', added: 0 });
  expect(await syncAccount(freshStore, { ...january, to: '2026-01-05' }, reader([earlier], undefined, '2026-01-05')))
    .toMatchObject({ kind: 'complete', added: 0 });
  expect(JSON.parse(await stateBytes()).state.committed.through).toBe('2026-02-05');
});

test('assigns stable IDs that distinguish twins', async () => {
  const first = await syncAccount(store, january, reader([purchase, purchase]));
  if (first.kind !== 'complete') throw new Error('expected a complete sync');
  const ids = first.bookings.map(booking => booking.id);
  expect(ids).toHaveLength(2);
  expect(ids[0]).toMatch(/^[0-9a-f]{64}$/);
  expect(ids[0]).not.toBe(ids[1]);

  const replay = await syncAccount(store, january, reader([purchase, purchase]));
  if (replay.kind !== 'complete') throw new Error('expected a complete sync');
  expect(replay.bookings.map(booking => booking.id)).toEqual(ids);

  const otherDirectory = await mkdtemp(join(tmpdir(), 'finance-sync-'));
  try {
    const fresh = await syncAccount(new LocalStateStore(otherDirectory), january, reader([purchase, purchase]));
    if (fresh.kind !== 'complete') throw new Error('expected a complete sync');
    expect(fresh.bookings.map(booking => booking.id)).toEqual(ids);
  } finally {
    await rm(otherDirectory, { recursive: true, force: true });
  }
});

test('reports only bookings above the committed count as new', async () => {
  const first = await syncAccount(store, january, reader([purchase, purchase]));
  if (first.kind !== 'complete') throw new Error('expected a complete sync');
  expect(first.newBookings.map(booking => booking.id)).toEqual(first.bookings.map(booking => booking.id));
  const earlierIds = first.bookings.map(booking => booking.id);

  const next = await syncAccount(store, january, reader([purchase, purchase, purchase]));
  if (next.kind !== 'complete') throw new Error('expected a complete sync');
  expect(next.added).toBe(1);
  expect(next.newBookings).toHaveLength(1);
  expect(earlierIds).not.toContain(next.newBookings[0]?.id);
  expect(next.bookings.map(booking => booking.id).filter(id => earlierIds.includes(id))).toEqual(earlierIds);

  const replay = await syncAccount(store, january, reader([purchase, purchase, purchase]));
  expect(replay).toMatchObject({ kind: 'complete', added: 0, newBookings: [] });
});

test('the same booking in another account gets another ID', async () => {
  const mine = await syncAccount(store, january, reader([purchase]));
  const otherDirectory = await mkdtemp(join(tmpdir(), 'finance-sync-'));
  try {
    const theirs = await syncAccount(new LocalStateStore(otherDirectory), { ...january, accountKey: 'other-account' }, reader([purchase]));
    if (mine.kind !== 'complete' || theirs.kind !== 'complete') throw new Error('expected complete syncs');
    expect(mine.bookings[0]?.id).not.toBe(theirs.bookings[0]?.id);
  } finally {
    await rm(otherDirectory, { recursive: true, force: true });
  }
});

test('advancing reads must include the committed frontier even after a historical replay', async () => {
  expect(await syncAccount(store, january, reader([purchase]))).toMatchObject({ kind: 'complete', added: 1 });
  expect(await syncAccount(store, { ...january, to: '2026-01-05' }, reader([], undefined, '2026-01-05')))
    .toMatchObject({ kind: 'complete', added: 0 });
  const before = await stateBytes();
  const advance = { ...january, from: '2026-02-01', to: '2026-02-05' };
  let calls = 0;
  const observe: ReadAccount = async () => {
    calls++;
    return confirmed([], 'next-session', advance.to);
  };
  expect(await syncAccount(store, advance, observe)).toEqual({ kind: 'incomplete' });
  expect(calls).toBe(0);
  expect(await stateBytes()).toBe(before);

  expect(await syncAccount(store, { ...advance, from: january.to }, observe)).toMatchObject({ kind: 'complete', added: 0 });
  expect(calls).toBe(1);
  expect(JSON.parse(await stateBytes()).state.committed.through).toBe(advance.to);
});

test('a complete read cannot cover dates after its booked balance observation', async () => {
  expect(await syncAccount(store, january, reader([purchase]))).toMatchObject({ kind: 'complete', added: 1 });
  const before = await stateBytes();
  const advance = { ...january, from: january.to, to: '2026-02-05' };
  const later = { ...purchase, bookingDate: advance.to, valueDate: advance.to };
  expect(await syncAccount(store, advance, reader([later], 'next-session', '2026-02-04T23:30:00-02:00')))
    .toEqual({ kind: 'incomplete' });
  expect(await stateBytes()).toBe(before);
  expect(await syncAccount(store, advance, reader([later], 'next-session', '2026-02-05T00:30:00+02:00')))
    .toMatchObject({ kind: 'complete', added: 1 });
  expect(JSON.parse(await stateBytes()).state.committed.through).toBe(advance.to);
});

test('leaves the checkpoint and session intact when a committed twin disappears or mutates', async () => {
  const first = { ...purchase, bankReference: 'reference-A' };
  const second = { ...purchase, bankReference: 'reference-B' };
  expect(await syncAccount(store, january, reader([first, second]))).toMatchObject({ kind: 'complete', added: 2 });
  const before = await stateBytes();

  const failures = [[first], [first, { ...second, amountMinor: 700n }], [first, { ...second, description: 'amended' }], [first, first]];
  for (const bookings of failures) {
    expect(await syncAccount(store, january, reader(bookings, 'new-session'))).toEqual({ kind: 'ambiguous' });
    expect(await stateBytes()).toBe(before);
  }
  expect(await syncAccount(store, january, reader([second, first]))).toMatchObject({ kind: 'complete', added: 0 });
});

test('does not accept a new row reusing a reference outside the requested window', async () => {
  const oldRow = { ...purchase, bankReference: 'reused-reference' };
  const newRow = { ...oldRow, bookingDate: '2026-02-05', valueDate: '2026-02-06' };
  const february = { ...january, from: '2026-02-01', to: '2026-02-28' };
  expect(await syncAccount(store, january, reader([oldRow]))).toMatchObject({ kind: 'complete' });
  const before = await stateBytes();
  expect(await syncAccount(store, { ...february, from: january.to }, reader([newRow], undefined, february.to)))
    .toEqual({ kind: 'ambiguous' });
  expect(await stateBytes()).toBe(before);

  const bothDates = { ...january, to: february.to };
  expect(await syncAccount(store, bothDates, reader([newRow, oldRow], undefined, bothDates.to)))
    .toMatchObject({ kind: 'complete', added: 1 });
  expect(await syncAccount(store, february, reader([newRow], undefined, february.to))).toMatchObject({ kind: 'complete', added: 0 });
});

test('does not count pending rows and accepts an authoritative empty booked period', async () => {
  const pending = { ...purchase, entryStatus: 'pending' } as const;
  expect(await syncAccount(store, january, reader([pending]))).toMatchObject({ kind: 'complete', added: 0, bookings: [], balance });
  expect(await syncAccount(store, january, reader([purchase]))).toMatchObject({ kind: 'complete', added: 1, bookings: [purchase], balance });
  expect(await syncAccount(store, january, reader([pending]))).toEqual({ kind: 'ambiguous' });
});

test('unconfirmed, malformed and thrown reads cannot commit a new snapshot', async () => {
  expect(await syncAccount(store, january, reader([purchase]))).toMatchObject({ kind: 'complete' });
  const before = await stateBytes();
  const cases: ReadResult[] = [
    { kind: 'actionRequired' }, { kind: 'incomplete' }, { kind: 'failed', authRejected: false },
    confirmed([purchase], 'session\nwire-message'),
    confirmed([{ ...purchase, bookingDate: '2026-02-01' }]),
    { kind: 'complete', bookings: [purchase], balance: { ...balance, observedAt: '2026-02-30' }, session: 'session-v2' },
  ];
  for (const result of cases) {
    expect(await syncAccount(store, january, async () => result)).toEqual({ kind: result.kind === 'complete' ? 'incomplete' : result.kind });
    expect(await stateBytes()).toBe(before);
  }
  expect(await syncAccount(store, january, async () => { throw new Error('synthetic wire text'); })).toEqual({ kind: 'failed' });
  expect(await stateBytes()).toBe(before);
});

test('invalid windows do not call the reader', async () => {
  let calls = 0;
  const windows: ReadWindow[] = [
    { ...january, from: '2026-02-30' }, { ...january, to: '2025-12-31' }, { ...january, accountKey: ' ' },
  ];
  for (const window of windows) {
    expect(await syncAccount(store, window, async () => {
      calls++;
      return confirmed([]);
    })).toEqual({ kind: 'failed' });
  }
  expect(calls).toBe(0);
});

test('explicit auth rejection halts fresh stores until the owner resets that account', async () => {
  expect(await syncAccount(store, january, reader([purchase]))).toMatchObject({ kind: 'complete' });
  expect(await syncAccount(store, january, async () => ({ kind: 'failed', authRejected: false }))).toEqual({ kind: 'failed' });
  expect(await syncAccount(store, january, async () => ({ kind: 'failed', authRejected: true }))).toEqual({ kind: 'authHalted' });

  const freshStore = new LocalStateStore(directory);
  let calls = 0;
  const observeReset: ReadAccount = async (_window, session) => {
    calls++;
    expect(session).toBeUndefined();
    return confirmed([purchase]);
  };
  expect(await syncAccount(freshStore, january, observeReset)).toEqual({ kind: 'authHalted' });
  expect(await freshStore.resetAuth('different-account')).toEqual({ kind: 'failed' });
  expect(await syncAccount(freshStore, january, observeReset)).toEqual({ kind: 'authHalted' });
  expect(calls).toBe(0);
  expect(await freshStore.resetAuth(january.accountKey)).toEqual({ kind: 'reset' });
  expect(await syncAccount(freshStore, january, observeReset)).toMatchObject({ kind: 'complete', added: 0 });
  expect(calls).toBe(1);
});
