import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { sql as drizzleSql } from 'drizzle-orm';
import type { StoreDepot } from '../../src/banking/depot-store';
import { fakeDepotStatement } from '../../src/banking/fints/fake-ing-bank';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { PostgresDepotStore } from '../../src/storage/postgres-depot-store';
import { grantHolderOwnership } from '../../src/storage/postgres-ownership-rows';
import { accounts, depots } from '../../src/storage/schema';
import { type Holder, oneWhileHeld, outcomeOf, outcomes, raceWhileHeld } from '../fixtures/held-transaction-race';
import { lockWaits } from '../fixtures/lock-waits';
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
    'a read of a new %s grants the holder under a repeatable-read database default',
    async (kind) => {
      await withOwnership(kind, async ({ sql, read, owners }) => {
        const [current]: { name: string }[] = await sql`select current_database() as name`;
        await sql.unsafe(`alter database ${current?.name} set default_transaction_isolation = 'repeatable read'`);
        const holder = await seedUser(sql, 'holder');
        await seedLogin(sql, holder);
        await read();
        expect(await owners()).toEqual([{ key: keyOf(kind), user_id: holder, role: 'owner' }]);
      });
    },
  );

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

  test.each(['account', 'depot'] as const)(
    'the holder is granted a %s only while it belongs to that login, and the grant waits for a move in progress',
    async (kind) => {
      await withTestDatabase(async (database) => {
        const db = openDatabase(database);
        try {
          await withClient(database, async (sql) => {
            const holder = await seedUser(sql, 'holder');
            const loginId = await seedLogin(sql, holder);
            const [otherLogin]: { id: string }[] = await sql`
              insert into bank_logins (login_key, bank_code, updated_at, user_id)
              values ('another-login', ${loginKey}, now(), ${await seedUser(sql, 'someone')}) returning id`;
            if (!otherLogin) throw new Error('no login');
            const seedItem = async (key: string, login: string | null): Promise<string> => {
              const [row]: { id: string }[] =
                kind === 'account'
                  ? await sql`
                      insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
                      values (${key}, ${loginKey}, ${`DE00${key}`}, 'EUR', now(), ${login}) returning id`
                  : await sql`
                      insert into depots (depot_key, bank_code, depot_number, created_at, login_id)
                      values (${key}, ${loginKey}, ${key}, now(), ${login}) returning id`;
              if (!row) throw new Error('no item');
              return row.id;
            };
            const owners = (id: string) =>
              kind === 'account'
                ? sql`select user_id, role from account_access where account_id = ${id}`
                : sql`select user_id, role from depot_access where depot_id = ${id}`;
            const move = (holderTx: Holder, id: string) =>
              kind === 'account'
                ? holderTx`update accounts set login_id = ${otherLogin.id} where id = ${id}`
                : holderTx`update depots set login_id = ${otherLogin.id} where id = ${id}`;
            const grant = (target: Database, id: string) =>
              target.transaction((tx) => grantHolderOwnership(tx, { kind, id }, loginId), { isolationLevel: 'read committed' });
            const attached = await seedItem('attached', loginId);
            const elsewhere = await seedItem('elsewhere', otherLogin.id);
            const leaving = await seedItem('leaving', loginId);
            const detached = kind === 'account' ? await seedItem('detached', null) : elsewhere;
            for (const id of [attached, detached, elsewhere]) await grant(db, id);
            expect(await owners(attached)).toEqual([{ user_id: holder, role: 'owner' }]);
            expect(await owners(detached)).toEqual([]);
            expect(await owners(elsewhere)).toEqual([]);
            const waited = await oneWhileHeld(
              { database, db, sql },
              (holderTx) => move(holderTx, leaving),
              (waiting) => grant(waiting, leaving),
            );
            expect(outcomeOf(waited)).toBeUndefined();
            expect(await owners(leaving)).toEqual([]);
          });
        } finally {
          await closeDatabase(db);
        }
      });
    },
  );

  test.each(['account', 'depot'] as const)(
    'granting a %s waits for the holder user row before it locks the item, in the order deletions use',
    async (kind) => {
      await withTestDatabase(async (database) => {
        const db = openDatabase(database);
        try {
          await withClient(database, async (sql) => {
            const holder = await seedUser(sql, 'holder');
            const loginId = await seedLogin(sql, holder);
            const [item]: { id: string }[] =
              kind === 'account'
                ? await sql`
                    insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
                    values ('ordered', ${loginKey}, 'DE00ordered', 'EUR', now(), ${loginId}) returning id`
                : await sql`
                    insert into depots (depot_key, bank_code, depot_number, created_at, login_id)
                    values ('ordered', ${loginKey}, 'ordered', now(), ${loginId}) returning id`;
            if (!item) throw new Error('no item');
            let waits: string[] = [];
            const results = await raceWhileHeld(
              { database, db, sql },
              (holderTx) => holderTx`select id from users where id = ${holder} for update`,
              (waiting) =>
                waiting.transaction((tx) => grantHolderOwnership(tx, { kind, id: item.id }, loginId), { isolationLevel: 'read committed' }),
              async (other) => {
                const table = kind === 'account' ? accounts : depots;
                await other.transaction((tx) => tx.execute(drizzleSql`select id from ${table} where id = ${item.id} for update nowait`));
                return 'item row free';
              },
              'commit',
              async () => {
                waits = await lockWaits(sql);
              },
              'finishesWhileLeftWaits',
            );
            expect(outcomes(results)).toEqual([undefined, 'item row free']);
            expect(waits).toEqual(['select users for key share (transactionid) behind the holder']);
            const granted =
              kind === 'account'
                ? await sql`select user_id from account_access where account_id = ${item.id}`
                : await sql`select user_id from depot_access where depot_id = ${item.id}`;
            expect(granted).toEqual([{ user_id: holder }]);
          });
        } finally {
          await closeDatabase(db);
        }
      });
    },
  );
});
