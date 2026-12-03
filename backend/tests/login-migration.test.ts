import { describe, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SQL } from 'bun';
import { migrate } from 'drizzle-orm/bun-sql/migrator';
import { stateDigest } from '../src/banking/state-values';
import { closeDatabase, openDatabase } from '../src/storage/database';
import { migrateDatabase } from '../src/storage/migrate';
import { PostgresAccountStore } from '../src/storage/postgres-account-store';
import { parseSessionKey } from '../src/storage/session-cipher';
import { databaseAvailable, testDatabaseServerUrl } from './fixtures/test-database';

const loginKey = '50010517';
const account = { accountKey: 'migrated-account', bankCode: loginKey, iban: 'DE02500105170000000000', currency: 'EUR' };
const second = { accountKey: 'migrated-second', bankCode: loginKey, iban: 'DE89370400440532013000', currency: 'EUR' };
const window = { from: '2026-01-01', to: '2026-01-31' } as const;
const migrations = fileURLToPath(new URL('../drizzle', import.meta.url));

function firstMigrationFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), 'ft-migrations-'));
  const journal = JSON.parse(readFileSync(join(migrations, 'meta', '_journal.json'), 'utf8')) as { entries: { tag: string }[] };
  const [first] = journal.entries;
  if (!first) throw new Error('no first migration');
  mkdirSync(join(folder, 'meta'));
  writeFileSync(join(folder, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries: [first] }));
  copyFileSync(join(migrations, `${first.tag}.sql`), join(folder, `${first.tag}.sql`));
  return folder;
}

async function withDatabaseAtFirstMigration(run: (url: string) => Promise<void>): Promise<void> {
  const server = testDatabaseServerUrl();
  const name = `ft_test_${randomBytes(8).toString('hex')}`;
  const admin = new SQL(server);
  const folder = firstMigrationFolder();
  try {
    await admin.unsafe(`create database ${name}`);
    const url = new URL(server);
    url.pathname = `/${name}`;
    const db = openDatabase(url.toString());
    try {
      await migrate(db, { migrationsFolder: folder });
    } finally {
      await closeDatabase(db);
    }
    await run(url.toString());
  } finally {
    await admin.unsafe(`drop database if exists ${name} with (force)`);
    await admin.close();
    rmSync(folder, { recursive: true, force: true });
  }
}

async function withClient<R>(url: string, run: (sql: SQL) => Promise<R>): Promise<R> {
  const sql = new SQL(url);
  try {
    return await run(sql);
  } finally {
    await sql.close();
  }
}

async function insertAccount(sql: SQL, profile: typeof account): Promise<string> {
  const [row]: { id: string }[] = await sql`
    insert into accounts (account_key, bank_code, iban, currency, created_at)
    values (${profile.accountKey}, ${profile.bankCode}, ${profile.iban}, ${profile.currency}, now()) returning id`;
  if (!row) throw new Error('no account');
  return row.id;
}

async function seedVersionZero(sql: SQL, halted: boolean): Promise<void> {
  const accountId = await insertAccount(sql, account);
  await insertAccount(sql, second);
  const [run]: { id: string }[] = await sql`
    insert into sync_runs (account_id, started_at, finished_at, window_from, window_to, result, added)
    values (${accountId}, now(), now(), ${window.from}, ${window.to}, 'complete', 2) returning id`;
  if (!run) throw new Error('no run');
  for (const [occurrence, date] of [
    [1, '2026-01-05'],
    [1, '2026-01-11'],
  ] as const) {
    const matchKey = stateDigest(['booking', date]);
    await sql`
      insert into bookings (id, account_id, booking_date, value_date, amount_minor, currency, entry_status, description, match_key,
        occurrence, text_digest, reference_digest, first_seen_run, last_seen_run, first_seen_at)
      values (${stateDigest(['booking-id', matchKey])}, ${accountId}, ${date}, ${date}, 9007199254740993, 'EUR', 'booked',
        'migrated booking', ${matchKey}, ${occurrence}, ${stateDigest(['text', date])}, null, ${run.id}, ${run.id}, now())`;
  }
  await sql`
    insert into balance_snapshots (account_id, kind, amount_minor, currency, observed_at, sync_run_id)
    values (${accountId}, 'booked', 9007199254740993, 'EUR', '2026-01-31T12:00:00Z', ${run.id})`;
  await sql`
    insert into sync_state (account_id, auth_halted, session_ciphertext, window_from, window_to, through, updated_at)
    values (${accountId}, ${halted}, ${Buffer.from([1, 2, 3, 4])}, ${window.from}, ${window.to}, ${window.to}, now())`;
  await sql`
    insert into sync_runs (account_id, started_at, window_from, window_to)
    values (${accountId}, now(), ${window.from}, ${window.to})`;
}

function kept(sql: SQL) {
  return Promise.all([
    sql`select * from bookings order by id`,
    sql`select * from balance_snapshots order by id`,
    sql`select account_id, window_from::text, window_to::text, through::text from sync_state`,
    sql`select * from sync_runs order by id`,
  ]);
}

async function migrateFully(url: string): Promise<void> {
  const db = openDatabase(url);
  try {
    await migrateDatabase(db);
  } finally {
    await closeDatabase(db);
  }
}

async function newKey(): Promise<CryptoKey> {
  const key = await parseSessionKey(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'));
  if (!key) throw new Error('no key');
  return key;
}

describe.skipIf(!databaseAvailable)('the bank login migration', () => {
  test('moves the halt to one login row per bank code, drops the session and keeps bookings, checkpoint and the unfinished run', async () => {
    await withDatabaseAtFirstMigration(async (url) => {
      const before = await withClient(url, async (sql) => {
        await seedVersionZero(sql, true);
        return kept(sql);
      });
      await migrateFully(url);
      await withClient(url, async (sql) => {
        expect(await sql`select login_key, bank_code, auth_halted, session_ciphertext from bank_logins`).toEqual([
          { login_key: loginKey, bank_code: loginKey, auth_halted: true, session_ciphertext: null },
        ]);
        expect(await sql`select a.account_key from accounts a join bank_logins l on l.id = a.login_id order by a.account_key`).toEqual([
          { account_key: account.accountKey },
          { account_key: second.accountKey },
        ]);
        expect(
          await sql`select column_name from information_schema.columns
            where table_schema = 'public' and table_name = 'sync_state' order by column_name`,
        ).toEqual([
          { column_name: 'account_id' },
          { column_name: 'through' },
          { column_name: 'updated_at' },
          { column_name: 'window_from' },
          { column_name: 'window_to' },
        ]);
        expect(
          await sql`select is_nullable from information_schema.columns
            where table_schema = 'public' and table_name = 'accounts' and column_name = 'login_id'`,
        ).toEqual([{ is_nullable: 'NO' }]);
        await expect(
          sql`insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
            values ('orphan', ${loginKey}, ${account.iban}, 'EUR', now(), gen_random_uuid())`,
        ).rejects.toThrow(/accounts_login_id_bank_logins_id_fk/);
        expect(await kept(sql)).toEqual(before);
      });
      const db = openDatabase(url);
      try {
        const store = new PostgresAccountStore(db, await newKey(), [account, second]);
        expect(await store.withAccount(account.accountKey, window, async () => 'ran')).toEqual({
          kind: 'recoveryRequired',
          reason: 'interruptedRun',
        });
        expect(await store.withLogin(loginKey, async (tx) => ({ state: tx.state, interrupted: tx.interrupted }))).toEqual({
          state: { authHalted: true, session: null },
          interrupted: true,
        });
      } finally {
        await closeDatabase(db);
      }
    });
  });

  test('a login whose accounts were not halted stays not halted', async () => {
    await withDatabaseAtFirstMigration(async (url) => {
      await withClient(url, (sql) => seedVersionZero(sql, false));
      await migrateFully(url);
      await withClient(url, async (sql) => {
        expect(await sql`select login_key, auth_halted, session_ciphertext from bank_logins`).toEqual([
          { login_key: loginKey, auth_halted: false, session_ciphertext: null },
        ]);
      });
    });
  });

  test('several bank codes get one login each, and one halted state row halts its whole login', async () => {
    const otherLogin = '12030000';
    const other = { accountKey: 'migrated-other', bankCode: otherLogin, iban: 'DE02120300000000202051', currency: 'EUR' };
    await withDatabaseAtFirstMigration(async (url) => {
      await withClient(url, async (sql) => {
        for (const [profile, halted] of [
          [account, false],
          [second, true],
        ] as const) {
          const accountId = await insertAccount(sql, profile);
          await sql`insert into sync_state (account_id, auth_halted, updated_at) values (${accountId}, ${halted}, now())`;
        }
        await insertAccount(sql, other);
      });
      await migrateFully(url);
      await withClient(url, async (sql) => {
        expect(await sql`select login_key, bank_code, auth_halted, run_started_at from bank_logins order by login_key`).toEqual([
          { login_key: otherLogin, bank_code: otherLogin, auth_halted: false, run_started_at: null },
          { login_key: loginKey, bank_code: loginKey, auth_halted: true, run_started_at: null },
        ]);
        expect(
          await sql`select a.account_key, l.login_key from accounts a join bank_logins l on l.id = a.login_id order by a.account_key`,
        ).toEqual([
          { account_key: account.accountKey, login_key: loginKey },
          { account_key: other.accountKey, login_key: otherLogin },
          { account_key: second.accountKey, login_key: loginKey },
        ]);
      });
    });
  });

  test('an empty database migrates without login rows', async () => {
    await withDatabaseAtFirstMigration(async (url) => {
      await migrateFully(url);
      await withClient(url, async (sql) => {
        expect(await sql`select count(*)::int as n from bank_logins`).toEqual([{ n: 0 }]);
      });
    });
  });
});
