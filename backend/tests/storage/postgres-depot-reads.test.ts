import { describe, expect, test } from 'bun:test';
import { withServer } from '../fixtures/api-server';
import { seedDepot, seedReader, seedStatement } from '../fixtures/read-api-data';
import { insertAccess } from '../fixtures/share-data';
import { databaseAvailable } from '../fixtures/test-database';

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

  test('the login ID goes only to its holder, every depot is synced, and sharedBy names the granter of the own row', async () => {
    await withServer(async ({ app, sql }) => {
      const alice = await seedReader(app, sql, 'alice');
      const bob = await seedReader(app, sql, 'bob');
      const unnamed = await seedDepot(sql, alice, 'unnamed');
      await insertAccess(sql, 'depot', alice.held.depotId, bob.userId, 'viewer', alice.userId);
      await insertAccess(sql, 'depot', unnamed, bob.userId, 'viewer');
      const facts = async (userId: string) =>
        (await app.depotReads.list(userId)).map(({ id, role, loginId, synced, sharedBy }) => ({ id, role, loginId, synced, sharedBy }));
      expect(await facts(alice.userId)).toEqual([
        { id: alice.held.depotId, role: 'owner', loginId: alice.held.loginId, synced: true, sharedBy: null },
        { id: unnamed, role: 'owner', loginId: alice.held.loginId, synced: true, sharedBy: null },
      ]);
      expect(await facts(bob.userId)).toEqual([
        { id: alice.held.depotId, role: 'viewer', loginId: null, synced: true, sharedBy: { username: 'alice', displayName: 'alice' } },
        { id: bob.held.depotId, role: 'owner', loginId: bob.held.loginId, synced: true, sharedBy: null },
        { id: unnamed, role: 'viewer', loginId: null, synced: true, sharedBy: null },
      ]);
      await sql`update bank_logins set user_id = null where id = ${alice.held.loginId}`;
      expect((await facts(alice.userId)).map(({ loginId }) => loginId)).toEqual([null, null]);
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
