import { describe, expect, test } from 'bun:test';
import { withServer } from './fixtures/api-server';
import { seedReader } from './fixtures/read-api-data';
import { databaseAvailable } from './fixtures/test-database';

describe.skipIf(!databaseAvailable)('PostgresAccessStore', () => {
  test('answers the role of the user on their own account and depot', async () => {
    await withServer(async ({ app, sql }) => {
      const alice = await seedReader(app, sql, 'alice');
      expect(await app.access.accountRole(alice.userId, alice.held.accountId)).toBe('owner');
      expect(await app.access.depotRole(alice.userId, alice.held.depotId)).toBe('owner');
      await sql`update account_access set role = 'viewer'`;
      await sql`update depot_access set role = 'viewer'`;
      expect(await app.access.accountRole(alice.userId, alice.held.accountId)).toBe('viewer');
      expect(await app.access.depotRole(alice.userId, alice.held.depotId)).toBe('viewer');
    });
  });

  test('answers undefined without an access row, for unknown ids and for non-uuid text', async () => {
    await withServer(async ({ app, sql }) => {
      const alice = await seedReader(app, sql, 'alice');
      const bob = await seedReader(app, sql, 'bob');
      expect(await app.access.accountRole(alice.userId, bob.held.accountId)).toBeUndefined();
      expect(await app.access.depotRole(alice.userId, bob.held.depotId)).toBeUndefined();
      expect(await app.access.accountRole(alice.userId, alice.held.depotId)).toBeUndefined();
      expect(await app.access.depotRole(alice.userId, alice.held.accountId)).toBeUndefined();
      expect(await app.access.accountRole(alice.userId, 'not-a-uuid')).toBeUndefined();
      expect(await app.access.depotRole('not-a-uuid', alice.held.depotId)).toBeUndefined();
      await sql`delete from account_access`;
      expect(await app.access.accountRole(alice.userId, alice.held.accountId)).toBeUndefined();
    });
  });
});
