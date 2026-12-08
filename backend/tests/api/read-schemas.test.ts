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
import { withServer } from '../fixtures/api-server';
import { body, seedAccount, seedBookings, seedDepot, seedHoldings, seedReader, seedRun, seedStatement } from '../fixtures/read-api-data';
import { databaseAvailable } from '../fixtures/test-database';

const amount = { amountMinor: '-1', currency: 'EUR' };

test('amounts are decimal strings, never numbers', () => {
  const booking = {
    id: 'f'.repeat(64),
    bookingDate: '2026-01-31',
    valueDate: '2026-01-31',
    ...amount,
    description: null,
    bankReference: null,
    categoryId: null,
  };
  expect(bookingPageResponse.parse({ bookings: [booking], nextCursor: null })).toEqual({ bookings: [booking], nextCursor: null });
  expect(bookingPageResponse.safeParse({ bookings: [{ ...booking, amountMinor: -1 }], nextCursor: null }).success).toBe(false);
  expect(bookingPageResponse.safeParse({ bookings: [{ ...booking, amountMinor: '1.5' }], nextCursor: null }).success).toBe(false);
  expect(
    statementsResponse.safeParse({ statements: [{ id: '1', statementDate: '2026-01-31', observedAt: 'x', total: null, holdingCount: 0 }] })
      .success,
  ).toBe(false);
});

test('dates are calendar dates and timestamps ISO strings', () => {
  const balance = { ...amount, observedAt: '2026-01-31T12:00:00.000Z' };
  expect(balancesResponse.parse({ balances: [balance] })).toEqual({ balances: [balance] });
  expect(balancesResponse.safeParse({ balances: [{ ...balance, observedAt: '2026-01-31' }] }).success).toBe(false);
  const run = {
    startedAt: '2026-01-31T12:00:00.000Z',
    finishedAt: null,
    windowFrom: '2026-01-01',
    windowTo: '2026-01-31',
    result: null,
    reason: null,
    added: null,
  };
  expect(runsResponse.parse({ runs: [run] })).toEqual({ runs: [run] });
  expect(runsResponse.safeParse({ runs: [{ ...run, windowFrom: '2026-01-01T00:00:00Z' }] }).success).toBe(false);
});

test('the account list tells accounts and depots apart by kind', () => {
  const account = {
    kind: 'account',
    id: '00000000-0000-4000-8000-000000000001',
    role: 'viewer',
    bankCode: '50010517',
    iban: 'DE02500105170000000000',
    currency: 'EUR',
    displayName: 'Giro',
    accountKind: 'checking',
    loginId: '00000000-0000-4000-8000-000000000002',
    synced: true,
    sharedBy: { username: 'bob', displayName: 'Bob' },
    balance: null,
    through: null,
    lastRun: null,
  };
  const depot = {
    kind: 'depot',
    id: account.id,
    role: 'owner',
    bankCode: '50010517',
    depotNumber: '1',
    displayName: 'Depot',
    loginId: null,
    synced: true,
    sharedBy: null,
    latest: null,
  };
  const items: unknown[] = [account, depot];
  expect(JSON.stringify(accountsResponse.parse({ items }))).toBe(JSON.stringify({ items }));
  expect(accountsResponse.safeParse({ items: [{ ...depot, kind: 'account' }] }).success).toBe(false);
  expect(accountsResponse.safeParse({ items: [{ ...account, role: 'admin' }] }).success).toBe(false);
  expect(accountsResponse.safeParse({ items: [{ ...account, accountKind: null }] }).success).toBe(true);
  expect(accountsResponse.safeParse({ items: [{ ...account, accountKind: 'loan' }] }).success).toBe(false);
  expect(accountsResponse.safeParse({ items: [{ ...depot, displayName: null }] }).success).toBe(false);
  expect(accountsResponse.safeParse({ items: [{ ...account, loginId: null, synced: false, sharedBy: null }] }).success).toBe(true);
  expect(accountsResponse.safeParse({ items: [{ ...account, synced: undefined }] }).success).toBe(false);
  expect(accountsResponse.safeParse({ items: [{ ...depot, sharedBy: undefined }] }).success).toBe(false);
  expect(accountsResponse.safeParse({ items: [{ ...depot, sharedBy: { username: 'bob' } }] }).success).toBe(false);
});

test('an empty depot has no statement and no holdings', () => {
  expect(statementDetailResponse.parse({ statement: null, holdings: [] })).toEqual({ statement: null, holdings: [] });
  expect(pendingResponse.parse({ pending: [] })).toEqual({ pending: [] });
});

describe.skipIf(!databaseAvailable)('read response schemas', () => {
  test('every read route answers exactly what its response schema describes', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const { accountId, depotId } = alice.held;
      const empty = await seedAccount(server.sql, alice, 'empty');
      const emptyDepot = await seedDepot(server.sql, alice, 'empty');
      await seedBookings(server.sql, accountId, [
        { bookingDate: '2026-01-02', amountMinor: 9_007_199_254_740_993n },
        { bookingDate: '2026-01-01', amountMinor: -1n },
      ]);
      await seedRun(server.sql, accountId, '2026-02-02T10:00:00Z', null);
      const statementId = await seedStatement(server.sql, depotId, '2026-02-28', null);
      await seedHoldings(server.sql, statementId);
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
        const sent = await body(server, path, alice);
        expect(`${path} ${JSON.stringify(schema.parse(sent))}`).toBe(`${path} ${JSON.stringify(sent)}`);
      }
      for (const path of [`/api/depots/${depotId}/statements/${statementId}`, `/api/depots/${depotId}/latest`]) {
        const detail = (await body(server, path, alice)) as { holdings: unknown[] };
        expect(`${path} ${detail.holdings.length}`).toBe(`${path} 2`);
      }
      const statements = (await body(server, `/api/depots/${depotId}/statements`, alice)) as { statements: { total: unknown }[] };
      expect(statements.statements.map((row) => row.total)).toContainEqual(null);
    });
  });
});
