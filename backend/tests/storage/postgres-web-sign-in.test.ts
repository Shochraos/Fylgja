import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresWebSignIn } from '../../src/storage/postgres-web-sign-in';
import { seedBareUser, withHeldLock } from '../fixtures/held-data';
import { withClient } from '../fixtures/postgres-store';
import { isLoginLockFor, withStatementHook } from '../fixtures/statement-hook';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const ing = '50010517';
const missingId = '00000000-0000-4000-8000-000000000000';
const credentials = new Uint8Array([4, 5, 6]);
const session = new Uint8Array([1, 2, 3]);
const earlier = new Date('2026-01-01T00:00:00.000Z');
const approvalNeeded = new Date('2026-02-01T06:00:00.000Z');
const confirmedAt = new Date('2026-03-01T12:00:00.000Z');

interface Fixture {
  readonly db: Database;
  readonly sql: SQL;
  readonly store: PostgresWebSignIn;
}

async function withWebSignIn(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      await withClient(database, (sql) => run({ db, sql, store: new PostgresWebSignIn(db) }));
    } finally {
      await closeDatabase(db);
    }
  });
}

async function seedHaltedLogin(sql: SQL, loginKey: string): Promise<string> {
  const userId = await seedBareUser(sql, `user-${loginKey}`);
  const [row]: { id: string }[] = await sql`
    insert into bank_logins (login_key, bank_code, auth_halted, session_ciphertext, credentials_ciphertext, approval_needed_at,
      updated_at, user_id, label)
    values (${loginKey}, ${ing}, true, ${session}, ${credentials}, ${approvalNeeded}, ${earlier}, ${userId}, 'Giro') returning id`;
  if (!row) throw new Error('no login');
  return row.id;
}

async function loginRow(sql: SQL, loginId: string): Promise<Record<string, unknown>> {
  const [row]: Record<string, unknown>[] = await sql`select * from bank_logins where id = ${loginId}`;
  if (!row) throw new Error('no login');
  return row;
}

function within<T>(promise: Promise<T>, milliseconds: number): Promise<T | 'timedOut'> {
  return Promise.race([promise, Bun.sleep(milliseconds).then(() => 'timedOut' as const)]);
}

describe.skipIf(!databaseAvailable)('postgres web sign-in confirmation', () => {
  test('confirm a halted login: lift the halt and set the time, keep credentials, session and approval need', async () => {
    await withWebSignIn(async ({ sql, store }) => {
      const loginId = await seedHaltedLogin(sql, 'first');
      const before = await loginRow(sql, loginId);
      expect(await store.confirm(loginId, confirmedAt)).toBe('confirmed');
      const after = await loginRow(sql, loginId);
      expect(after).toEqual({
        ...before,
        web_sign_in_confirmed_at: confirmedAt,
        auth_halted: false,
        updated_at: confirmedAt,
      });
      expect(after.credentials_ciphertext).toEqual(Buffer.from(credentials));
      expect(after.session_ciphertext).toEqual(Buffer.from(session));
      expect(after.approval_needed_at).toEqual(approvalNeeded);
    });
  });

  test('change no other login', async () => {
    await withWebSignIn(async ({ sql, store }) => {
      const first = await seedHaltedLogin(sql, 'first');
      const second = await seedHaltedLogin(sql, 'second');
      const untouched = await loginRow(sql, second);
      expect(await store.confirm(first, confirmedAt)).toBe('confirmed');
      expect(await loginRow(sql, second)).toEqual(untouched);
    });
  });

  test('answer syncRunning and change nothing while another connection holds the login lock', async () => {
    await withWebSignIn(async ({ sql, store }) => {
      const loginId = await seedHaltedLogin(sql, 'first');
      const before = await loginRow(sql, loginId);
      await withHeldLock(sql, 'finance-tracker-login:first', async () => {
        expect(await store.confirm(loginId, confirmedAt)).toBe('syncRunning');
      });
      expect(await loginRow(sql, loginId)).toEqual(before);
      expect(await store.confirm(loginId, confirmedAt)).toBe('confirmed');
    });
  });

  test('answer notFound for a missing, deleted or not stored login id', async () => {
    await withWebSignIn(async ({ sql, store }) => {
      const loginId = await seedHaltedLogin(sql, 'first');
      const deleted = await seedHaltedLogin(sql, 'deleted');
      await sql`delete from bank_logins where id = ${deleted}`;
      const before = await loginRow(sql, loginId);
      for (const id of [missingId, deleted, '', 'not-a-uuid', loginId.toUpperCase(), `{${loginId}}`, loginId.replaceAll('-', '')]) {
        expect(await store.confirm(id, confirmedAt)).toBe('notFound');
      }
      expect(await loginRow(sql, loginId)).toEqual(before);
    });
  });

  test('answer notFound when the login disappears before its lock is taken', async () => {
    await withWebSignIn(async ({ db, sql }) => {
      const loginId = await seedHaltedLogin(sql, 'gone');
      let lockQueries = 0;
      const hooked = new PostgresWebSignIn(
        withStatementHook(db, async (statement) => {
          if (!isLoginLockFor(statement, loginId)) return;
          lockQueries += 1;
          await sql`delete from bank_logins where id = ${loginId}`;
        }),
      );
      expect(await hooked.confirm(loginId, confirmedAt)).toBe('notFound');
      expect(lockQueries).toBe(1);
      expect(await sql`select id from bank_logins`).toEqual([]);
    });
  });

  test('never wait for the user row', async () => {
    await withWebSignIn(async ({ sql, store }) => {
      const loginId = await seedHaltedLogin(sql, 'first');
      const connection = await sql.reserve();
      try {
        await connection`begin`;
        try {
          await connection`select id from users for update`;
          expect(await within(store.confirm(loginId, confirmedAt), 2000)).toBe('confirmed');
        } finally {
          await connection`rollback`;
        }
      } finally {
        connection.release();
      }
    });
  }, 10000);
});
