import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { prepareLoginHolder } from '../../src/storage/postgres-login-holder';
import { rejectionOf, withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const login = { loginKey: '50010517', bankCode: '50010517' } as const;
const holderLog = `create table test_holder_log (user_id uuid not null);
  create function test_log_holder() returns trigger language plpgsql as $$
  begin insert into test_holder_log values (new.user_id); return new; end $$;
  create trigger test_log_holder after update of user_id on bank_logins for each row execute function test_log_holder();`;

async function seedUser(sql: SQL, username: string, disabled = false): Promise<string> {
  const disabledAt = disabled ? new Date() : null;
  const [row]: { id: string }[] = await sql`
    insert into users (username, display_name, disabled_at, created_at, updated_at)
    values (${username}, ${username}, ${disabledAt}, now(), now()) returning id`;
  if (!row) throw new Error('no user');
  return row.id;
}

function logins(sql: SQL) {
  return sql`select login_key, bank_code, user_id from bank_logins`;
}

function heldBy(userId: string | null) {
  return [{ login_key: login.loginKey, bank_code: login.bankCode, user_id: userId }];
}

async function withHolderDatabase(run: (db: Database, sql: SQL) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      await withClient(database, (sql) => run(db, sql));
    } finally {
      await closeDatabase(db);
    }
  });
}

describe.skipIf(!databaseAvailable)('live check login holder', () => {
  test('without users the login is created without a holder, and an owner name is refused as unknown', async () => {
    await withHolderDatabase(async (db, sql) => {
      expect(await prepareLoginHolder(db, login, 'admin')).toBe('ownerUnknown');
      expect(await logins(sql)).toEqual([]);
      expect(await prepareLoginHolder(db, login, undefined)).toBe('ready');
      expect(await logins(sql)).toEqual(heldBy(null));
    });
  });

  test('with users the owner is required, must be an enabled user, is matched case-insensitively and never moves once set', async () => {
    await withHolderDatabase(async (db, sql) => {
      await seedUser(sql, 'admin');
      await seedUser(sql, 'gone', true);
      expect(await prepareLoginHolder(db, login, undefined)).toBe('loginUnowned');
      expect(await prepareLoginHolder(db, login, 'gone')).toBe('ownerUnknown');
      expect(await prepareLoginHolder(db, login, 'missing')).toBe('ownerUnknown');
      expect(await logins(sql)).toEqual([]);
      const holder = await seedUser(sql, 'holder');
      expect(await prepareLoginHolder(db, login, 'HoLdEr')).toBe('ready');
      expect(await logins(sql)).toEqual(heldBy(holder));
      for (const owner of ['admin', 'missing', undefined]) expect(await prepareLoginHolder(db, login, owner)).toBe('ready');
      expect(await logins(sql)).toEqual(heldBy(holder));
    });
  });

  test('an existing login without a holder gets one only from an owner name, and a login of another bank code is refused', async () => {
    await withHolderDatabase(async (db, sql) => {
      expect(await prepareLoginHolder(db, login, undefined)).toBe('ready');
      const holder = await seedUser(sql, 'holder');
      expect(await prepareLoginHolder(db, login, undefined)).toBe('loginUnowned');
      expect(await prepareLoginHolder(db, login, 'holder')).toBe('ready');
      expect(await logins(sql)).toEqual(heldBy(holder));
      await sql`update bank_logins set bank_code = '12345678', user_id = null`;
      expect(await rejectionOf(prepareLoginHolder(db, login, 'holder').then(() => undefined))).toMatchObject({
        reason: 'accountKeyMismatch',
      });
      expect(await logins(sql)).toEqual([{ login_key: login.loginKey, bank_code: '12345678', user_id: null }]);
    });
  });

  test('concurrent calls on an existing login without holder set it exactly once', async () => {
    await withHolderDatabase(async (db, sql) => {
      expect(await prepareLoginHolder(db, login, undefined)).toBe('ready');
      const ids = [await seedUser(sql, 'first'), await seedUser(sql, 'second')];
      await sql.unsafe(holderLog);
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, index) => prepareLoginHolder(db, login, index % 2 === 0 ? 'first' : 'second')),
      );
      expect(results).toEqual(Array.from({ length: 10 }, () => 'ready'));
      const rows: { user_id: string }[] = await sql`select user_id from bank_logins`;
      const [row] = rows;
      expect(rows.length).toBe(1);
      expect(row !== undefined && ids.includes(row.user_id)).toBe(true);
      expect(await sql`select user_id from test_holder_log`).toEqual([{ user_id: row?.user_id }]);
    });
  });
});
