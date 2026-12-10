import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { StoreDepot } from '../../src/banking/depot-store';
import { fakeDepotStatement } from '../../src/banking/fints/fake-ing-bank';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { PostgresDepotStore } from '../../src/storage/postgres-depot-store';
import { grantHolderOwnership } from '../../src/storage/postgres-ownership-rows';
import { oneWhileHeld, outcomeOf } from '../fixtures/held-transaction-race';
import { accountKey, loginKey, newKey, window, withClient, withStore } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

type ItemKind = 'account' | 'depot';

interface Ownership {
  readonly sql: SQL;
  readonly read: () => Promise<void>;
  readonly owners: () => Promise<unknown[]>;
  readonly items: () => Promise<number>;
}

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

async function readAccount(database: DatabaseSettings): Promise<void> {
  await withStore(database, await newKey(), async (store) => {
    expect(await store.withAccount(accountKey, window, async () => 'read')).toBe('read');
  });
}

async function readDepot(db: Database): Promise<void> {
  expect(await new PostgresDepotStore(db, loginKey, [depot]).saveDepotStatement(depot.depotKey, fakeDepotStatement)).toEqual({
    kind: 'saved',
  });
}

async function withOwnership(kind: ItemKind, run: (ownership: Ownership) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    await withStore(database, await newKey(), async (_store, db) => {
      await withClient(database, (sql) =>
        run({
          sql,
          read: () => (kind === 'account' ? readAccount(database) : readDepot(db)),
          owners: () =>
            kind === 'account'
              ? sql`select a.account_key as key, x.user_id, x.role from account_access x join accounts a on a.id = x.account_id`
              : sql`select d.depot_key as key, x.user_id, x.role from depot_access x join depots d on d.id = x.depot_id`,
          items: async () => {
            const [row]: { n: number }[] =
              kind === 'account' ? await sql`select count(*)::int as n from accounts` : await sql`select count(*)::int as n from depots`;
            return row?.n ?? 0;
          },
        }),
      );
    });
  });
}

function keyOf(kind: ItemKind): string {
  return kind === 'account' ? accountKey : depot.depotKey;
}

describe.skipIf(!databaseAvailable)('holder ownership of read items', () => {
  test.each(['account', 'depot'] as const)('the first read of a new %s grants only the login holder owner, once', async (kind) => {
    await withOwnership(kind, async ({ sql, read, owners, items }) => {
      const holder = await seedUser(sql, 'holder');
      await seedUser(sql, 'someone');
      await seedLogin(sql, holder);
      await read();
      await read();
      expect(await items()).toBe(1);
      expect(await owners()).toEqual([{ key: keyOf(kind), user_id: holder, role: 'owner' }]);
    });
  });

  test.each(['account', 'depot'] as const)(
    'a read of a new %s while the login has no holder grants nothing, and the next read after the login gains one grants it owner',
    async (kind) => {
      await withOwnership(kind, async ({ sql, read, owners, items }) => {
        await seedUser(sql, 'someone');
        const loginId = await seedLogin(sql, null);
        await read();
        expect(await items()).toBe(1);
        expect(await owners()).toEqual([]);
        const holder = await seedUser(sql, 'holder');
        await sql`update bank_logins set user_id = ${holder} where id = ${loginId}`;
        await read();
        expect(await owners()).toEqual([{ key: keyOf(kind), user_id: holder, role: 'owner' }]);
      });
    },
  );

  test('the holder is granted an account only while it belongs to that login, and the grant waits for a detach in progress', async () => {
    await withTestDatabase(async (database) => {
      const db = openDatabase(database);
      try {
        await withClient(database, async (sql) => {
          const holder = await seedUser(sql, 'holder');
          const loginId = await seedLogin(sql, holder);
          const seedAccount = async (key: string, login: string | null): Promise<string> => {
            const [row]: { id: string }[] = await sql`
              insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
              values (${key}, ${loginKey}, ${`DE00${key}`}, 'EUR', now(), ${login}) returning id`;
            if (!row) throw new Error('no account');
            return row.id;
          };
          const owners = (accountId: string) => sql`select user_id, role from account_access where account_id = ${accountId}`;
          const attached = await seedAccount('attached', loginId);
          const detached = await seedAccount('detached', null);
          const leaving = await seedAccount('leaving', loginId);
          const [otherLogin]: { id: string }[] = await sql`
            insert into bank_logins (login_key, bank_code, updated_at, user_id)
            values ('another-login', ${loginKey}, now(), ${await seedUser(sql, 'someone')}) returning id`;
          const elsewhere = await seedAccount('elsewhere', otherLogin?.id ?? null);
          for (const id of [attached, detached, elsewhere]) await grantHolderOwnership(db, { kind: 'account', id }, loginId);
          expect(await owners(attached)).toEqual([{ user_id: holder, role: 'owner' }]);
          expect(await owners(detached)).toEqual([]);
          expect(await owners(elsewhere)).toEqual([]);
          const waited = await oneWhileHeld(
            { database, db, sql },
            (detach) => detach`update accounts set login_id = null where id = ${leaving}`,
            (waiting) => grantHolderOwnership(waiting, { kind: 'account', id: leaving }, loginId),
          );
          expect(outcomeOf(waited)).toBeUndefined();
          expect(await owners(leaving)).toEqual([]);
        });
      } finally {
        await closeDatabase(db);
      }
    });
  });
});
