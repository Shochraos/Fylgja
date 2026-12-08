import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { ValidationError } from '../../src/banking/fints/checks';
import { fakeIng } from '../../src/banking/fints/fake-ing-bank';
import { sealText } from '../../src/crypto/sealed-text';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { credentialsAssociatedData, PostgresBankCredentials } from '../../src/storage/postgres-bank-credentials';
import { seedBareUser, withHeldLock } from '../fixtures/held-data';
import { newKey, withClient } from '../fixtures/postgres-store';
import { isLoginLockFor, withStatementHook } from '../fixtures/statement-hook';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const ing = '50010517';
const otherBank = '12030000';
const login = { username: fakeIng.userId, pin: fakeIng.pin };
const renamed = { username: `${fakeIng.userId}-renamed`, pin: fakeIng.pin };
const missingId = '00000000-0000-4000-8000-000000000000';
const savedAt = new Date('2026-03-01T09:00:00.000Z');
const session = new Uint8Array([1, 2, 3]);

interface LoginRow {
  readonly credentials_ciphertext: Uint8Array | null;
  readonly session_ciphertext: Uint8Array | null;
  readonly auth_halted: boolean;
}

interface Fixture {
  readonly db: Database;
  readonly sql: SQL;
  readonly key: CryptoKey;
  readonly store: PostgresBankCredentials;
}

async function withCredentials(run: (fixture: Fixture) => Promise<void>, defaultIsolation?: string): Promise<void> {
  await withTestDatabase(async (database) => {
    if (defaultIsolation !== undefined) {
      await withClient(database, (sql) =>
        sql.unsafe(`alter database ${database.name} set default_transaction_isolation = '${defaultIsolation}'`),
      );
    }
    const db = openDatabase(database);
    try {
      const key = await newKey();
      await withClient(database, (sql) => run({ db, sql, key, store: new PostgresBankCredentials(db, key) }));
    } finally {
      await closeDatabase(db);
    }
  });
}

async function seedLogin(
  sql: SQL,
  input: { readonly loginKey: string; readonly userId?: string | null; readonly bankCode?: string; readonly halted?: boolean },
): Promise<string> {
  const { loginKey, userId = null, bankCode = ing, halted = false } = input;
  const [row]: { id: string }[] = await sql`
    insert into bank_logins (login_key, bank_code, auth_halted, session_ciphertext, updated_at, user_id)
    values (${loginKey}, ${bankCode}, ${halted}, ${session}, now(), ${userId}) returning id`;
  if (!row) throw new Error('no login');
  return row.id;
}

async function rowOf(sql: SQL, loginId: string): Promise<LoginRow> {
  const [row]: LoginRow[] = await sql`
    select credentials_ciphertext, session_ciphertext, auth_halted from bank_logins where id = ${loginId}`;
  if (!row) throw new Error('no login');
  return row;
}

async function setCiphertext(sql: SQL, loginId: string, ciphertext: Uint8Array | null): Promise<void> {
  await sql`update bank_logins set credentials_ciphertext = ${ciphertext} where id = ${loginId}`;
}

async function withHeldTransaction(sql: SQL, statements: (connection: SQL) => Promise<void>, run: () => Promise<void>): Promise<void> {
  const connection = await sql.reserve();
  try {
    await connection`begin`;
    try {
      await statements(connection);
      await run();
    } finally {
      await connection`rollback`;
    }
  } finally {
    connection.release();
  }
}

async function waitForLockWaiters(sql: SQL, count: number): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const [row]: { n: number }[] = await sql`
      select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
    if ((row?.n ?? 0) >= count) return;
    await Bun.sleep(20);
  }
  throw new Error('lock waiters missing');
}

function within<T>(promise: Promise<T>, milliseconds: number): Promise<T | 'timedOut'> {
  return Promise.race([promise, Bun.sleep(milliseconds).then(() => 'timedOut' as const)]);
}

describe.skipIf(!databaseAvailable)('postgres bank credentials', () => {
  test('open what was saved and report it as stored', async () => {
    await withCredentials(async ({ sql, store }) => {
      const loginId = await seedLogin(sql, { loginKey: 'first', userId: await seedBareUser(sql, 'alice') });
      expect(await store.save(loginId, login, savedAt)).toBe('saved');
      expect(await store.open(loginId)).toEqual({ kind: 'opened', credentials: login });
      expect(await store.state(loginId)).toBe('stored');
    });
  });

  test('report a login without credentials as missing', async () => {
    await withCredentials(async ({ sql, store }) => {
      const loginId = await seedLogin(sql, { loginKey: 'first' });
      expect(await store.open(loginId)).toEqual({ kind: 'missing' });
      expect(await store.state(loginId)).toBe('missing');
      expect(await store.open(missingId)).toEqual({ kind: 'missing' });
      expect(await store.state(missingId)).toBe('missing');
    });
  });

  test('never store the username or the PIN in readable form', async () => {
    await withCredentials(async ({ sql, store }) => {
      const loginId = await seedLogin(sql, { loginKey: 'first' });
      await store.save(loginId, login, savedAt);
      const stored = Buffer.from((await rowOf(sql, loginId)).credentials_ciphertext ?? new Uint8Array());
      expect(stored.length).toBeGreaterThan(0);
      for (const encoding of ['latin1', 'utf8', 'hex', 'base64'] as const) {
        const text = stored.toString(encoding);
        expect(text).not.toContain(fakeIng.pin);
        expect(text).not.toContain(fakeIng.userId);
      }
    });
  });

  test('refuse a ciphertext copied onto another login', async () => {
    await withCredentials(async ({ sql, store }) => {
      const first = await seedLogin(sql, { loginKey: 'first' });
      const second = await seedLogin(sql, { loginKey: 'second' });
      await store.save(first, login, savedAt);
      await setCiphertext(sql, second, (await rowOf(sql, first)).credentials_ciphertext);
      expect(await store.open(second)).toEqual({ kind: 'unreadable' });
      expect(await store.state(second)).toBe('unreadable');
    });
  });

  test('refuse a ciphertext sealed with another key', async () => {
    await withCredentials(async ({ db, sql, store }) => {
      const loginId = await seedLogin(sql, { loginKey: 'first' });
      await store.save(loginId, login, savedAt);
      const rotated = new PostgresBankCredentials(db, await newKey());
      expect(await rotated.open(loginId)).toEqual({ kind: 'unreadable' });
      expect(await rotated.state(loginId)).toBe('unreadable');
    });
  });

  test.each([
    ['an object', JSON.stringify(login)],
    ['one element', JSON.stringify([fakeIng.userId])],
    ['three elements', JSON.stringify([fakeIng.userId, fakeIng.pin, fakeIng.pin])],
    ['a numeric PIN', JSON.stringify([fakeIng.userId, 1234])],
    ['a blank username', JSON.stringify([' ', fakeIng.pin])],
    ['text that is not JSON', 'not json'],
  ])('refuse sealed %s', async (_name, text) => {
    await withCredentials(async ({ sql, key, store }) => {
      const loginId = await seedLogin(sql, { loginKey: 'first' });
      await setCiphertext(sql, loginId, await sealText(key, credentialsAssociatedData(loginId), text));
      expect(await store.open(loginId)).toEqual({ kind: 'unreadable' });
      expect(await store.state(loginId)).toBe('unreadable');
    });
  });

  test('clear the authentication halt when saving', async () => {
    await withCredentials(async ({ sql, store }) => {
      const loginId = await seedLogin(sql, { loginKey: 'first', halted: true });
      expect(await store.save(loginId, login, savedAt)).toBe('saved');
      expect((await rowOf(sql, loginId)).auth_halted).toBe(false);
    });
  });

  test('record the save time as the web sign-in confirmation', async () => {
    await withCredentials(async ({ sql, store }) => {
      const loginId = await seedLogin(sql, { loginKey: 'first', halted: true });
      await sql`update bank_logins set updated_at = '2026-01-01T00:00:00Z' where id = ${loginId}`;
      expect(await store.save(loginId, login, savedAt)).toBe('saved');
      expect(
        await sql`
        select web_sign_in_confirmed_at as confirmed, updated_at as updated from bank_logins where id = ${loginId}`,
      ).toEqual([{ confirmed: savedAt, updated: savedAt }]);
    });
  });

  test('leave the web sign-in confirmation unchanged when a save is refused', async () => {
    await withCredentials(async ({ sql, store }) => {
      const loginId = await seedLogin(sql, { loginKey: 'first' });
      await withHeldLock(sql, 'finance-tracker-login:first', async () => {
        expect(await store.save(loginId, login, savedAt)).toBe('syncRunning');
      });
      expect(await sql`select web_sign_in_confirmed_at from bank_logins where id = ${loginId}`).toEqual([
        { web_sign_in_confirmed_at: null },
      ]);
    });
  });

  test('keep the session for the same username and drop it for another', async () => {
    await withCredentials(async ({ sql, store }) => {
      const loginId = await seedLogin(sql, { loginKey: 'first' });
      await store.save(loginId, login, savedAt);
      await sql`update bank_logins set session_ciphertext = ${session} where id = ${loginId}`;
      expect(await store.save(loginId, { ...login, pin: `${fakeIng.pin}-new` }, savedAt)).toBe('saved');
      expect((await rowOf(sql, loginId)).session_ciphertext).toEqual(Buffer.from(session));
      expect(await store.open(loginId)).toEqual({ kind: 'opened', credentials: { ...login, pin: `${fakeIng.pin}-new` } });
      expect(await store.save(loginId, renamed, savedAt)).toBe('saved');
      expect((await rowOf(sql, loginId)).session_ciphertext).toBeNull();
    });
  });

  test('drop the session when no old credentials open', async () => {
    await withCredentials(async ({ db, sql, store }) => {
      const fresh = await seedLogin(sql, { loginKey: 'fresh' });
      expect(await store.save(fresh, login, savedAt)).toBe('saved');
      expect((await rowOf(sql, fresh)).session_ciphertext).toBeNull();
      const rotated = await seedLogin(sql, { loginKey: 'rotated' });
      await new PostgresBankCredentials(db, await newKey()).save(rotated, login, savedAt);
      await sql`update bank_logins set session_ciphertext = ${session} where id = ${rotated}`;
      expect(await store.save(rotated, login, savedAt)).toBe('saved');
      expect((await rowOf(sql, rotated)).session_ciphertext).toBeNull();
      expect(await store.state(rotated)).toBe('stored');
    });
  });

  test('refuse the same username on another login of the same user and bank', async () => {
    await withCredentials(async ({ sql, store }) => {
      const alice = await seedBareUser(sql, 'alice');
      const first = await seedLogin(sql, { loginKey: 'first', userId: alice });
      const second = await seedLogin(sql, { loginKey: 'second', userId: alice, halted: true });
      await store.save(first, login, savedAt);
      expect(await store.save(second, login, savedAt)).toBe('loginDuplicate');
      expect(await rowOf(sql, second)).toEqual({
        credentials_ciphertext: null,
        session_ciphertext: Buffer.from(session),
        auth_halted: true,
      });
      expect(await store.save(second, renamed, savedAt)).toBe('saved');
      expect(await store.save(first, login, savedAt)).toBe('saved');
    });
  });

  test('accept the same username for another user, another bank or an unheld login', async () => {
    await withCredentials(async ({ sql, store }) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      const first = await seedLogin(sql, { loginKey: 'first', userId: alice });
      await store.save(first, login, savedAt);
      expect(await store.save(await seedLogin(sql, { loginKey: 'bob', userId: bob }), login, savedAt)).toBe('saved');
      expect(await store.save(await seedLogin(sql, { loginKey: 'other-bank', userId: alice, bankCode: otherBank }), login, savedAt)).toBe(
        'saved',
      );
      expect(await store.save(await seedLogin(sql, { loginKey: 'unheld-a' }), login, savedAt)).toBe('saved');
      expect(await store.save(await seedLogin(sql, { loginKey: 'unheld-b' }), login, savedAt)).toBe('saved');
    });
  });

  test('skip another login whose credentials do not open', async () => {
    await withCredentials(async ({ db, sql, store }) => {
      const alice = await seedBareUser(sql, 'alice');
      const first = await seedLogin(sql, { loginKey: 'first', userId: alice });
      await new PostgresBankCredentials(db, await newKey()).save(first, login, savedAt);
      expect(await store.save(await seedLogin(sql, { loginKey: 'second', userId: alice }), login, savedAt)).toBe('saved');
    });
  });

  test('refuse to save while a run holds the login', async () => {
    await withCredentials(async ({ sql, store }) => {
      const loginId = await seedLogin(sql, { loginKey: 'first', halted: true });
      await withHeldLock(sql, 'finance-tracker-login:first', async () => {
        expect(await store.save(loginId, login, savedAt)).toBe('syncRunning');
      });
      expect(await rowOf(sql, loginId)).toEqual({
        credentials_ciphertext: null,
        session_ciphertext: Buffer.from(session),
        auth_halted: true,
      });
      expect(await store.save(loginId, login, savedAt)).toBe('saved');
    });
  });

  test('answer notFound for a login that does not exist', async () => {
    await withCredentials(async ({ store }) => {
      expect(await store.save(missingId, login, savedAt)).toBe('notFound');
    });
  });

  test('answer notFound when the login disappears before its lock is taken', async () => {
    await withCredentials(async ({ db, sql, key }) => {
      const loginId = await seedLogin(sql, { loginKey: 'gone', userId: await seedBareUser(sql, 'alice') });
      let lockQueries = 0;
      let deletions = 0;
      const hooked = new PostgresBankCredentials(
        withStatementHook(db, async (statement) => {
          if (!isLoginLockFor(statement, loginId)) return;
          lockQueries += 1;
          const deleted = await sql`delete from bank_logins where id = ${loginId} returning id`;
          deletions += deleted.length;
        }),
        key,
      );
      expect(await hooked.save(loginId, login, savedAt)).toBe('notFound');
      expect(lockQueries).toBe(1);
      expect(deletions).toBe(1);
      expect(await sql`select id from bank_logins`).toEqual([]);
    });
  });

  test('refuse to save inside a transaction that is not read committed', async () => {
    await withCredentials(async ({ db, sql, store }) => {
      const loginId = await seedLogin(sql, { loginKey: 'first', halted: true });
      let refusal: unknown;
      try {
        await db.transaction((tx) => store.saveInTransaction(tx, loginId, login, savedAt), { isolationLevel: 'repeatable read' });
      } catch (error) {
        refusal = error;
      }
      expect(refusal).toBeInstanceOf(ValidationError);
      expect((refusal as ValidationError).reason).toBe('stateWriteFailed');
      expect(await rowOf(sql, loginId)).toEqual({
        credentials_ciphertext: null,
        session_ciphertext: Buffer.from(session),
        auth_halted: true,
      });
      expect(await db.transaction((tx) => store.saveInTransaction(tx, loginId, login, savedAt), { isolationLevel: 'read committed' })).toBe(
        'saved',
      );
    });
  });

  test('accept only the stored form of a login id', async () => {
    await withCredentials(async ({ sql, store }) => {
      const loginId = await seedLogin(sql, { loginKey: 'first' });
      for (const variant of [loginId.toUpperCase(), `{${loginId}}`, loginId.replaceAll('-', '')]) {
        expect(await store.save(variant, login, savedAt)).toBe('notFound');
        expect(await store.open(variant)).toEqual({ kind: 'missing' });
        expect(await store.state(variant)).toBe('missing');
      }
      expect((await rowOf(sql, loginId)).credentials_ciphertext).toBeNull();
      expect(await store.save(loginId, login, savedAt)).toBe('saved');
      const [row]: { id: string }[] = await sql`select id::text as id from bank_logins where login_key = 'first'`;
      expect(await store.open(row?.id ?? '')).toEqual({ kind: 'opened', credentials: login });
      expect(await store.open(loginId.toUpperCase())).toEqual({ kind: 'missing' });
    });
  });

  test('answer missing or notFound for an id that is not a UUID', async () => {
    await withCredentials(async ({ store }) => {
      for (const id of ['', 'not-a-uuid', `${missingId}x`]) {
        expect(await store.open(id)).toEqual({ kind: 'missing' });
        expect(await store.state(id)).toBe('missing');
        expect(await store.save(id, login, savedAt)).toBe('notFound');
      }
    });
  });

  test('answer syncRunning at once while a run holds the lock and the login row', async () => {
    await withCredentials(async ({ sql, store }) => {
      const loginId = await seedLogin(sql, { loginKey: 'first', halted: true });
      await withHeldTransaction(
        sql,
        async (connection) => {
          await connection`select pg_advisory_xact_lock(hashtextextended('finance-tracker-login:first', 0))`;
          await connection`select id from bank_logins where id = ${loginId} for update`;
        },
        async () => {
          expect(await within(store.save(loginId, login, savedAt), 2000)).toBe('syncRunning');
        },
      );
      expect(await rowOf(sql, loginId)).toEqual({
        credentials_ciphertext: null,
        session_ciphertext: Buffer.from(session),
        auth_halted: true,
      });
    });
  }, 10000);

  test('refuse one of two concurrent saves of the same username under a repeatable read default', async () => {
    await withCredentials(async ({ sql, store }) => {
      const alice = await seedBareUser(sql, 'alice');
      const first = await seedLogin(sql, { loginKey: 'first', userId: alice });
      const second = await seedLogin(sql, { loginKey: 'second', userId: alice });
      let saves: Promise<string>[] = [];
      try {
        await withHeldTransaction(
          sql,
          async (connection) => {
            await connection`select id from users where id = ${alice} for update`;
          },
          async () => {
            saves = [store.save(first, login, savedAt), store.save(second, login, savedAt)];
            await waitForLockWaiters(sql, 2);
          },
        );
      } catch (error) {
        await Promise.allSettled(saves);
        throw error;
      }
      expect((await Promise.all(saves)).sort()).toEqual(['loginDuplicate', 'saved']);
    }, 'repeatable read');
  }, 15000);
});
