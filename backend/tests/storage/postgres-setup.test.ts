import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { UserRecord } from '../../src/auth/auth-store';
import { runSetup } from '../../src/auth/setup';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { PostgresSetupStore } from '../../src/storage/postgres-setup';
import { PostgresUserStore } from '../../src/storage/postgres-users';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const now = new Date('2026-12-04T10:00:00.000Z');
const password = 'correct horse battery';

interface Fixture {
  readonly setup: PostgresSetupStore;
  readonly otherSetup: PostgresSetupStore;
  readonly users: PostgresUserStore;
  readonly sql: SQL;
}

async function withSetup(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    const otherDb = openDatabase(database);
    try {
      await withClient(database, (sql) =>
        run({ setup: new PostgresSetupStore(db), otherSetup: new PostgresSetupStore(otherDb), users: new PostgresUserStore(db), sql }),
      );
    } finally {
      await closeDatabase(otherDb);
      await closeDatabase(db);
    }
  });
}

const setupLock = "select pg_advisory_xact_lock(hashtextextended('finance-tracker-setup', 0))";

async function seedId(rows: Promise<{ id: string }[]>): Promise<string> {
  const [row] = await rows;
  if (!row) throw new Error('no row');
  return row.id;
}

function seedLogin(sql: SQL, loginKey: string, userId: string | null): Promise<string> {
  return seedId(
    sql`insert into bank_logins (login_key, bank_code, updated_at, user_id) values (${loginKey}, '50010517', now(), ${userId}) returning id`,
  );
}

function seedAccount(sql: SQL, accountKey: string, loginId: string): Promise<string> {
  return seedId(sql`
    insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
    values (${accountKey}, '50010517', 'DE02500105170000000000', 'EUR', now(), ${loginId}) returning id`);
}

function seedDepot(sql: SQL, depotKey: string, loginId: string): Promise<string> {
  return seedId(sql`
    insert into depots (depot_key, bank_code, depot_number, created_at, login_id)
    values (${depotKey}, '50010517', '0000000045', now(), ${loginId}) returning id`);
}

async function seedOwnedData(sql: SQL): Promise<string> {
  const former = await seedId(
    sql`insert into users (username, display_name, created_at, updated_at) values ('former', 'former', now(), now()) returning id`,
  );
  const held = await seedLogin(sql, 'held-login', former);
  const free = await seedLogin(sql, 'free-login', null);
  const ownedAccount = await seedAccount(sql, 'owned-account', held);
  await seedAccount(sql, 'free-account', free);
  await seedAccount(sql, 'free-account-on-held-login', held);
  const ownedDepot = await seedDepot(sql, 'owned-depot', held);
  await seedDepot(sql, 'free-depot', free);
  await sql`insert into account_access (account_id, user_id, role) values (${ownedAccount}, ${former}, 'owner')`;
  await sql`insert into depot_access (depot_id, user_id, role) values (${ownedDepot}, ${former}, 'owner')`;
  await sql.begin(async (tx) => {
    await tx`set local session_replication_role = replica`;
    await tx`delete from users where id = ${former}`;
  });
  return former;
}

function accountOwners(sql: SQL): Promise<{ key: string; user_id: string; role: string }[]> {
  return sql`select a.account_key as key, x.user_id, x.role from account_access x join accounts a on a.id = x.account_id order by a.account_key`;
}

function depotOwners(sql: SQL): Promise<{ key: string; user_id: string; role: string }[]> {
  return sql`select d.depot_key as key, x.user_id, x.role from depot_access x join depots d on d.id = x.depot_id order by d.depot_key`;
}

function loginHolders(sql: SQL): Promise<{ key: string; user_id: string | null }[]> {
  return sql`select login_key as key, user_id from bank_logins order by login_key`;
}

function created(result: UserRecord | string): UserRecord {
  if (typeof result === 'string') throw new Error(result);
  return result;
}

describe.skipIf(!databaseAvailable)('PostgresSetupStore', () => {
  test('is needed until the first user exists', async () => {
    await withSetup(async ({ setup }) => {
      expect(await setup.isNeeded()).toBe(true);
      created(await setup.createFirstAdmin({ username: 'admin', displayName: 'Admin', passwordHash: '$argon2id$x' }, now));
      expect(await setup.isNeeded()).toBe(false);
    });
  });

  test('is not needed once any user exists, admin or not', async () => {
    await withSetup(async ({ setup, users }) => {
      await users.create({ username: 'someone', displayName: 'someone', passwordHash: null, isAdmin: false }, now);
      expect(await setup.isNeeded()).toBe(false);
    });
  });

  test('creates the first admin', async () => {
    await withSetup(async ({ setup, users }) => {
      const admin = created(await setup.createFirstAdmin({ username: 'admin', displayName: 'Admin', passwordHash: '$argon2id$x' }, now));
      expect(admin).toEqual({
        id: expect.any(String),
        username: 'admin',
        displayName: 'Admin',
        passwordHash: '$argon2id$x',
        isAdmin: true,
        disabled: false,
        mustChangePassword: false,
        createdAt: now,
        passwordChangedAt: now,
      });
      expect(await users.findById(admin.id)).toEqual(admin);
    });
  });

  test('refuses once any user exists', async () => {
    await withSetup(async ({ setup, users }) => {
      expect(await users.create({ username: 'someone', displayName: 'someone', passwordHash: null, isAdmin: false }, now)).not.toBe(
        'usernameTaken',
      );
      expect(await setup.createFirstAdmin({ username: 'admin', displayName: 'Admin', passwordHash: '$argon2id$x' }, now)).toBe(
        'setupClosed',
      );
      expect(await users.findByUsername('admin')).toBeUndefined();
    });
  });

  test('ten concurrent setups create exactly one admin', async () => {
    await withSetup(async ({ setup, sql }) => {
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, index) => runSetup({ setup, now }, { username: `admin-${index}`, password })),
      );
      const admins = results.filter((result) => typeof result !== 'string');
      expect(admins).toHaveLength(1);
      expect(results.filter((result) => result === 'setupClosed')).toHaveLength(9);
      const rows: { username: string; is_admin: boolean }[] = await sql`select username, is_admin from users`;
      expect(rows).toEqual([{ username: admins[0]?.username ?? '', is_admin: true }]);
    });
  });

  test('two first admins at once on two connections end with exactly one admin', async () => {
    await withSetup(async ({ setup, otherSetup, sql }) => {
      const results = await Promise.all([
        setup.createFirstAdmin({ username: 'first', displayName: 'First', passwordHash: '$argon2id$x' }, now),
        otherSetup.createFirstAdmin({ username: 'second', displayName: 'Second', passwordHash: '$argon2id$x' }, now),
      ]);
      expect(results.filter((result) => result === 'setupClosed')).toHaveLength(1);
      expect(results.filter((result) => typeof result !== 'string')).toHaveLength(1);
      expect(await sql`select count(*)::int as n from users where is_admin`).toEqual([{ n: 1 }]);
    });
  });

  test('a first admin waits for the setup lock and then sees the user created under it', async () => {
    await withSetup(async ({ setup, sql }) => {
      let release = () => {};
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked = () => {};
      const lockHeld = new Promise<void>((resolve) => {
        locked = resolve;
      });
      const holder = sql.begin(async (tx) => {
        await tx.unsafe(setupLock);
        locked();
        await released;
        await tx`insert into users (username, display_name, is_admin, created_at, updated_at) values ('holder', 'Holder', true, now(), now())`;
      });
      await lockHeld;
      let settled = false;
      const waiting = setup.createFirstAdmin({ username: 'admin', displayName: 'Admin', passwordHash: '$argon2id$x' }, now);
      waiting.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      await Bun.sleep(300);
      try {
        expect(settled).toBe(false);
      } finally {
        release();
      }
      await holder;
      expect(await waiting).toBe('setupClosed');
      expect(await sql`select username from users`).toEqual([{ username: 'holder' }]);
    });
  });

  test('setup adopts unowned accounts, depots and bank logins and leaves owned ones alone', async () => {
    await withSetup(async ({ setup, sql }) => {
      const former = await seedOwnedData(sql);
      const admin = created(await runSetup({ setup, now }, { username: 'admin', password })).id;
      expect(await accountOwners(sql)).toEqual([
        { key: 'free-account', user_id: admin, role: 'owner' },
        { key: 'free-account-on-held-login', user_id: admin, role: 'owner' },
        { key: 'owned-account', user_id: former, role: 'owner' },
      ]);
      expect(await depotOwners(sql)).toEqual([
        { key: 'free-depot', user_id: admin, role: 'owner' },
        { key: 'owned-depot', user_id: former, role: 'owner' },
      ]);
      expect(await loginHolders(sql)).toEqual([
        { key: 'free-login', user_id: admin },
        { key: 'held-login', user_id: former },
      ]);
    });
  });

  test('a refused setup adopts nothing', async () => {
    await withSetup(async ({ setup, sql }) => {
      created(await runSetup({ setup, now }, { username: 'admin', password }));
      const login = await seedLogin(sql, 'late-login', null);
      await seedAccount(sql, 'late-account', login);
      await seedDepot(sql, 'late-depot', login);
      expect(await runSetup({ setup, now }, { username: 'second', password })).toBe('setupClosed');
      expect(await accountOwners(sql)).toEqual([]);
      expect(await depotOwners(sql)).toEqual([]);
      expect(await loginHolders(sql)).toEqual([{ key: 'late-login', user_id: null }]);
    });
  });
});
