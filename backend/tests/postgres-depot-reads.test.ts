import { describe, expect, test } from 'bun:test';
import { withServer } from './fixtures/api-server';
import { seedDepot, seedReader, seedStatement } from './fixtures/read-api-data';
import { databaseAvailable } from './fixtures/test-database';

describe.skipIf(!databaseAvailable)('PostgresDepotReads', () => {
  test('lists the user depots by creation with the newest statement', async () => {
    await withServer(async ({ app, sql }) => {
      const alice = await seedReader(app, sql, 'alice');
      const empty = await seedDepot(sql, alice, 'empty');
      await seedReader(app, sql, 'bob');
      const newest = await seedStatement(sql, alice.held.depotId, '2026-02-28', null);
      await seedStatement(sql, alice.held.depotId, '2026-02-01', 1n);
      const list = await app.depotReads.list(alice.userId);
      expect(list.map((depot) => depot.id)).toEqual([alice.held.depotId, empty]);
      expect(list[0]).toMatchObject({ role: 'owner', depotNumber: '0000000045', latest: { id: Number(newest), totalMinor: null } });
      expect(list[1]).toMatchObject({ latest: null });
    });
  });

  test('reads statements newest first and a statement only under its own depot', async () => {
    await withServer(async ({ app, sql }) => {
      const alice = await seedReader(app, sql, 'alice');
      const other = await seedDepot(sql, alice, 'other');
      const { depotId } = alice.held;
      const later = await seedStatement(sql, depotId, '2026-02-01', 9n);
      const statements = await app.depotReads.statements(depotId, 10);
      expect(statements.map((row) => row.statementDate)).toEqual(['2026-02-01', '2026-01-31']);
      expect(statements[0]?.id).toBe(Number(later));
      expect(await app.depotReads.statements(depotId, 1)).toHaveLength(1);
      expect(await app.depotReads.statement(other, Number(later))).toBeUndefined();
      expect((await app.depotReads.statement(depotId, Number(later)))?.holdings).toEqual([]);
      const first = statements[1]?.id ?? 0;
      expect((await app.depotReads.statement(depotId, first))?.holdings).toMatchObject([{ position: 1, quantity: '10' }]);
      expect((await app.depotReads.latest(depotId))?.statement.id).toBe(Number(later));
      expect(await app.depotReads.latest(other)).toBeUndefined();
    });
  });
});
