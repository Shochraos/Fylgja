import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { newSessionToken } from '../../src/auth/session-token';
import type { ApiServer } from '../fixtures/api-server';
import { created as createdGoal, fund, tag } from '../fixtures/goal-data';
import { body, expectFailure, grantViewer, type Reader, seedAccount, seedBookings, seedReader, seedRun } from '../fixtures/read-api-data';
import { sharedServer } from '../fixtures/shared-server';
import { seedAssigned, seedSuggestion } from '../fixtures/sorting-data';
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

interface Counts {
  readonly all: number;
  readonly uncategorized: number;
  readonly automatic: number;
  readonly pending: number;
}

interface Answer {
  readonly transactions: readonly Record<string, unknown>[];
  readonly uncategorized: number;
  readonly counts: Counts;
}

async function seedOwner(server: ApiServer, username: string): Promise<Reader> {
  const reader = await seedReader(server.app, server.sql, username);
  await server.sql`delete from pending_bookings where account_id = ${reader.held.accountId}`;
  await server.sql`delete from bookings where account_id = ${reader.held.accountId}`;
  const { token, hash } = newSessionToken();
  await server.app.sessions.create(reader.userId, hash, server.app.clock());
  return { ...reader, cookie: `fylgja_session=${token}` };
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
  const result = await server.app.categories.create(userId, { name, colour: '#1a99bf' });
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
  goal: { id: string; source: string } | null = null,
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
    counterparty: null,
    bankReference: null,
    categoryId,
    categorySource: categoryId === null ? null : 'user',
    suggestedCategoryId: null,
    goal,
  };
}

function pending(account: Account, position: number, bookingDate: string | null, valueDate: string | null, amountMinor: string) {
  const amount = { amountMinor, currency: 'EUR' };
  const texts = { description: `pending ${position}`, counterparty: null, bankReference: null };
  return { kind: 'pending', account, position, bookingDate, valueDate, ...amount, ...texts };
}

async function answer(server: ApiServer, reader: Reader, query = ''): Promise<Answer> {
  return (await body(server, `/api/transactions${query}`, reader)) as Answer;
}

async function described(sql: SQL, ids: readonly (string | undefined)[], descriptions: readonly string[]): Promise<void> {
  for (const [index, description] of descriptions.entries())
    await sql`update bookings set description = ${description} where id = ${ids[index] ?? ''}`;
}

function descriptions(entries: Answer): readonly unknown[] {
  return entries.transactions.map((entry) => entry.description);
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
      counts: { all: 3, uncategorized: 2, automatic: 0, pending: 1 },
    });
  });

  test('every pending entry counts on today in Berlin, whatever its bank date, and keeps that date', async () => {
    const server = shared();
    const alice = await seedOwner(server, 'alice-today');
    const main = await ownedAccount(server.sql, alice, 'alice-today-main');
    const ids = await seedBookings(server.sql, main.id, [
      { bookingDate: '2026-12-10', amountMinor: -100n },
      { bookingDate: '2026-12-14', amountMinor: -200n },
      { bookingDate: '2026-12-15', amountMinor: -300n },
    ]);
    await seedPending(server.sql, main.id, [
      { position: 1, bookingDate: null, valueDate: '2026-11-28', amountMinor: -30n },
      { position: 2, bookingDate: '2027-01-04', valueDate: '2027-01-04', amountMinor: -40n },
      { position: 3, bookingDate: '2026-12-02', valueDate: null, amountMinor: -50n },
    ]);
    const december = {
      transactions: [
        pending(main, 1, null, '2026-11-28', '-30'),
        pending(main, 2, '2027-01-04', '2027-01-04', '-40'),
        pending(main, 3, '2026-12-02', null, '-50'),
        // A booking on today itself follows the pending entries of that day.
        booked(main, ids[2], '2026-12-15', '-300', 2),
        booked(main, ids[1], '2026-12-14', '-200', 1),
        booked(main, ids[0], '2026-12-10', '-100', 0),
      ],
      uncategorized: 3,
      counts: { all: 6, uncategorized: 3, automatic: 0, pending: 3 },
    };
    expect(await answer(server, alice)).toEqual(december);
    expect(await answer(server, alice, '?from=2026-12-01&to=2026-12-31')).toEqual(december);
    expect(await answer(server, alice, '?from=2026-12-15&to=2026-12-15')).toEqual({
      transactions: december.transactions.slice(0, 4),
      uncategorized: 3,
      counts: { all: 4, uncategorized: 1, automatic: 0, pending: 3 },
    });
    expect((await answer(server, alice, '?sort=oldest')).transactions).toEqual([...december.transactions].reverse());
    for (const period of ['?from=2026-11-01&to=2026-11-30', '?from=2027-01-01&to=2027-01-31', '?from=2026-12-01&to=2026-12-14'])
      expect((await answer(server, alice, `${period}&filter=pending`)).transactions).toEqual([]);
    expect((await answer(server, alice, '?from=2026-11-01&to=2026-11-30')).counts).toEqual({
      all: 0,
      uncategorized: 0,
      automatic: 0,
      pending: 0,
    });
    expect((await answer(server, alice, '?from=2027-01-01&to=2027-01-31')).counts).toEqual({
      all: 0,
      uncategorized: 0,
      automatic: 0,
      pending: 0,
    });
  });

  test('carries the counterparty of a booked entry and the bank reference of both kinds', async () => {
    const server = shared();
    const { sql } = server;
    const alice = await seedOwner(server, 'alice-texts');
    const main = await ownedAccount(sql, alice, 'alice-texts-main');
    const [named = '', bare = ''] = await seedBookings(sql, main.id, [
      { bookingDate: '2026-12-10', amountMinor: -100n },
      { bookingDate: '2026-12-09', amountMinor: -200n },
    ]);
    await seedPending(sql, main.id, [
      { position: 1, bookingDate: '2026-12-14', valueDate: null, amountMinor: -30n },
      { position: 2, bookingDate: '2026-12-14', valueDate: null, amountMinor: -40n },
    ]);
    await sql`update bookings set counterparty = 'Testmarkt', bank_reference = 'REF-1' where id = ${named}`;
    await sql`update pending_bookings set bank_reference = 'REF-2' where account_id = ${main.id} and position = 1`;
    expect((await answer(server, alice)).transactions).toEqual([
      { ...pending(main, 1, '2026-12-14', null, '-30'), bankReference: 'REF-2' },
      pending(main, 2, '2026-12-14', null, '-40'),
      { ...booked(main, named, '2026-12-10', '-100', 0), counterparty: 'Testmarkt', bankReference: 'REF-1' },
      booked(main, bare, '2026-12-09', '-200', 1),
    ]);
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
    expect(await answer(server, bob)).toEqual({
      transactions: [booked(joint, jointId, '2026-12-03', '-300', 0)],
      uncategorized: 1,
      counts: { all: 1, uncategorized: 1, automatic: 0, pending: 0 },
    });
  });

  test("categoryId and goal are the caller's own", async () => {
    const server = shared();
    const alice = await seedOwner(server, 'alice-category');
    const bob = await seedOwner(server, 'bob-category');
    const joint = await ownedAccount(server.sql, alice, 'alice-category-joint');
    const [id] = await seedBookings(server.sql, joint.id, [{ bookingDate: '2026-12-03', amountMinor: -300n }]);
    await coOwn(server.sql, joint.id, bob);
    const food = await created(server, alice.userId, 'Food');
    await assigned(server, alice.userId, [id], food);
    const goal = await createdGoal(server, alice, fund);
    await tag(server.sql, alice, goal, id, 'rule');
    expect(await answer(server, alice)).toEqual({
      transactions: [booked(joint, id, '2026-12-03', '-300', 0, food, { id: goal, source: 'rule' })],
      uncategorized: 0,
      counts: { all: 1, uncategorized: 0, automatic: 0, pending: 0 },
    });
    expect(await answer(server, bob)).toEqual({
      transactions: [booked(joint, id, '2026-12-03', '-300', 0)],
      uncategorized: 1,
      counts: { all: 1, uncategorized: 1, automatic: 0, pending: 0 },
    });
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
    expect(await answer(server, alice, '?limit=50')).toEqual({
      transactions: expect.any(Array),
      uncategorized: 12,
      counts: { all: 12, uncategorized: 12, automatic: 0, pending: 0 },
    });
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

describe.skipIf(!databaseAvailable)('filtered transactions', () => {
  const shared = sharedServer({ clock: () => new Date('2026-12-15T12:00:00Z') });

  test('limits entries to the period', async () => {
    const server = shared();
    const alice = await seedOwner(server, 'alice-period');
    const main = await ownedAccount(server.sql, alice, 'alice-period-main');
    const ids = await seedBookings(server.sql, main.id, [
      { bookingDate: '2026-11-30', amountMinor: -1n },
      { bookingDate: '2026-12-01', amountMinor: -2n },
      { bookingDate: '2026-12-10', amountMinor: -3n },
      { bookingDate: '2027-01-01', amountMinor: -4n },
    ]);
    await seedPending(server.sql, main.id, [
      { position: 1, bookingDate: null, valueDate: '2026-12-20', amountMinor: -5n },
      { position: 2, bookingDate: '2026-11-29', valueDate: '2026-12-02', amountMinor: -6n },
    ]);
    expect(await answer(server, alice, '?from=2026-12-01&to=2026-12-31')).toEqual({
      transactions: [
        pending(main, 1, null, '2026-12-20', '-5'),
        pending(main, 2, '2026-11-29', '2026-12-02', '-6'),
        booked(main, ids[2], '2026-12-10', '-3', 2),
        booked(main, ids[1], '2026-12-01', '-2', 1),
      ],
      uncategorized: 2,
      counts: { all: 4, uncategorized: 2, automatic: 0, pending: 2 },
    });
  });

  test('answers notFound for an account the caller only views or does not know', async () => {
    const server = shared();
    const alice = await seedOwner(server, 'alice-unknown');
    const bob = await seedOwner(server, 'bob-unknown');
    const viewed = await ownedAccount(server.sql, alice, 'alice-unknown-viewed');
    const own = await ownedAccount(server.sql, bob, 'bob-unknown-own');
    await seedBookings(server.sql, viewed.id, [{ bookingDate: '2026-12-03', amountMinor: -300n }]);
    await grantViewer(server.sql, bob.userId, { accountId: viewed.id });
    for (const accounts of [viewed.id, `${own.id},${viewed.id}`, crypto.randomUUID()])
      await expectFailure(server, `/api/transactions?accounts=${accounts}`, bob, 404, 'notFound');
    for (const accounts of ['', 'x', `${own.id},`])
      await expectFailure(server, `/api/transactions?accounts=${accounts}`, bob, 400, 'invalidRequest');
  });

  test('lists a co-owned account', async () => {
    const server = shared();
    const alice = await seedOwner(server, 'alice-chosen');
    const bob = await seedOwner(server, 'bob-chosen');
    const joint = await ownedAccount(server.sql, alice, 'alice-chosen-joint');
    const own = await ownedAccount(server.sql, bob, 'bob-chosen-own');
    const [jointId] = await seedBookings(server.sql, joint.id, [{ bookingDate: '2026-12-03', amountMinor: -300n }]);
    const [ownId] = await seedBookings(server.sql, own.id, [{ bookingDate: '2026-12-04', amountMinor: -400n }]);
    await coOwn(server.sql, joint.id, bob);
    expect((await answer(server, bob, `?accounts=${joint.id.toUpperCase()}`)).transactions).toEqual([
      booked(joint, jointId, '2026-12-03', '-300', 0),
    ]);
    expect((await answer(server, bob, `?accounts=${own.id},${joint.id}`)).transactions).toEqual([
      booked(own, ownId, '2026-12-04', '-400', 0),
      booked(joint, jointId, '2026-12-03', '-300', 0),
    ]);
  });

  test('searches descriptions literally', async () => {
    const server = shared();
    const alice = await seedOwner(server, 'alice-search');
    const main = await ownedAccount(server.sql, alice, 'alice-search-main');
    const days = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'];
    const ids = await seedBookings(
      server.sql,
      main.id,
      days.map((bookingDate) => ({ bookingDate, amountMinor: -1n })),
    );
    await described(server.sql, ids, ['50% off', '500 off', 'a_b', 'axb', 'back\\slash']);
    await seedPending(server.sql, main.id, [{ position: 1, bookingDate: '2026-12-06', valueDate: null, amountMinor: -5n }]);
    await server.sql`update pending_bookings set description = null where account_id = ${main.id}`;
    const found = async (search: string) => descriptions(await answer(server, alice, `?search=${encodeURIComponent(search)}`));
    expect(await found('50%')).toEqual(['50% off']);
    expect(await found('a_b')).toEqual(['a_b']);
    expect(await found('k\\s')).toEqual(['back\\slash']);
    expect(await found('  OFF ')).toEqual(['500 off', '50% off']);
    expect((await answer(server, alice, '?search=off')).counts).toEqual({ all: 2, uncategorized: 2, automatic: 0, pending: 0 });
    for (const search of ['', '%20%20', 'x'.repeat(101)])
      await expectFailure(server, `/api/transactions?search=${search}`, alice, 400, 'invalidRequest');
  });

  test('filters uncategorised and pending entries and counts each filter', async () => {
    const server = shared();
    const alice = await seedOwner(server, 'alice-filter');
    const main = await ownedAccount(server.sql, alice, 'alice-filter-main');
    const ids = await seedBookings(server.sql, main.id, [
      { bookingDate: '2026-12-01', amountMinor: -1n },
      { bookingDate: '2026-12-02', amountMinor: -2n },
      { bookingDate: '2026-12-03', amountMinor: 3n },
      { bookingDate: '2026-11-20', amountMinor: -4n },
    ]);
    await seedPending(server.sql, main.id, [
      { position: 1, bookingDate: '2026-12-04', valueDate: null, amountMinor: -5n },
      { position: 2, bookingDate: '2026-12-05', valueDate: null, amountMinor: -6n },
    ]);
    await assigned(server, alice.userId, [ids[1]], await transferOf(server, alice.userId));
    const december = '?from=2026-12-01&to=2026-12-31';
    const counts = { all: 5, uncategorized: 2, automatic: 0, pending: 2 };
    expect(await answer(server, alice, `${december}&filter=uncategorized`)).toEqual({
      transactions: [booked(main, ids[2], '2026-12-03', '3', 2), booked(main, ids[0], '2026-12-01', '-1', 0)],
      uncategorized: 2,
      counts,
    });
    expect(await answer(server, alice, `${december}&filter=pending`)).toEqual({
      transactions: [pending(main, 1, '2026-12-04', null, '-5'), pending(main, 2, '2026-12-05', null, '-6')],
      uncategorized: 2,
      counts,
    });
    expect((await answer(server, alice, `${december}&filter=all&limit=1&page=2`)).counts).toEqual(counts);
    expect((await answer(server, alice, `${december}&filter=pending&search=text`)).counts).toEqual({
      all: 3,
      uncategorized: 2,
      automatic: 0,
      pending: 0,
    });
    expect((await answer(server, alice, '?filter=uncategorized')).counts).toEqual({ all: 6, uncategorized: 3, automatic: 0, pending: 2 });
    for (const query of ['filter=booked', 'filter=', 'sort=newer', 'sort='])
      await expectFailure(server, `/api/transactions?${query}`, alice, 400, 'invalidRequest');
  });

  test('filters and counts automatic categories beside the other parameters, and shows a suggestion only without a category', async () => {
    const server = shared();
    const { sql } = server;
    const alice = await seedOwner(server, 'alice-automatic');
    const bob = await seedOwner(server, 'bob-automatic');
    const joint = await ownedAccount(sql, alice, 'alice-automatic-joint');
    const other = await ownedAccount(sql, alice, 'alice-automatic-other');
    await coOwn(sql, joint.id, bob);
    const [payee = '', model = '', byHand = '', open = '', november = ''] = await seedBookings(sql, joint.id, [
      { bookingDate: '2026-12-05', amountMinor: -1n },
      { bookingDate: '2026-12-04', amountMinor: -2n },
      { bookingDate: '2026-12-03', amountMinor: -3n },
      { bookingDate: '2026-12-02', amountMinor: -4n },
      { bookingDate: '2026-11-20', amountMinor: -5n },
    ]);
    const [elsewhere = ''] = await seedBookings(sql, other.id, [{ bookingDate: '2026-12-06', amountMinor: -6n }]);
    await seedPending(sql, joint.id, [{ position: 1, bookingDate: '2026-12-04', valueDate: null, amountMinor: -7n }]);
    const food = await created(server, alice.userId, 'Food');
    for (const id of [payee, november, elsewhere]) await seedAssigned(sql, alice.userId, id, food, 'payee');
    await seedAssigned(sql, alice.userId, model, food, 'model');
    await seedAssigned(sql, alice.userId, byHand, food, 'user');
    for (const id of [open, byHand]) await seedSuggestion(sql, alice.userId, id, food);

    const december = `?from=2026-12-01&to=2026-12-31&accounts=${joint.id}`;
    const counts = { all: 5, uncategorized: 1, automatic: 2, pending: 1 };
    expect(await answer(server, alice, `${december}&filter=automatic`)).toEqual({
      transactions: [
        { ...booked(joint, payee, '2026-12-05', '-1', 0, food), categorySource: 'payee' },
        { ...booked(joint, model, '2026-12-04', '-2', 1, food), categorySource: 'model' },
      ],
      uncategorized: 1,
      counts,
    });
    expect((await answer(server, alice, `${december}&filter=automatic&limit=1&page=2`)).transactions.map(({ id }) => id)).toEqual([model]);
    expect((await answer(server, alice, `${december}&search=${encodeURIComponent('text 1')}`)).counts.automatic).toBe(1);
    expect((await answer(server, alice, '?filter=automatic')).counts).toEqual({ all: 7, uncategorized: 1, automatic: 4, pending: 1 });
    const { transactions } = await answer(server, alice, december);
    expect(transactions.filter(({ id }) => id === open || id === byHand)).toEqual([
      booked(joint, byHand, '2026-12-03', '-3', 2, food),
      { ...booked(joint, open, '2026-12-02', '-4', 3), suggestedCategoryId: food },
    ]);

    const bobs = await answer(server, bob);
    expect(bobs.counts).toEqual({ all: 6, uncategorized: 5, automatic: 0, pending: 1 });
    for (const entry of bobs.transactions.filter(({ kind }) => kind === 'booked'))
      expect(entry).toMatchObject({ categoryId: null, categorySource: null, suggestedCategoryId: null });
  });

  test('sorts oldest first as the reverse of newest', async () => {
    const server = shared();
    const alice = await seedOwner(server, 'alice-sort');
    const first = await ownedAccount(server.sql, alice, 'alice-sort-first');
    const second = await ownedAccount(server.sql, alice, 'alice-sort-second');
    const ids = await seedBookings(server.sql, first.id, [
      { bookingDate: '2026-12-05', amountMinor: -1n },
      { bookingDate: '2026-12-05', amountMinor: -2n },
      { bookingDate: '2026-12-04', amountMinor: -3n },
    ]);
    await seedBookings(server.sql, second.id, [{ bookingDate: '2026-12-05', amountMinor: -4n }]);
    for (const account of [first, second])
      await seedPending(server.sql, account.id, [
        { position: 2, bookingDate: null, valueDate: '2026-12-05', amountMinor: -20n },
        { position: 1, bookingDate: '2026-12-05', valueDate: null, amountMinor: -10n },
      ]);
    const [low, high] = [first, second].sort((left, right) => (left.id < right.id ? -1 : 1));
    if (low === undefined || high === undefined) throw new Error('no order');
    const newest = (await answer(server, alice, '?limit=50')).transactions;
    expect(newest.slice(0, 4)).toEqual([
      pending(low, 1, '2026-12-05', null, '-10'),
      pending(low, 2, null, '2026-12-05', '-20'),
      pending(high, 1, '2026-12-05', null, '-10'),
      pending(high, 2, null, '2026-12-05', '-20'),
    ]);
    expect(newest.map((entry) => entry.kind)).toEqual(['pending', 'pending', 'pending', 'pending', 'booked', 'booked', 'booked', 'booked']);
    expect(newest.at(-1)).toEqual(booked(first, ids[2], '2026-12-04', '-3', 2));
    expect((await answer(server, alice, '?limit=50&sort=oldest')).transactions).toEqual([...newest].reverse());
    expect((await answer(server, alice, '?limit=50&sort=newest')).transactions).toEqual(newest);
  });

  test('pages with limit and page', async () => {
    const server = shared();
    const alice = await seedOwner(server, 'alice-pages');
    const main = await ownedAccount(server.sql, alice, 'alice-pages-main');
    const ids = await seedBookings(server.sql, main.id, [
      { bookingDate: '2026-12-01', amountMinor: -1n },
      { bookingDate: '2026-12-02', amountMinor: -2n },
      { bookingDate: '2026-12-03', amountMinor: -3n },
    ]);
    const counts = { all: 3, uncategorized: 3, automatic: 0, pending: 0 };
    expect((await answer(server, alice, '?limit=2&page=1')).transactions).toEqual([
      booked(main, ids[2], '2026-12-03', '-3', 2),
      booked(main, ids[1], '2026-12-02', '-2', 1),
    ]);
    expect(await answer(server, alice, '?limit=2&page=2')).toEqual({
      transactions: [booked(main, ids[0], '2026-12-01', '-1', 0)],
      uncategorized: 3,
      counts,
    });
    expect(await answer(server, alice, '?limit=2&page=3')).toEqual({ transactions: [], uncategorized: 3, counts });
    expect((await answer(server, alice, '?page=10000')).transactions).toEqual([]);
    for (const query of ['page=0', 'page=10001', 'page=x', 'page=', 'page=1.5'])
      await expectFailure(server, `/api/transactions?${query}`, alice, 400, 'invalidRequest');
  });

  test('refuses a period over 366 days, a half period and from after to', async () => {
    const server = shared();
    const alice = await seedOwner(server, 'alice-bounds');
    expect((await answer(server, alice, '?from=2026-01-01&to=2027-01-01')).transactions).toEqual([]);
    for (const query of [
      'from=2026-01-01&to=2027-01-02',
      'from=2026-12-01',
      'to=2026-12-31',
      'from=2026-12-31&to=2026-12-01',
      'from=2026-02-30&to=2026-03-01',
    ])
      await expectFailure(server, `/api/transactions?${query}`, alice, 400, 'invalidRequest');
  });

  test('keeps the current-month uncategorised count', async () => {
    const server = shared();
    const alice = await seedOwner(server, 'alice-kept');
    const main = await ownedAccount(server.sql, alice, 'alice-kept-main');
    const other = await ownedAccount(server.sql, alice, 'alice-kept-other');
    await seedBookings(server.sql, main.id, [
      { bookingDate: '2026-11-10', amountMinor: -1n },
      { bookingDate: '2026-12-10', amountMinor: -2n },
    ]);
    await seedBookings(server.sql, other.id, [{ bookingDate: '2026-12-11', amountMinor: -3n }]);
    const november = await answer(server, alice, `?from=2026-11-01&to=2026-11-30&accounts=${main.id}&search=nothing&filter=pending`);
    expect(november).toEqual({ transactions: [], uncategorized: 2, counts: { all: 0, uncategorized: 0, automatic: 0, pending: 0 } });
  });
});
