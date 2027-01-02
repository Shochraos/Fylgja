import { describe, expect, test } from 'bun:test';
import type { z } from 'zod';
import {
  accountsResponse,
  balancesResponse,
  bookingPageResponse,
  pendingResponse,
  runsResponse,
  statementDetailResponse,
  statementsResponse,
} from '../../src/http/read-schemas';
import { encodeBookingCursor } from '../../src/read-api/booking-cursor';
import { bookingId } from '../fixtures/booking-id';
import {
  body,
  expectFailure,
  expectOk,
  forbiddenKeys,
  grantViewer,
  type Reader,
  type SeededBooking,
  seedAccount,
  seedBookings,
  seedDepot,
  seedHoldings,
  seedReader,
  seedRun,
  seedStatement,
} from '../fixtures/read-api-data';
import { insertAccess } from '../fixtures/share-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

interface Seeded {
  readonly alice: Reader;
  readonly accountId: string;
  readonly depotId: string;
  readonly many: string;
  readonly manyDepot: string;
  readonly statementId: string;
}

type Item = Record<string, unknown>;

interface BookingPage {
  readonly bookings: { id: string; bookingDate: string }[];
  readonly nextCursor: string | null;
}

const holdings = [
  {
    position: 1,
    isin: 'DE0005190003',
    wkn: null,
    name: null,
    quantity: '0.000001',
    quantityKind: 'units',
    price: '12345678901234567890.123456',
    priceKind: 'amount',
    priceCurrency: 'EUR',
    priceDate: null,
    value: { amountMinor: '9007199254740993', currency: 'EUR' },
    acquisitionPrice: '0.1',
    acquisitionCurrency: 'USD',
  },
  {
    position: 2,
    isin: null,
    wkn: '519000',
    name: 'Bond',
    quantity: '1000.5',
    quantityKind: 'nominal',
    price: '101.25',
    priceKind: 'percent',
    priceCurrency: null,
    priceDate: '2026-02-27',
    value: { amountMinor: '-1', currency: 'EUR' },
    acquisitionPrice: null,
    acquisitionCurrency: null,
  },
];

function spread(count: number, perDay: number): SeededBooking[] {
  return Array.from({ length: count }, (_, index) => ({
    bookingDate: `2026-0${1 + Math.floor(index / perDay / 28)}-${String(1 + (Math.floor(index / perDay) % 28)).padStart(2, '0')}`,
    amountMinor: BigInt(index),
  }));
}

function encoded(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

describe.skipIf(!databaseAvailable)('item reads', () => {
  const server = sharedServer();
  let seeded: Seeded | undefined;

  async function seed(): Promise<Seeded> {
    if (seeded !== undefined) return seeded;
    const { app, sql } = server();
    const alice = await seedReader(app, sql, 'alice');
    const many = await seedAccount(sql, alice, 'many');
    await seedBookings(
      sql,
      many,
      Array.from({ length: 101 }, (_, index) => ({
        bookingDate: `2026-01-${String((index % 28) + 1).padStart(2, '0')}`,
        amountMinor: BigInt(index),
      })),
    );
    for (let index = 0; index < 20; index += 1) await seedRun(sql, many, `2026-02-${String(index + 1).padStart(2, '0')}T10:00:00Z`);
    const manyDepot = await seedDepot(sql, alice, 'many');
    let statementId = '';
    for (let index = 0; index < 21; index += 1) {
      statementId = await seedStatement(sql, manyDepot, `2026-03-${String(index + 1).padStart(2, '0')}`, BigInt(index));
    }
    seeded = { alice, accountId: alice.held.accountId, depotId: alice.held.depotId, many, manyDepot, statementId };
    return seeded;
  }

  async function count(path: string, key: string, reader: Reader): Promise<string> {
    const page = (await body(server(), path, reader)) as Record<string, unknown[]> & { nextCursor?: string | null };
    return `${page[key]?.length} ${page.nextCursor === undefined ? '' : typeof page.nextCursor}`.trim();
  }

  test('every read route answers exactly what its response schema describes', async () => {
    const { app, sql } = server();
    const reader = await seedReader(app, sql, 'schemas');
    const { accountId, depotId } = reader.held;
    const empty = await seedAccount(sql, reader, 'empty');
    const emptyDepot = await seedDepot(sql, reader, 'empty');
    await seedBookings(sql, accountId, [
      { bookingDate: '2026-01-02', amountMinor: 9_007_199_254_740_993n },
      { bookingDate: '2026-01-01', amountMinor: -1n },
    ]);
    await seedRun(sql, accountId, '2026-02-02T10:00:00Z', null);
    const statementId = await seedStatement(sql, depotId, '2026-02-28', null);
    await seedHoldings(sql, statementId);
    const checked: [string, z.ZodType][] = [
      ['/api/accounts', accountsResponse],
      [`/api/accounts/${accountId}/bookings?limit=1`, bookingPageResponse],
      [`/api/accounts/${empty}/bookings`, bookingPageResponse],
      [`/api/accounts/${accountId}/pending`, pendingResponse],
      [`/api/accounts/${accountId}/balances`, balancesResponse],
      [`/api/accounts/${accountId}/runs`, runsResponse],
      [`/api/depots/${depotId}/statements`, statementsResponse],
      [`/api/depots/${depotId}/statements/${statementId}`, statementDetailResponse],
      [`/api/depots/${depotId}/latest`, statementDetailResponse],
      [`/api/depots/${emptyDepot}/latest`, statementDetailResponse],
    ];
    for (const [path, schema] of checked) {
      const sent = await body(server(), path, reader);
      expect(`${path} ${JSON.stringify(schema.parse(sent))}`).toBe(`${path} ${JSON.stringify(sent)}`);
    }
    for (const path of [`/api/depots/${depotId}/statements/${statementId}`, `/api/depots/${depotId}/latest`]) {
      const detail = (await body(server(), path, reader)) as { holdings: unknown[] };
      expect(`${path} ${detail.holdings.length}`).toBe(`${path} 2`);
    }
    expect(await body(server(), `/api/depots/${emptyDepot}/latest`, reader)).toEqual({ statement: null, holdings: [] });
    expect(await body(server(), `/api/accounts/${empty}/pending`, reader)).toEqual({ pending: [] });
    const statements = (await body(server(), `/api/depots/${depotId}/statements`, reader)) as { statements: Item[] };
    expect(statements.statements.map((row) => row.total)).toContainEqual(null);
    const [booking] = ((await body(server(), `/api/accounts/${accountId}/bookings?limit=1`, reader)) as { bookings: Item[] }).bookings;
    expect(booking?.amountMinor).toBe('-1234');
    expect(bookingPageResponse.safeParse({ bookings: [{ ...booking, amountMinor: -1234 }], nextCursor: null }).success).toBe(false);
    expect(bookingPageResponse.safeParse({ bookings: [{ ...booking, amountMinor: '1.5' }], nextCursor: null }).success).toBe(false);
    expect(statementsResponse.safeParse({ statements: [{ ...statements.statements[0], observedAt: 'x' }] }).success).toBe(false);
    const [balance] = ((await body(server(), `/api/accounts/${accountId}/balances`, reader)) as { balances: Item[] }).balances;
    expect(balancesResponse.safeParse({ balances: [{ ...balance, observedAt: '2026-01-31' }] }).success).toBe(false);
    const [run] = ((await body(server(), `/api/accounts/${accountId}/runs`, reader)) as { runs: Item[] }).runs;
    expect(runsResponse.safeParse({ runs: [{ ...run, windowFrom: '2026-01-01T00:00:00Z' }] }).success).toBe(false);
    const items = ((await body(server(), '/api/accounts', reader)) as { items: Item[] }).items;
    const account = items.find((item) => item.kind === 'account' && item.id === accountId);
    const depot = items.find((item) => item.kind === 'depot' && item.id === depotId);
    if (account === undefined || depot === undefined) throw new Error('account or depot not listed');
    const accepts = (item: Item) => accountsResponse.safeParse({ items: [item] }).success;
    expect(accepts(account)).toBe(true);
    expect(accepts(depot)).toBe(true);
    expect(accepts({ ...depot, kind: 'account' })).toBe(false);
    expect(accepts({ ...account, role: 'admin' })).toBe(false);
    expect(accepts({ ...account, accountKind: null })).toBe(true);
    expect(accepts({ ...account, accountKind: 'loan' })).toBe(false);
    expect(accepts({ ...depot, displayName: null })).toBe(false);
    expect(accepts({ ...account, loginId: null, synced: false, sharedBy: null })).toBe(true);
    expect(accepts({ ...account, sharedBy: { username: 'bob', displayName: 'Bob' } })).toBe(true);
    expect(accepts({ ...account, synced: undefined })).toBe(false);
    expect(accepts({ ...depot, sharedBy: undefined })).toBe(false);
    expect(accepts({ ...depot, sharedBy: { username: 'bob' } })).toBe(false);
  });

  test('the booking list pages 100 bookings by default, takes a limit of 1 to 500 by its first value and refuses any other', async () => {
    const { alice, many } = await seed();
    const path = `/api/accounts/${many}/bookings`;
    expect(await count(path, 'bookings', alice)).toBe('100 string');
    expect(await count(`${path}?limit=1`, 'bookings', alice)).toBe('1 string');
    expect(await count(`${path}?limit=500`, 'bookings', alice)).toBe('101 object');
    expect(await count(`${path}?limit=5&limit=999`, 'bookings', alice)).toBe('5 string');
    for (const limit of ['0', '501', '', '-1', '1.5', '01', 'abc', '1e2', '%205', '99999']) {
      await expectFailure(server(), `${path}?limit=${limit}`, alice, 400, 'invalidRequest');
    }
    await expectFailure(server(), `${path}?limit=999&limit=5`, alice, 400, 'invalidRequest');
  });

  test('run and statement lists show 20 by default and at most 100', async () => {
    const { alice, many, manyDepot } = await seed();
    for (const [path, key] of [
      [`/api/accounts/${many}/runs`, 'runs'],
      [`/api/depots/${manyDepot}/statements`, 'statements'],
    ] as const) {
      expect(await count(path, key, alice)).toBe('20');
      expect(await count(`${path}?limit=100`, key, alice)).toBe('21');
      expect(await count(`${path}?limit=5&limit=999`, key, alice)).toBe('5');
      for (const limit of ['0', '101', 'x']) await expectFailure(server(), `${path}?limit=${limit}`, alice, 400, 'invalidRequest');
      await expectFailure(server(), `${path}?limit=999&limit=5`, alice, 400, 'invalidRequest');
    }
  });

  test('date ranges take optional calendar dates in order and refuse anything else', async () => {
    const { alice, accountId } = await seed();
    for (const route of ['balances', 'bookings']) {
      const path = `/api/accounts/${accountId}/${route}`;
      for (const query of [
        '',
        '?from=2026-01-01',
        '?from=2026-01-01&to=2026-01-01',
        '?from=2026-01-01&to=2026-01-02',
        '?from=2026-01-01&from=x',
      ]) {
        await body(server(), `${path}${query}`, alice);
      }
      for (const query of [
        '?from=2026-02-30',
        '?from=2026-13-01',
        '?to=yesterday',
        '?from=',
        '?from=2026-01-02&to=2026-01-01',
        '?to=2026-01-01T00:00:00Z',
      ]) {
        await expectFailure(server(), `${path}${query}`, alice, 400, 'invalidRequest');
      }
    }
  });

  test('a booking cursor continues after its position and a tampered cursor is refused', async () => {
    const { alice, many } = await seed();
    const path = `/api/accounts/${many}/bookings`;
    const first = (await body(server(), `${path}?limit=2`, alice)) as { bookings: Item[]; nextCursor: string };
    const next = (await body(server(), `${path}?limit=1&cursor=${first.nextCursor}`, alice)) as { bookings: Item[] };
    const both = (await body(server(), `${path}?limit=3`, alice)) as { bookings: Item[] };
    expect(next.bookings.map((booking) => booking.id)).toEqual([both.bookings[2]?.id]);
    const last = first.bookings[1];
    expect(first.nextCursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(first.nextCursor).toBe(encoded({ d: last?.bookingDate, i: last?.id }));
    const unknown = encodeBookingCursor({ bookingDate: '2025-12-31', id: 'f'.repeat(64) });
    expect(await body(server(), `${path}?cursor=${unknown}`, alice)).toEqual({ bookings: [], nextCursor: null });
    const id = 'a'.repeat(64);
    for (const cursor of [
      encoded({ d: '2026-01-01', i: "x' or '1'='1" }),
      first.nextCursor.slice(1),
      `${first.nextCursor}=`,
      first.nextCursor.slice(0, -1),
      '',
      "'",
      'not base64!',
      'A'.repeat(257),
      encoded('2026-01-31'),
      encoded(null),
      encoded([1, 2]),
      encoded({ d: '2026-02-30', i: id }),
      encoded({ d: '2026-1-3', i: id }),
      encoded({ d: '2026-01-31', i: 'x'.repeat(64) }),
      encoded({ d: '2026-01-31', i: `${id}' or 1=1 --` }),
      encoded({ d: '2026-01-31', i: 'A'.repeat(64) }),
      encoded({ d: '2026-01-31', i: 7 }),
      encoded({ d: '2026-01-31' }),
      encoded({ d: '2026-01-31', i: id, x: 1 }),
      Buffer.from('{"d":', 'utf8').toString('base64url'),
    ]) {
      await expectFailure(server(), `${path}?cursor=${encodeURIComponent(cursor)}`, alice, 400, 'invalidRequest');
    }
  });

  test('an item id is any hyphenated hex UUID, also uppercase or of another version, and a malformed one answers 404 notFound, never 400', async () => {
    const { alice, accountId } = await seed();
    const { sql } = server();
    const versionZero = '00000000-0000-0000-0000-0000000000a1';
    await sql`
      insert into accounts (id, account_key, bank_code, iban, currency, created_at, login_id)
      values (${versionZero}, 'version-zero', '50010517', 'DE89370400440532013000', 'EUR', now(), ${alice.held.loginId})`;
    await sql`insert into account_access (account_id, user_id, role) values (${versionZero}, ${alice.userId}, 'owner')`;
    await body(server(), `/api/accounts/${accountId.toUpperCase()}/bookings`, alice);
    await body(server(), `/api/accounts/${versionZero.toUpperCase()}/bookings`, alice);
    for (const id of ['not-a-uuid', '1', '00000000000040008000000000000001', `%20${accountId}`, `${accountId.slice(0, -1)}g`]) {
      await expectFailure(server(), `/api/accounts/${id}/bookings`, alice, 404, 'notFound');
    }
  });

  test('a statement id is a positive integer of up to 15 digits and anything else answers 404 notFound', async () => {
    const { alice, depotId, manyDepot, statementId } = await seed();
    const { sql } = server();
    await sql`
      insert into depot_statements (id, depot_id, statement_date, observed_at, total_minor, total_currency, holding_count)
      overriding system value
      values (123456789012345, ${depotId}, '2026-04-01', '2026-04-01T18:00:00Z', null, null, 0)`;
    await body(server(), `/api/depots/${manyDepot}/statements/${statementId}`, alice);
    expect(await body(server(), `/api/depots/${depotId}/statements/123456789012345`, alice)).toMatchObject({
      statement: { id: '123456789012345' },
    });
    for (const id of ['0', '-1', '01', '1.0', 'abc', '99999999', '1234567890123456']) {
      await expectFailure(server(), `/api/depots/${manyDepot}/statements/${id}`, alice, 404, 'notFound');
    }
    await expectFailure(server(), `/api/depots/x/statements/${statementId}`, alice, 404, 'notFound');
  });

  test('the item list shows the reader accounts then depots by creation with name, kind, login, newest balance and run, checkpoint and latest statement', async () => {
    const { app, sql } = server();
    const lister = await seedReader(app, sql, 'lister');
    await seedReader(app, sql, 'other-lister');
    const { accountId, depotId, loginId } = lister.held;
    const daily = await seedAccount(sql, lister, 'daily');
    await sql`update accounts set display_name = 'Daily', kind = 'checking' where id = ${daily}`;
    await sql`
      insert into balance_snapshots (account_id, kind, amount_minor, currency, observed_at, sync_run_id)
      select ${accountId}, 'booked', 7, 'EUR', '2026-01-15T00:00:00Z', id from sync_runs where account_id = ${accountId}`;
    await seedRun(sql, accountId, '2030-03-01T08:00:00Z', null);
    const shares = await seedDepot(sql, lister, 'shares');
    await sql`update depots set display_name = 'Shares' where id = ${shares}`;
    await seedStatement(sql, shares, '2026-02-01', 1n);
    await seedStatement(sql, shares, '2026-02-28', null);
    const bare = await seedDepot(sql, lister, 'bare');
    const owned = { role: 'owner', bankCode: '50010517', loginId, synced: true, sharedBy: null };
    expect(await body(server(), '/api/accounts', lister)).toEqual({
      items: [
        {
          kind: 'account',
          id: accountId,
          ...owned,
          iban: 'DE02500105170000000000',
          currency: 'EUR',
          displayName: 'account-lister-login',
          accountKind: null,
          balance: { amountMinor: '100000', currency: 'EUR', observedAt: '2026-01-31T12:00:00.000Z' },
          through: '2026-01-31',
          lastRun: { startedAt: '2030-03-01T08:00:00.000Z', finishedAt: null, result: null, reason: null },
        },
        {
          kind: 'account',
          id: daily,
          ...owned,
          iban: 'DE89370400440532013000',
          currency: 'EUR',
          displayName: 'Daily',
          accountKind: 'checking',
          balance: null,
          through: null,
          lastRun: null,
        },
        {
          kind: 'depot',
          id: depotId,
          ...owned,
          depotNumber: '0000000045',
          displayName: 'depot-lister-login',
          latest: {
            statementDate: '2026-01-31',
            observedAt: expect.any(String),
            total: { amountMinor: '500000', currency: 'EUR' },
            holdingCount: 1,
          },
        },
        {
          kind: 'depot',
          id: shares,
          ...owned,
          depotNumber: '0000000099',
          displayName: 'Shares',
          latest: { statementDate: '2026-02-28', observedAt: '2026-02-28T18:00:00.000Z', total: null, holdingCount: 0 },
        },
        { kind: 'depot', id: bare, ...owned, depotNumber: '0000000099', displayName: 'bare', latest: null },
      ],
    });
  });

  test("a co-owner and a viewer never see the holder's login ID, a detached account is not synced, and sharedBy names the granter of the reader's own row", async () => {
    const { app, sql } = server();
    const holder = await seedReader(app, sql, 'holder');
    const sharee = await seedReader(app, sql, 'sharee');
    const detached = await seedAccount(sql, holder, 'detached');
    await sql`update accounts set login_id = null where id = ${detached}`;
    const viewed = await seedAccount(sql, holder, 'viewed');
    const unnamed = await seedDepot(sql, holder, 'unnamed');
    await insertAccess(sql, 'account', holder.held.accountId, sharee.userId, 'owner', holder.userId);
    await insertAccess(sql, 'account', detached, sharee.userId, 'owner', holder.userId);
    await insertAccess(sql, 'account', viewed, sharee.userId, 'viewer');
    await insertAccess(sql, 'depot', holder.held.depotId, sharee.userId, 'viewer', holder.userId);
    await insertAccess(sql, 'depot', unnamed, sharee.userId, 'viewer');
    const facts = async (reader: Reader) => {
      const text = await expectOk(server(), '/api/accounts', reader);
      return (JSON.parse(text) as { items: Item[] }).items.map(({ id, role, loginId, synced, sharedBy }) => ({
        id,
        role,
        loginId,
        synced,
        sharedBy,
      }));
    };
    const login = holder.held.loginId;
    expect(await facts(holder)).toEqual([
      { id: holder.held.accountId, role: 'owner', loginId: login, synced: true, sharedBy: null },
      { id: detached, role: 'owner', loginId: null, synced: false, sharedBy: null },
      { id: viewed, role: 'owner', loginId: login, synced: true, sharedBy: null },
      { id: holder.held.depotId, role: 'owner', loginId: login, synced: true, sharedBy: null },
      { id: unnamed, role: 'owner', loginId: login, synced: true, sharedBy: null },
    ]);
    expect(await expectOk(server(), '/api/accounts', sharee)).not.toContain(login);
    const granter = { username: 'holder', displayName: 'holder' };
    expect(await facts(sharee)).toEqual([
      { id: holder.held.accountId, role: 'owner', loginId: null, synced: true, sharedBy: granter },
      { id: sharee.held.accountId, role: 'owner', loginId: sharee.held.loginId, synced: true, sharedBy: null },
      { id: detached, role: 'owner', loginId: null, synced: false, sharedBy: granter },
      { id: viewed, role: 'viewer', loginId: null, synced: true, sharedBy: null },
      { id: holder.held.depotId, role: 'viewer', loginId: null, synced: true, sharedBy: granter },
      { id: sharee.held.depotId, role: 'owner', loginId: sharee.held.loginId, synced: true, sharedBy: null },
      { id: unnamed, role: 'viewer', loginId: null, synced: true, sharedBy: null },
    ]);
    await sql`update bank_logins set user_id = null where id = ${login}`;
    expect((await facts(holder)).map(({ loginId, synced }) => [loginId, synced])).toEqual([
      [null, true],
      [null, false],
      [null, true],
      [null, true],
      [null, true],
    ]);
  });

  test('an account or a depot without data answers null and empty lists, never zero', async () => {
    const { alice } = await seed();
    const { sql } = server();
    const empty = await seedAccount(sql, alice, 'void');
    const emptyDepot = await seedDepot(sql, alice, 'void');
    expect(await body(server(), `/api/accounts/${empty}/bookings`, alice)).toEqual({ bookings: [], nextCursor: null });
    expect(await body(server(), `/api/accounts/${empty}/pending`, alice)).toEqual({ pending: [] });
    expect(await body(server(), `/api/accounts/${empty}/balances`, alice)).toEqual({ balances: [] });
    expect(await body(server(), `/api/accounts/${empty}/runs`, alice)).toEqual({ runs: [] });
    expect(await body(server(), `/api/depots/${emptyDepot}/latest`, alice)).toEqual({ statement: null, holdings: [] });
    expect(await body(server(), `/api/depots/${emptyDepot}/statements`, alice)).toEqual({ statements: [] });
  });

  test('booking amounts beyond 2^53, zero and negative amounts come back as exact strings', async () => {
    const { alice } = await seed();
    const account = await seedAccount(server().sql, alice, 'big');
    const [big, zero, negative] = await seedBookings(server().sql, account, [
      { bookingDate: '2026-01-03', amountMinor: 9_007_199_254_740_993n },
      { bookingDate: '2026-01-02', amountMinor: 0n },
      { bookingDate: '2026-01-01', amountMinor: -1n },
    ]);
    const text = await expectOk(server(), `/api/accounts/${account}/bookings`, alice);
    expect(text).toContain('"amountMinor":"9007199254740993"');
    expect(text).toContain('"amountMinor":"-1"');
    const booking = (id: string | undefined, index: number, bookingDate: string, amountMinor: string) => ({
      id,
      bookingDate,
      valueDate: bookingDate,
      amountMinor,
      currency: 'EUR',
      description: `text ${index}`,
      bankReference: null,
      categoryId: null,
    });
    expect(JSON.parse(text)).toEqual({
      bookings: [
        booking(big, 0, '2026-01-03', '9007199254740993'),
        booking(zero, 1, '2026-01-02', '0'),
        booking(negative, 2, '2026-01-01', '-1'),
      ],
      nextCursor: null,
    });
  });

  test('pages 250 bookings in three pages without duplicates or gaps, newest first with same-date ties by id, and filters by booking date', async () => {
    const { alice } = await seed();
    const { sql } = server();
    const account = await seedAccount(sql, alice, 'paged');
    const seeded = spread(250, 7);
    const ids = await seedBookings(sql, account, seeded);
    const expected = ids
      .map((id, index) => ({ id, bookingDate: seeded[index]?.bookingDate ?? '' }))
      .sort((a, b) => (a.bookingDate === b.bookingDate ? b.id.localeCompare(a.id) : b.bookingDate.localeCompare(a.bookingDate)))
      .map((row) => row.id);
    const pages: BookingPage[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const query: string = cursor === '' ? 'limit=100' : `limit=100&cursor=${cursor}`;
      const page = (await body(server(), `/api/accounts/${account}/bookings?${query}`, alice)) as BookingPage;
      pages.push(page);
      cursor = page.nextCursor;
    }
    expect(pages.map((page) => page.bookings.length)).toEqual([100, 100, 50]);
    const received = pages.flatMap((page) => page.bookings.map((row) => row.id));
    expect(new Set(received).size).toBe(250);
    expect(received).toEqual(expected);
    const ranged = (await body(
      server(),
      `/api/accounts/${account}/bookings?from=2026-01-03&to=2026-01-04&limit=500`,
      alice,
    )) as BookingPage;
    expect(ranged.bookings.map((row) => row.id)).toEqual(
      expected.filter((id) => ['2026-01-03', '2026-01-04'].includes(seeded[ids.indexOf(id)]?.bookingDate ?? '')),
    );
    expect(ranged.bookings).toHaveLength(14);
  });

  test('returns pending entries, balances by UTC day oldest first and runs newest first in their public shapes', async () => {
    const { app, sql } = server();
    const reader = await seedReader(app, sql, 'shapes');
    const path = `/api/accounts/${reader.held.accountId}`;
    expect(await body(server(), `${path}/pending`, reader)).toEqual({
      pending: [
        {
          position: 1,
          bookingDate: '2026-01-30',
          valueDate: null,
          amountMinor: '-500',
          currency: 'EUR',
          description: 'pending',
          bankReference: null,
        },
      ],
    });
    const balance = { amountMinor: '100000', currency: 'EUR', observedAt: '2026-01-31T12:00:00.000Z' };
    expect(await body(server(), `${path}/balances`, reader)).toEqual({ balances: [balance] });
    expect(await body(server(), `${path}/balances?to=2026-01-30&to=2026-02-01`, reader)).toEqual({ balances: [] });
    const run = {
      kind: 'sync',
      finishedAt: expect.any(String),
      windowFrom: '2026-01-01',
      windowTo: '2026-01-31',
      result: 'complete',
      reason: null,
    };
    expect(await body(server(), `${path}/runs`, reader)).toEqual({ runs: [{ startedAt: expect.any(String), ...run, added: 1 }] });
    for (const [amount, observedAt] of [
      [5, '2026-01-31T23:30:00+00:00'],
      [6, '2026-02-01T00:15:00+01:00'],
      [7, '2026-02-01T00:00:00Z'],
    ] as const) {
      await sql`
        insert into balance_snapshots (account_id, kind, amount_minor, currency, observed_at, sync_run_id)
        select account_id, 'booked', ${amount}, 'EUR', ${observedAt}::timestamptz, id from sync_runs where account_id = ${reader.held.accountId}`;
    }
    const amounts = async (query: string) =>
      ((await body(server(), `${path}/balances?${query}`, reader)) as { balances: { amountMinor: string }[] }).balances.map(
        (row) => row.amountMinor,
      );
    expect(await amounts('from=2026-01-31&to=2026-01-31')).toEqual(['100000', '6', '5']);
    expect(await amounts('from=2026-02-01')).toEqual(['7']);
    await seedRun(sql, reader.held.accountId, '2030-02-02T00:00:00Z');
    expect(await body(server(), `${path}/runs?limit=1`, reader)).toEqual({
      runs: [{ ...run, startedAt: '2030-02-02T00:00:00.000Z', finishedAt: '2030-02-02T00:00:00.000Z', added: 2 }],
    });
  });

  test('the bookings page shows each owner their own category and null to a viewer, also to a demoted viewer who still holds an assignment', async () => {
    const { app, sql } = server();
    const anna = await seedReader(app, sql, 'anna');
    const ben = await seedReader(app, sql, 'ben');
    const cleo = await seedReader(app, sql, 'cleo');
    const account = await seedAccount(sql, anna, 'joint');
    const [food, rent] = await seedBookings(sql, account, [
      { bookingDate: '2026-11-04', amountMinor: -500n },
      { bookingDate: '2026-11-03', amountMinor: -900n },
    ]);
    await insertAccess(sql, 'account', account, ben.userId, 'owner');
    await grantViewer(sql, cleo.userId, { accountId: account });
    const annaFood = await app.categories.create(anna.userId, { name: 'Food', colour: '#1a99bf' });
    const benRent = await app.categories.create(ben.userId, { name: 'Rent', colour: '#7eb771' });
    if (typeof annaFood === 'string' || typeof benRent === 'string') throw new Error('not created');
    expect(await app.categories.assign(anna.userId, [bookingId(food)], annaFood.id)).toBe('done');
    expect(await app.categories.assign(ben.userId, [bookingId(rent)], benRent.id)).toBe('done');
    const categories = async (reader: Reader) =>
      ((await body(server(), `/api/accounts/${account}/bookings`, reader)) as { bookings: { categoryId: string | null }[] }).bookings.map(
        (booking) => booking.categoryId,
      );
    expect(await categories(anna)).toEqual([annaFood.id, null]);
    expect(await categories(ben)).toEqual([null, benRent.id]);
    expect(await categories(cleo)).toEqual([null, null]);
    await sql`update account_access set role = 'viewer' where account_id = ${account} and user_id = ${ben.userId}`;
    expect(await categories(ben)).toEqual([null, null]);
    expect(await sql`select count(*)::int as n from booking_categories where user_id = ${ben.userId}`).toEqual([{ n: 1 }]);
  });

  test('lists statements newest first with totals or null, honours the limit and returns each statement and the latest with its holdings', async () => {
    const { app, sql } = server();
    const reader = await seedReader(app, sql, 'statements');
    const { depotId } = reader.held;
    const statements = async (query: string) =>
      ((await body(server(), `/api/depots/${depotId}/statements${query}`, reader)) as { statements: Item[] }).statements;
    const [first] = await statements('');
    const newest = await seedStatement(sql, depotId, '2026-02-28', 9_007_199_254_740_993n);
    await seedHoldings(sql, newest);
    const statement = {
      id: newest,
      statementDate: '2026-02-28',
      observedAt: '2026-02-28T18:00:00.000Z',
      total: { amountMinor: '9007199254740993', currency: 'EUR' },
      holdingCount: 0,
    };
    expect(await statements('?limit=1')).toEqual([statement]);
    expect((await statements('')).map((row) => [row.id, row.statementDate, row.total])).toEqual([
      [newest, '2026-02-28', statement.total],
      [first?.id, '2026-01-31', { amountMinor: '500000', currency: 'EUR' }],
    ]);
    expect(await body(server(), `/api/depots/${depotId}/statements/${newest}`, reader)).toEqual({ statement, holdings });
    expect(await body(server(), `/api/depots/${depotId}/latest`, reader)).toEqual({ statement, holdings });
    expect(await body(server(), `/api/depots/${depotId}/statements/${first?.id}`, reader)).toMatchObject({
      statement: { statementDate: '2026-01-31', holdingCount: 1 },
      holdings: [{ position: 1, isin: 'DE0005190003', quantity: '10', quantityKind: 'units' }],
    });
    const nullTotal = await seedStatement(sql, depotId, '2026-03-31', null);
    expect(await statements('?limit=1')).toEqual([
      { id: nullTotal, statementDate: '2026-03-31', observedAt: '2026-03-31T18:00:00.000Z', total: null, holdingCount: 0 },
    ]);
  });

  test('no read response carries internal matching or run fields', async () => {
    const { app, sql } = server();
    const reader = await seedReader(app, sql, 'private');
    const { accountId, depotId } = reader.held;
    const [statement]: { id: string }[] = await sql`select id::text as id from depot_statements where depot_id = ${depotId}`;
    const paths = [
      '/api/accounts',
      ...['bookings', 'pending', 'balances', 'runs', 'shares'].map((route) => `/api/accounts/${accountId}/${route}`),
      ...['statements', `statements/${statement?.id}`, 'latest', 'shares'].map((route) => `/api/depots/${depotId}/${route}`),
    ];
    const texts: string[] = [];
    for (const path of paths) texts.push(await expectOk(server(), path, reader));
    expect(texts).toHaveLength(10);
    for (const text of texts) for (const key of forbiddenKeys) expect(text).not.toContain(key);
  });
});
