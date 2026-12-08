import { describe, expect, test } from 'bun:test';
import { createDepotReadRoutes } from '../../src/http/depot-read-routes';
import { routeKeys, withOfflineContext } from '../fixtures/api-routes';
import { withServer } from '../fixtures/api-server';
import { body, expectFailure, seedDepot, seedHoldings, seedReader, seedStatement } from '../fixtures/read-api-data';
import { databaseAvailable } from '../fixtures/test-database';

const detail = {
  holdings: [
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
  ],
};

test('serves the depot read routes as GET routes', async () => {
  await withOfflineContext((context) => {
    expect(routeKeys(createDepotReadRoutes(context))).toEqual([
      'GET /:id/statements',
      'GET /:id/statements/:statementId',
      'GET /:id/latest',
    ]);
  });
});

describe.skipIf(!databaseAvailable)('depot read routes', () => {
  test('lists statements newest first with totals or null and honours the limit', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const { depotId } = alice.held;
      const newest = await seedStatement(server.sql, depotId, '2026-02-28', null);
      expect(await body(server, `/api/depots/${depotId}/statements?limit=1`, alice)).toEqual({
        statements: [{ id: newest, statementDate: '2026-02-28', observedAt: '2026-02-28T18:00:00.000Z', total: null, holdingCount: 0 }],
      });
      const all = (await body(server, `/api/depots/${depotId}/statements`, alice)) as {
        statements: { statementDate: string; total: unknown }[];
      };
      expect(all.statements.map((row) => [row.statementDate, row.total])).toEqual([
        ['2026-02-28', null],
        ['2026-01-31', { amountMinor: '500000', currency: 'EUR' }],
      ]);
      for (const limit of ['0', '101', 'x'])
        await expectFailure(server, `/api/depots/${depotId}/statements?limit=${limit}`, alice, 400, 'invalidRequest');
    });
  });

  test('returns one statement with its holdings as stored decimal strings', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const { depotId } = alice.held;
      const statementId = await seedStatement(server.sql, depotId, '2026-02-28', 9_007_199_254_740_993n);
      await seedHoldings(server.sql, statementId);
      const statement = {
        id: statementId,
        statementDate: '2026-02-28',
        observedAt: '2026-02-28T18:00:00.000Z',
        total: { amountMinor: '9007199254740993', currency: 'EUR' },
        holdingCount: 0,
      };
      expect(await body(server, `/api/depots/${depotId}/statements/${statementId}`, alice)).toEqual({ statement, ...detail });
      expect(await body(server, `/api/depots/${depotId}/latest`, alice)).toEqual({ statement, ...detail });
    });
  });

  test('a statement of another depot or a malformed statement id answers 404 notFound', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const other = await seedDepot(server.sql, alice, 'other');
      const statementId = await seedStatement(server.sql, alice.held.depotId, '2026-02-28', null);
      for (const id of [statementId, '0', '-1', 'abc', '99999999', '1.0', '1234567890123456']) {
        await expectFailure(server, `/api/depots/${other}/statements/${id}`, alice, 404, 'notFound');
      }
    });
  });

  test('a depot in the item list shows its display name, or its key without one, and its login', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const named = await seedDepot(server.sql, alice, 'named');
      await server.sql`update depots set display_name = 'Shares' where id = ${named}`;
      const listed = (await body(server, '/api/accounts', alice)) as { items: Record<string, unknown>[] };
      expect(
        listed.items
          .filter((item) => item.kind === 'depot')
          .map(({ id, displayName, loginId, accountKind }) => ({ id, displayName, loginId, accountKind })),
      ).toEqual([
        { id: alice.held.depotId, displayName: 'depot-alice-login', loginId: alice.held.loginId, accountKind: undefined },
        { id: named, displayName: 'Shares', loginId: alice.held.loginId, accountKind: undefined },
      ]);
    });
  });

  test('an empty depot has no latest statement', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const empty = await seedDepot(server.sql, alice, 'empty');
      expect(await body(server, `/api/depots/${empty}/latest`, alice)).toEqual({ statement: null, holdings: [] });
      expect(await body(server, `/api/depots/${empty}/statements`, alice)).toEqual({ statements: [] });
    });
  });
});
