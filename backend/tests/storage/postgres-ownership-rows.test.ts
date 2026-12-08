import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { StoreDepot } from '../../src/banking/depot-store';
import { fakeDepotStatement } from '../../src/banking/fints/fake-ing-bank';
import type { Database } from '../../src/storage/database';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { PostgresDepotStore } from '../../src/storage/postgres-depot-store';
import { grantHolderOwnership } from '../../src/storage/postgres-ownership-rows';
import { accountKey, loginKey, newKey, window, withClient, withStore } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const depot: StoreDepot = { depotKey: 'ownership-test-depot', bankCode: loginKey, depotNumber: '0000000045' };

async function seedUser(sql: SQL, username: string): Promise<string> {
  const [row]: { id: string }[] = await sql`
    insert into users (username, display_name, created_at, updated_at) values (${username}, ${username}, now(), now()) returning id`;
  if (!row) throw new Error('no user');
  return row.id;
}

async function seedLogin(sql: SQL, userId: string | null): Promise<string> {
  const [row]: { id: string }[] = await sql`
    insert into bank_logins (login_key, bank_code, updated_at, user_id) values (${loginKey}, ${loginKey}, now(), ${userId}) returning id`;
  if (!row) throw new Error('no login');
  return row.id;
}

async function createAccount(database: DatabaseSettings): Promise<void> {
  await withStore(database, await newKey(), async (store) => {
    expect(await store.withAccount(accountKey, window, async () => 'created')).toBe('created');
  });
}

async function createDepot(db: Database): Promise<void> {
  expect(await new PostgresDepotStore(db, loginKey, [depot]).saveDepotStatement(depot.depotKey, fakeDepotStatement)).toEqual({
    kind: 'saved',
  });
}

function accountAccess(sql: SQL) {
  return sql`select a.account_key, x.user_id, x.role from account_access x join accounts a on a.id = x.account_id`;
}

function depotAccess(sql: SQL) {
  return sql`select d.depot_key, x.user_id, x.role from depot_access x join depots d on d.id = x.depot_id`;
}

async function onlyId(sql: SQL, table: 'accounts' | 'depots'): Promise<string> {
  const rows: { id: string }[] = table === 'accounts' ? await sql`select id from accounts` : await sql`select id from depots`;
  const [row] = rows;
  if (!row || rows.length !== 1) throw new Error('expected one row');
  return row.id;
}

async function withOwnershipDatabase(run: (database: DatabaseSettings, db: Database, sql: SQL) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    await withStore(database, await newKey(), async (_store, db) => {
      await withClient(database, (sql) => run(database, db, sql));
    });
  });
}

describe.skipIf(!databaseAvailable)('grantHolderOwnership for accounts', () => {
  test('grants the login holder owner on a new account', async () => {
    await withOwnershipDatabase(async (database, _db, sql) => {
      const holder = await seedUser(sql, 'holder');
      await seedUser(sql, 'someone');
      await seedLogin(sql, holder);
      await createAccount(database);
      expect(await accountAccess(sql)).toEqual([{ account_key: accountKey, user_id: holder, role: 'owner' }]);
    });
  });

  test('grants nothing while the login has no holder', async () => {
    await withOwnershipDatabase(async (database, _db, sql) => {
      await seedUser(sql, 'someone');
      await seedLogin(sql, null);
      await createAccount(database);
      expect(await onlyId(sql, 'accounts')).toBeString();
      expect(await accountAccess(sql)).toEqual([]);
    });
  });

  test('is idempotent', async () => {
    await withOwnershipDatabase(async (database, db, sql) => {
      const holder = await seedUser(sql, 'holder');
      const loginId = await seedLogin(sql, holder);
      await createAccount(database);
      const id = await onlyId(sql, 'accounts');
      await grantHolderOwnership(db, { kind: 'account', id }, loginId);
      await db.transaction((tx) => grantHolderOwnership(tx, { kind: 'account', id }, loginId));
      await createAccount(database);
      expect(await accountAccess(sql)).toEqual([{ account_key: accountKey, user_id: holder, role: 'owner' }]);
    });
  });
});

describe.skipIf(!databaseAvailable)('grantHolderOwnership on a repeat ensure', () => {
  test('grants the owner on an existing account once its login gains a holder', async () => {
    await withOwnershipDatabase(async (database, _db, sql) => {
      const loginId = await seedLogin(sql, null);
      await createAccount(database);
      expect(await accountAccess(sql)).toEqual([]);
      const holder = await seedUser(sql, 'holder');
      await sql`update bank_logins set user_id = ${holder} where id = ${loginId}`;
      await createAccount(database);
      expect(await accountAccess(sql)).toEqual([{ account_key: accountKey, user_id: holder, role: 'owner' }]);
    });
  });

  test('grants the owner on an existing depot once its login gains a holder', async () => {
    await withOwnershipDatabase(async (_database, db, sql) => {
      const loginId = await seedLogin(sql, null);
      await createDepot(db);
      expect(await depotAccess(sql)).toEqual([]);
      const holder = await seedUser(sql, 'holder');
      await sql`update bank_logins set user_id = ${holder} where id = ${loginId}`;
      await createDepot(db);
      expect(await depotAccess(sql)).toEqual([{ depot_key: depot.depotKey, user_id: holder, role: 'owner' }]);
    });
  });
});

describe.skipIf(!databaseAvailable)('grantHolderOwnership for depots', () => {
  test('grants the login holder owner on a new depot', async () => {
    await withOwnershipDatabase(async (_database, db, sql) => {
      const holder = await seedUser(sql, 'holder');
      await seedUser(sql, 'someone');
      await seedLogin(sql, holder);
      await createDepot(db);
      expect(await depotAccess(sql)).toEqual([{ depot_key: depot.depotKey, user_id: holder, role: 'owner' }]);
    });
  });

  test('grants nothing while the login has no holder', async () => {
    await withOwnershipDatabase(async (_database, db, sql) => {
      await seedUser(sql, 'someone');
      await seedLogin(sql, null);
      await createDepot(db);
      expect(await onlyId(sql, 'depots')).toBeString();
      expect(await depotAccess(sql)).toEqual([]);
    });
  });

  test('is idempotent', async () => {
    await withOwnershipDatabase(async (_database, db, sql) => {
      const holder = await seedUser(sql, 'holder');
      const loginId = await seedLogin(sql, holder);
      await createDepot(db);
      const id = await onlyId(sql, 'depots');
      await grantHolderOwnership(db, { kind: 'depot', id }, loginId);
      await db.transaction((tx) => grantHolderOwnership(tx, { kind: 'depot', id }, loginId));
      await createDepot(db);
      expect(await depotAccess(sql)).toEqual([{ depot_key: depot.depotKey, user_id: holder, role: 'owner' }]);
    });
  });
});
