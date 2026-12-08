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

describe.skipIf(!databaseAvailable)('prepareLoginHolder', () => {
  test('ready on a fresh database without users and creates the login without holder', async () => {
    await withHolderDatabase(async (db, sql) => {
      expect(await prepareLoginHolder(db, login, undefined)).toBe('ready');
      expect(await logins(sql)).toEqual([{ login_key: login.loginKey, bank_code: login.bankCode, user_id: null }]);
    });
  });

  test('ownerUnknown when no user exists but --owner is given', async () => {
    await withHolderDatabase(async (db, sql) => {
      expect(await prepareLoginHolder(db, login, 'admin')).toBe('ownerUnknown');
      expect(await logins(sql)).toEqual([]);
    });
  });

  test('loginUnowned when users exist and no owner is given, and creates no login', async () => {
    await withHolderDatabase(async (db, sql) => {
      await seedUser(sql, 'admin');
      expect(await prepareLoginHolder(db, login, undefined)).toBe('loginUnowned');
      expect(await logins(sql)).toEqual([]);
    });
  });

  test('refuses a login row with another bank code and sets no holder', async () => {
    await withHolderDatabase(async (db, sql) => {
      await seedUser(sql, 'holder');
      await sql`insert into bank_logins (login_key, bank_code, updated_at) values (${login.loginKey}, '12345678', now())`;
      expect(await rejectionOf(prepareLoginHolder(db, login, 'holder').then(() => undefined))).toMatchObject({
        reason: 'accountKeyMismatch',
      });
      expect(await logins(sql)).toEqual([{ login_key: login.loginKey, bank_code: '12345678', user_id: null }]);
    });
  });

  test('sets the holder from --owner', async () => {
    await withHolderDatabase(async (db, sql) => {
      await seedUser(sql, 'admin');
      const holder = await seedUser(sql, 'holder');
      expect(await prepareLoginHolder(db, login, 'holder')).toBe('ready');
      expect(await logins(sql)).toEqual([{ login_key: login.loginKey, bank_code: login.bankCode, user_id: holder }]);
    });
  });

  test('sets the holder of an existing login without holder', async () => {
    await withHolderDatabase(async (db, sql) => {
      expect(await prepareLoginHolder(db, login, undefined)).toBe('ready');
      const holder = await seedUser(sql, 'holder');
      expect(await prepareLoginHolder(db, login, undefined)).toBe('loginUnowned');
      expect(await prepareLoginHolder(db, login, 'holder')).toBe('ready');
      expect(await logins(sql)).toEqual([{ login_key: login.loginKey, bank_code: login.bankCode, user_id: holder }]);
    });
  });

  test('ignores --owner once the login has a holder and never moves it', async () => {
    await withHolderDatabase(async (db, sql) => {
      const holder = await seedUser(sql, 'holder');
      await seedUser(sql, 'other');
      expect(await prepareLoginHolder(db, login, 'holder')).toBe('ready');
      expect(await prepareLoginHolder(db, login, 'other')).toBe('ready');
      expect(await prepareLoginHolder(db, login, 'missing')).toBe('ready');
      expect(await prepareLoginHolder(db, login, undefined)).toBe('ready');
      expect(await logins(sql)).toEqual([{ login_key: login.loginKey, bank_code: login.bankCode, user_id: holder }]);
    });
  });

  test('ownerUnknown for a disabled or missing user', async () => {
    await withHolderDatabase(async (db, sql) => {
      await seedUser(sql, 'admin');
      await seedUser(sql, 'gone', true);
      expect(await prepareLoginHolder(db, login, 'gone')).toBe('ownerUnknown');
      expect(await prepareLoginHolder(db, login, 'missing')).toBe('ownerUnknown');
      expect(await logins(sql)).toEqual([]);
    });
  });

  test('lower-cases the owner', async () => {
    await withHolderDatabase(async (db, sql) => {
      const holder = await seedUser(sql, 'holder');
      expect(await prepareLoginHolder(db, login, 'HoLdEr')).toBe('ready');
      expect(await logins(sql)).toEqual([{ login_key: login.loginKey, bank_code: login.bankCode, user_id: holder }]);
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
