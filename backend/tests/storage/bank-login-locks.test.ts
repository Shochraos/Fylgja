import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { defaultAutomaticSync } from '../../src/banking/automatic-sync';
import { ValidationError } from '../../src/banking/fints/checks';
import { fakeIng } from '../../src/banking/fints/fake-ing-bank';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresBankCredentials } from '../../src/storage/postgres-bank-credentials';
import { PostgresBankLogins } from '../../src/storage/postgres-bank-logins';
import { deleteLoginsWithData } from '../../src/storage/postgres-login-deletion';
import { PostgresWebSignIn } from '../../src/storage/postgres-web-sign-in';
import { session } from '../fixtures/bank-login-api';
import { eachTable, rowCounts, seedBareUser, seedHeldData } from '../fixtures/held-data';
import { waitingForLocks } from '../fixtures/held-transaction-race';
import { newKey, withClient } from '../fixtures/postgres-store';
import { isLoginLockFor, withStatementHook } from '../fixtures/statement-hook';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const ing = '50010517';
const login = { username: fakeIng.userId, pin: fakeIng.pin };
const savedAt = new Date('2026-03-01T09:00:00.000Z');

interface Fixture {
  readonly db: Database;
  readonly sql: SQL;
  readonly key: CryptoKey;
  readonly credentials: PostgresBankCredentials;
  readonly logins: PostgresBankLogins;
}

async function withLogins(run: (fixture: Fixture) => Promise<void>, defaultIsolation?: string): Promise<void> {
  await withTestDatabase(async (database) => {
    if (defaultIsolation !== undefined)
      await withClient(database, (sql) =>
        sql.unsafe(`alter database ${database.name} set default_transaction_isolation = '${defaultIsolation}'`),
      );
    const db = openDatabase(database);
    try {
      const key = await newKey();
      const credentials = new PostgresBankCredentials(db, key);
      await withClient(database, (sql) => run({ db, sql, key, credentials, logins: new PostgresBankLogins(db, credentials) }));
    } finally {
      await closeDatabase(db);
    }
  });
}

async function seedLogin(sql: SQL, loginKey: string, userId: string | null = null): Promise<string> {
  const [row]: { id: string }[] = await sql`
    insert into bank_logins (login_key, bank_code, auth_halted, session_ciphertext, updated_at, user_id)
    values (${loginKey}, ${ing}, true, ${session}, now(), ${userId}) returning id`;
  if (!row) throw new Error('no login');
  return row.id;
}

async function rowOf(sql: SQL, loginId: string): Promise<unknown> {
  const [row] = await sql`select * from bank_logins where id = ${loginId}`;
  return row;
}

async function holdingTransaction<T>(sql: SQL, hold: (holder: SQL) => Promise<unknown>, run: () => Promise<T>): Promise<T> {
  const holder = await sql.reserve();
  try {
    await holder`begin`;
    try {
      await hold(holder);
      return await run();
    } finally {
      await holder`rollback`;
    }
  } finally {
    holder.release();
  }
}

function within<T>(promise: Promise<T>, milliseconds: number): Promise<T | 'timedOut'> {
  return Promise.race([promise, Bun.sleep(milliseconds).then(() => 'timedOut' as const)]);
}

type VanishingWrite = (db: Database, key: CryptoKey, userId: string, loginId: string) => Promise<string>;

const vanishingWrites: readonly (readonly [string, VanishingWrite])[] = [
  ['a credential save', (db, key, _userId, loginId) => new PostgresBankCredentials(db, key).save(loginId, login, savedAt)],
  [
    'a login deletion',
    (db, key, userId, loginId) => new PostgresBankLogins(db, new PostgresBankCredentials(db, key)).remove(userId, loginId),
  ],
  ['Done', (db, _key, _userId, loginId) => new PostgresWebSignIn(db).confirm(loginId, savedAt)],
];

describe.skipIf(!databaseAvailable)('bank login locks', () => {
  test('two concurrent creates of one bank username for one user admit one while the user row is held', async () => {
    await withLogins(async ({ sql, logins }) => {
      const alice = await seedBareUser(sql, 'alice');
      let creates: Promise<{ readonly kind: string }>[] = [];
      try {
        await holdingTransaction(
          sql,
          (holder) => holder`select id from users where id = ${alice} for update`,
          async () => {
            creates = [
              logins.create(alice, { bankCode: ing, label: 'First', credentials: login, sync: defaultAutomaticSync }, savedAt),
              logins.create(alice, { bankCode: ing, label: 'Second', credentials: login, sync: defaultAutomaticSync }, savedAt),
            ];
            await waitingForLocks(sql, 2);
          },
        );
      } finally {
        await Promise.allSettled(creates);
      }
      expect((await Promise.all(creates)).map((result) => result.kind).sort()).toEqual(['created', 'loginDuplicate']);
      expect(await sql`select count(*)::int as n from bank_logins`).toEqual([{ n: 1 }]);
    });
  }, 15000);

  test('two concurrent saves of one bank username on two logins of a user admit one under a repeatable read default', async () => {
    await withLogins(async ({ sql, credentials }) => {
      const alice = await seedBareUser(sql, 'alice');
      const first = await seedLogin(sql, 'first', alice);
      const second = await seedLogin(sql, 'second', alice);
      let saves: Promise<string>[] = [];
      try {
        await holdingTransaction(
          sql,
          (holder) => holder`select id from users where id = ${alice} for update`,
          async () => {
            saves = [credentials.save(first, login, savedAt), credentials.save(second, login, savedAt)];
            await waitingForLocks(sql, 2);
          },
        );
      } finally {
        await Promise.allSettled(saves);
      }
      expect((await Promise.all(saves)).sort()).toEqual(['loginDuplicate', 'saved']);
    }, 'repeatable read');
  }, 15000);

  test('a credential save answers syncRunning at once while a run holds the login lock and row', async () => {
    await withLogins(async ({ sql, credentials }) => {
      const loginId = await seedLogin(sql, 'first');
      const before = await rowOf(sql, loginId);
      const result = await holdingTransaction(
        sql,
        async (holder) => {
          await holder`select pg_advisory_xact_lock(hashtextextended('finance-tracker-login:first', 0))`;
          await holder`select id from bank_logins where id = ${loginId} for update`;
        },
        () => within(credentials.save(loginId, login, savedAt), 2000),
      );
      expect(result).toBe('syncRunning');
      expect(await rowOf(sql, loginId)).toEqual(before);
    });
  }, 10000);

  test('Done never waits for the user row', async () => {
    await withLogins(async ({ db, sql }) => {
      const loginId = await seedLogin(sql, 'first', await seedBareUser(sql, 'alice'));
      const result = await holdingTransaction(
        sql,
        (holder) => holder`select id from users for update`,
        () => within(new PostgresWebSignIn(db).confirm(loginId, savedAt), 2000),
      );
      expect(result).toBe('confirmed');
    });
  }, 10000);

  test.each(vanishingWrites)('%s answers notFound when the login disappears before its lock is taken', async (_, write) => {
    await withLogins(async ({ db, sql, key }) => {
      const alice = await seedBareUser(sql, 'alice');
      const loginId = await seedLogin(sql, 'gone', alice);
      let lockQueries = 0;
      let deletions = 0;
      const hooked = withStatementHook(db, async (statement) => {
        if (!isLoginLockFor(statement, loginId)) return;
        lockQueries += 1;
        deletions += (await sql`delete from bank_logins where id = ${loginId} returning id`).length;
      });
      expect(await write(hooked, key, alice, loginId)).toBe('notFound');
      expect(lockQueries).toBe(1);
      expect(deletions).toBe(1);
      expect(await sql`select id from bank_logins`).toEqual([]);
    });
  });

  test('a credential save and a login deletion inside a transaction that is not read committed fail with stateWriteFailed and change nothing', async () => {
    await withLogins(async ({ db, sql, credentials }) => {
      const loginId = await seedLogin(sql, 'first');
      const before = await rowOf(sql, loginId);
      let refusal: unknown;
      try {
        await db.transaction((tx) => credentials.saveInTransaction(tx, loginId, login, savedAt), { isolationLevel: 'repeatable read' });
      } catch (error) {
        refusal = error;
      }
      expect(refusal).toBeInstanceOf(ValidationError);
      expect((refusal as ValidationError).reason).toBe('stateWriteFailed');
      expect(await rowOf(sql, loginId)).toEqual(before);
      expect(
        await db.transaction((tx) => credentials.saveInTransaction(tx, loginId, login, savedAt), { isolationLevel: 'read committed' }),
      ).toBe('saved');
      const held = await seedHeldData(sql, await seedBareUser(sql, 'alice'), 'alice-login');
      const deletion = db.transaction((tx) => deleteLoginsWithData(tx, [held.loginId]), { isolationLevel: 'repeatable read' });
      await expect(deletion).rejects.toMatchObject({ reason: 'stateWriteFailed' });
      expect(await rowCounts(sql)).toEqual(eachTable(1, { bank_logins: 2 }));
    });
  });

  test('deleting a login without a holder keeps every account that has an owner, detached', async () => {
    await withLogins(async ({ db, sql }) => {
      const alice = await seedBareUser(sql, 'alice');
      const owned = await seedHeldData(sql, alice, 'setup-login');
      const orphan = await seedHeldData(sql, alice, 'orphan-login');
      await sql`update accounts set login_id = ${owned.loginId} where id = ${orphan.accountId}`;
      await sql`delete from account_access where account_id = ${orphan.accountId}`;
      await sql`update bank_logins set user_id = null where id = ${owned.loginId}`;
      expect(await db.transaction((tx) => deleteLoginsWithData(tx, [owned.loginId]), { isolationLevel: 'read committed' })).toBe('done');
      expect(await sql`select id, login_id from accounts`).toEqual([{ id: owned.accountId, login_id: null }]);
      expect(await sql`select account_id, user_id, role from account_access`).toEqual([
        { account_id: owned.accountId, user_id: alice, role: 'owner' },
      ]);
    });
  });
});
