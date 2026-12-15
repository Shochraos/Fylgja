import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { newSessionToken } from '../../src/auth/session-token';
import type { ApiServer } from '../fixtures/api-server';
import { body, expectFailure, grantViewer, type Reader, seedAccount, seedBookings, seedReader, seedRun } from '../fixtures/read-api-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

interface PendingEntry {
  readonly position: number;
  readonly bookingDate: string | null;
  readonly valueDate: string | null;
  readonly amountMinor: bigint;
}

interface Account {
  readonly id: string;
  readonly displayName: string;
}

interface Answer {
  readonly transactions: readonly Record<string, unknown>[];
  readonly uncategorized: number;
}

async function seedOwner(server: ApiServer, username: string): Promise<Reader> {
  const reader = await seedReader(server.app, server.sql, username);
  await server.sql`delete from pending_bookings where account_id = ${reader.held.accountId}`;
  await server.sql`delete from bookings where account_id = ${reader.held.accountId}`;
  const { token, hash } = newSessionToken();
  await server.app.sessions.create(reader.userId, hash, server.app.clock());
  return { ...reader, cookie: `ft_session=${token}` };
}

async function ownedAccount(sql: SQL, reader: Reader, key: string): Promise<Account> {
  return { id: await seedAccount(sql, reader, key), displayName: key };
}

async function seedPending(sql: SQL, accountId: string, entries: readonly PendingEntry[]): Promise<void> {
  const runId = await seedRun(sql, accountId);
  for (const { position, bookingDate, valueDate, amountMinor } of entries)
    await sql`
      insert into pending_bookings (account_id, sync_run_id, position, booking_date, value_date, amount_minor, currency, description)
      values (${accountId}, ${runId}, ${position}, ${bookingDate}, ${valueDate}, ${amountMinor.toString()}, 'EUR', ${`pending ${position}`})`;
}

async function created(server: ApiServer, userId: string, name: string): Promise<string> {
  const result = await server.app.categories.create(userId, { name, colour: 1 });
  if (typeof result === 'string') throw new Error(result);
  return result.id;
}

async function transferOf(server: ApiServer, userId: string): Promise<string> {
  const transfer = (await server.app.categories.list(userId)).find((category) => category.builtIn === 'transfer');
  if (transfer === undefined) throw new Error('no Transfer');
  return transfer.id;
}

async function assigned(server: ApiServer, userId: string, ids: readonly (string | undefined)[], categoryId: string): Promise<void> {
  expect(
    await server.app.categories.assign(
      userId,
      ids.map((id) => id ?? ''),
      categoryId,
    ),
  ).toBe('done');
}

async function coOwn(sql: SQL, accountId: string, reader: Reader): Promise<void> {
  await sql`insert into account_access (account_id, user_id, role) values (${accountId}, ${reader.userId}, 'owner')`;
}

function booked(
  account: Account,
  id: string | undefined,
  day: string,
  amountMinor: string,
  index: number,
  categoryId: string | null = null,
) {
  return {
    kind: 'booked',
    account,
    id,
    bookingDate: day,
    valueDate: day,
    amountMinor,
    currency: 'EUR',
    description: `text ${index}`,
    categoryId,
  };
}

function pending(account: Account, position: number, bookingDate: string | null, valueDate: string | null, amountMinor: string) {
  return { kind: 'pending', account, position, bookingDate, valueDate, amountMinor, currency: 'EUR', description: `pending ${position}` };
}

async function answer(server: ApiServer, reader: Reader, query = ''): Promise<Answer> {
  return (await body(server, `/api/transactions${query}`, reader)) as Answer;
}

describe.skipIf(!databaseAvailable)('recent transactions', () => {
  const shared = sharedServer({ clock: () => new Date('2026-12-15T12:00:00Z') });

  test('lists booked and pending entries of owned accounts, newest first', async () => {
    const server = shared();
    const alice = await seedOwner(server, 'alice-newest');
    const main = await ownedAccount(server.sql, alice, 'alice-newest-main');
    const ids = await seedBookings(server.sql, main.id, [
      { bookingDate: '2026-12-10', amountMinor: -100n },
      { bookingDate: '2026-12-12', amountMinor: 2500n },
    ]);
    await seedPending(server.sql, main.id, [{ position: 1, bookingDate: '2026-12-12', valueDate: '2026-12-13', amountMinor: -50n }]);
    expect(await answer(server, alice)).toEqual({
      transactions: [
        pending(main, 1, '2026-12-12', '2026-12-13', '-50'),
        booked(main, ids[1], '2026-12-12', '2500', 1),
        booked(main, ids[0], '2026-12-10', '-100', 0),
      ],
      uncategorized: 2,
    });
  });

  test('a pending entry without a booking date sorts by its value date', async () => {
    const server = shared();
    const alice = await seedOwner(server, 'alice-value-day');
    const main = await ownedAccount(server.sql, alice, 'alice-value-day-main');
    const ids = await seedBookings(server.sql, main.id, [
      { bookingDate: '2026-12-10', amountMinor: -100n },
      { bookingDate: '2026-12-12', amountMinor: -200n },
    ]);
    await seedPending(server.sql, main.id, [
      { position: 1, bookingDate: null, valueDate: '2026-12-11', amountMinor: -30n },
      { position: 2, bookingDate: '2026-12-09', valueDate: '2026-12-13', amountMinor: -40n },
    ]);
    expect(await answer(server, alice)).toEqual({
      transactions: [
        booked(main, ids[1], '2026-12-12', '-200', 1),
        pending(main, 1, null, '2026-12-11', '-30'),
        booked(main, ids[0], '2026-12-10', '-100', 0),
        pending(main, 2, '2026-12-09', '2026-12-13', '-40'),
      ],
      uncategorized: 2,
    });
  });

  test('ties keep the bookings route order', async () => {
    const server = shared();
    const alice = await seedOwner(server, 'alice-ties');
    const first = await ownedAccount(server.sql, alice, 'alice-ties-first');
    const second = await ownedAccount(server.sql, alice, 'alice-ties-second');
    const ids = await seedBookings(server.sql, first.id, [
      { bookingDate: '2026-12-05', amountMinor: -1n },
      { bookingDate: '2026-12-05', amountMinor: -2n },
    ]);
    for (const account of [first, second])
      await seedPending(server.sql, account.id, [
        { position: 2, bookingDate: '2026-12-06', valueDate: null, amountMinor: -20n },
        { position: 1, bookingDate: '2026-12-06', valueDate: null, amountMinor: -10n },
      ]);
    const [low, high] = [first, second].sort((left, right) => (left.id < right.id ? -1 : 1));
    const [top, bottom] = [0, 1].sort((left, right) => ((ids[left] ?? '') > (ids[right] ?? '') ? -1 : 1));
    if (low === undefined || high === undefined || top === undefined || bottom === undefined) throw new Error('no order');
    expect((await answer(server, alice)).transactions).toEqual([
      pending(low, 1, '2026-12-06', null, '-10'),
      pending(low, 2, '2026-12-06', null, '-20'),
      pending(high, 1, '2026-12-06', null, '-10'),
      pending(high, 2, '2026-12-06', null, '-20'),
      booked(first, ids[top], '2026-12-05', `-${top + 1}`, top),
      booked(first, ids[bottom], '2026-12-05', `-${bottom + 1}`, bottom),
    ]);
  });

  test('co-owned accounts count, view-only accounts do not', async () => {
    const server = shared();
    const alice = await seedOwner(server, 'alice-shares');
    const bob = await seedOwner(server, 'bob-shares');
    const joint = await ownedAccount(server.sql, alice, 'alice-shares-joint');
    const viewed = await ownedAccount(server.sql, alice, 'alice-shares-viewed');
    const [jointId] = await seedBookings(server.sql, joint.id, [{ bookingDate: '2026-12-03', amountMinor: -300n }]);
    await seedBookings(server.sql, viewed.id, [{ bookingDate: '2026-12-04', amountMinor: -400n }]);
    await seedPending(server.sql, viewed.id, [{ position: 1, bookingDate: '2026-12-05', valueDate: null, amountMinor: -5n }]);
    await coOwn(server.sql, joint.id, bob);
    await grantViewer(server.sql, bob.userId, { accountId: viewed.id });
    expect(await answer(server, bob)).toEqual({ transactions: [booked(joint, jointId, '2026-12-03', '-300', 0)], uncategorized: 1 });
  });

  test("categoryId is the caller's own category", async () => {
    const server = shared();
    const alice = await seedOwner(server, 'alice-category');
    const bob = await seedOwner(server, 'bob-category');
    const joint = await ownedAccount(server.sql, alice, 'alice-category-joint');
    const [id] = await seedBookings(server.sql, joint.id, [{ bookingDate: '2026-12-03', amountMinor: -300n }]);
    await coOwn(server.sql, joint.id, bob);
    const food = await created(server, alice.userId, 'Food');
    await assigned(server, alice.userId, [id], food);
    expect(await answer(server, alice)).toEqual({ transactions: [booked(joint, id, '2026-12-03', '-300', 0, food)], uncategorized: 0 });
    expect(await answer(server, bob)).toEqual({ transactions: [booked(joint, id, '2026-12-03', '-300', 0)], uncategorized: 1 });
  });

  test('limit defaults to 10 and caps at 50', async () => {
    const server = shared();
    const alice = await seedOwner(server, 'alice-limit');
    const main = await ownedAccount(server.sql, alice, 'alice-limit-main');
    const days = Array.from({ length: 12 }, (_, index) => `2026-12-${String(index + 1).padStart(2, '0')}`);
    await seedBookings(
      server.sql,
      main.id,
      days.map((bookingDate) => ({ bookingDate, amountMinor: -1n })),
    );
    const newest = (entries: Answer) => entries.transactions.map((entry) => entry.bookingDate);
    const descending = [...days].reverse();
    expect(newest(await answer(server, alice))).toEqual(descending.slice(0, 10));
    expect(newest(await answer(server, alice, '?foo=1'))).toEqual(descending.slice(0, 10));
    expect(newest(await answer(server, alice, '?limit=3'))).toEqual(descending.slice(0, 3));
    expect(await answer(server, alice, '?limit=50')).toEqual({ transactions: expect.any(Array), uncategorized: 12 });
    expect(newest(await answer(server, alice, '?limit=50'))).toEqual(descending);
    for (const query of ['limit=0', 'limit=51', 'limit=x', 'limit=', 'limit=-1', 'limit=1.5'])
      await expectFailure(server, `/api/transactions?${query}`, alice, 400, 'invalidRequest');
  });

  test('answers signInRequired without a session', async () => {
    const response = await shared().get('/api/transactions');
    expect(`${response.status} ${await response.text()}`).toBe('401 {"error":"signInRequired"}');
  });
});

describe.skipIf(!databaseAvailable)('recent transactions at the Berlin month boundary', () => {
  const shared = sharedServer({ clock: () => new Date('2026-12-31T23:30:00Z') });

  test("uncategorized counts this Berlin month's uncategorised bookings", async () => {
    const server = shared();
    const alice = await seedOwner(server, 'alice-month');
    const bob = await seedOwner(server, 'bob-month');
    const main = await ownedAccount(server.sql, alice, 'alice-month-main');
    const ids = await seedBookings(server.sql, main.id, [
      { bookingDate: '2026-12-31', amountMinor: -1n },
      { bookingDate: '2027-01-01', amountMinor: -2n },
      { bookingDate: '2027-01-01', amountMinor: -3n },
      { bookingDate: '2027-01-01', amountMinor: -4n },
      { bookingDate: '2027-01-31', amountMinor: -5n },
      { bookingDate: '2027-02-01', amountMinor: -6n },
    ]);
    await seedPending(server.sql, main.id, [{ position: 1, bookingDate: '2027-01-01', valueDate: null, amountMinor: -7n }]);
    await coOwn(server.sql, main.id, bob);
    await assigned(server, alice.userId, [ids[2]], await transferOf(server, alice.userId));
    await assigned(server, bob.userId, [ids[3]], await created(server, bob.userId, 'Groceries'));
    const bobs = await ownedAccount(server.sql, bob, 'bob-month-own');
    await seedBookings(server.sql, bobs.id, [{ bookingDate: '2027-01-02', amountMinor: -8n }]);
    await grantViewer(server.sql, alice.userId, { accountId: bobs.id });
    expect((await answer(server, alice)).uncategorized).toBe(3);
    expect((await answer(server, bob)).uncategorized).toBe(4);
  });
});
