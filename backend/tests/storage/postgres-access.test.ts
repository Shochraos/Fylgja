import { describe, expect, test } from 'bun:test';
import type { Database } from '../../src/storage/database';
import { PostgresManualAccounts } from '../../src/storage/postgres-manual-accounts';
import { PostgresManualBanks } from '../../src/storage/postgres-manual-banks';
import { withServer } from '../fixtures/api-server';
import { seedReader } from '../fixtures/read-api-data';
import { databaseAvailable } from '../fixtures/test-database';

const created = new Date('2026-12-01T10:00:00.000Z');

async function manualBank(db: Database, userId: string): Promise<string> {
  const result = await new PostgresManualBanks(db).create(userId, 'Bank', created);
  if (!('id' in result)) throw new Error(result.reason);
  return result.id;
}

async function manualAccount(db: Database, userId: string, bankId: string): Promise<string> {
  const input = { bankId, displayName: 'Giro', kind: 'checking', currency: 'EUR' } as const;
  const result = await new PostgresManualAccounts(db).create(userId, input, created);
  if (!('id' in result)) throw new Error(result.reason);
  return result.id;
}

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

  test('answers the role on a manual account and owner on an own manual bank', async () => {
    await withServer(async ({ app, sql }) => {
      const alice = await seedReader(app, sql, 'alice');
      const bob = await seedReader(app, sql, 'bob');
      const aliceBank = await manualBank(app.db, alice.userId);
      const bobBank = await manualBank(app.db, bob.userId);
      const aliceAccount = await manualAccount(app.db, alice.userId, aliceBank);
      const bobAccount = await manualAccount(app.db, bob.userId, bobBank);
      expect(await app.access.manualAccountRole(alice.userId, aliceAccount)).toBe('owner');
      expect(await app.access.manualBankRole(alice.userId, aliceBank)).toBe('owner');
      expect(await app.access.manualAccountRole(alice.userId, aliceAccount.toUpperCase())).toBe('owner');
      expect(await app.access.manualBankRole(alice.userId, aliceBank.toUpperCase())).toBe('owner');
      await sql`insert into manual_account_access (account_id, user_id, role) values (${bobAccount}, ${alice.userId}, 'viewer')`;
      expect(await app.access.manualAccountRole(alice.userId, bobAccount)).toBe('viewer');
    });
  });

  test('answers undefined for another user manual item, a bank id as account id and non-uuid text', async () => {
    await withServer(async ({ app, sql }) => {
      const alice = await seedReader(app, sql, 'alice');
      const bob = await seedReader(app, sql, 'bob');
      const aliceBank = await manualBank(app.db, alice.userId);
      const bobBank = await manualBank(app.db, bob.userId);
      const bobAccount = await manualAccount(app.db, bob.userId, bobBank);
      expect(await app.access.manualAccountRole(alice.userId, bobAccount)).toBeUndefined();
      expect(await app.access.manualBankRole(alice.userId, bobBank)).toBeUndefined();
      expect(await app.access.manualAccountRole(alice.userId, aliceBank)).toBeUndefined();
      expect(await app.access.manualBankRole(bob.userId, bobAccount)).toBeUndefined();
      expect(await app.access.manualAccountRole(alice.userId, alice.held.accountId)).toBeUndefined();
      expect(await app.access.manualAccountRole(alice.userId, 'not-a-uuid')).toBeUndefined();
      expect(await app.access.manualAccountRole('not-a-uuid', bobAccount)).toBeUndefined();
      expect(await app.access.manualBankRole(alice.userId, 'not-a-uuid')).toBeUndefined();
      expect(await app.access.manualBankRole('not-a-uuid', aliceBank)).toBeUndefined();
    });
  });
});
