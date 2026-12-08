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
import {
  body,
  expectFailure,
  type Reader,
  seedAccount,
  seedBookings,
  seedDepot,
  seedHoldings,
  seedReader,
  seedRun,
  seedStatement,
} from '../fixtures/read-api-data';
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
      for (const query of ['?from=2026-02-30', '?to=yesterday', '?from=', '?from=2026-01-02&to=2026-01-01', '?to=2026-01-01T00:00:00Z']) {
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
    const injected = Buffer.from(JSON.stringify({ d: '2026-01-01', i: "x' or '1'='1" })).toString('base64url');
    for (const cursor of [injected, first.nextCursor.slice(1), '', "'"]) {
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
    for (const id of ['0', '-1', '01', '1.0', 'abc', '1234567890123456']) {
      await expectFailure(server(), `/api/depots/${manyDepot}/statements/${id}`, alice, 404, 'notFound');
    }
    await expectFailure(server(), `/api/depots/x/statements/${statementId}`, alice, 404, 'notFound');
  });
});
