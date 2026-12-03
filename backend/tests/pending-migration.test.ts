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
const window = { from: '2026-01-01', to: '2026-01-31' } as const;
const migrations = fileURLToPath(new URL('../drizzle', import.meta.url));
const loginMigration = '0001_white_namorita';

function folderThrough(lastTag: string): string {
  const folder = mkdtempSync(join(tmpdir(), 'ft-migrations-'));
  const journal = JSON.parse(readFileSync(join(migrations, 'meta', '_journal.json'), 'utf8')) as { entries: { tag: string }[] };
  const last = journal.entries.findIndex((entry) => entry.tag === lastTag);
  if (last < 0) throw new Error('no such migration');
  const entries = journal.entries.slice(0, last + 1);
  mkdirSync(join(folder, 'meta'));
  writeFileSync(join(folder, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries }));
  for (const entry of entries) copyFileSync(join(migrations, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  return folder;
}

async function withDatabaseAtLoginMigration(run: (url: string) => Promise<void>): Promise<void> {
  const server = testDatabaseServerUrl();
  const name = `ft_test_${randomBytes(8).toString('hex')}`;
  const admin = new SQL(server);
  const folder = folderThrough(loginMigration);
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

async function seedLoginVersion(sql: SQL): Promise<void> {
  const [login]: { id: string }[] = await sql`
    insert into bank_logins (login_key, bank_code, auth_halted, updated_at)
    values (${loginKey}, ${loginKey}, true, now()) returning id`;
  if (!login) throw new Error('no login');
  const [row]: { id: string }[] = await sql`
    insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
    values (${account.accountKey}, ${account.bankCode}, ${account.iban}, ${account.currency}, now(), ${login.id}) returning id`;
  if (!row) throw new Error('no account');
  const [run]: { id: string }[] = await sql`
    insert into sync_runs (account_id, started_at, finished_at, window_from, window_to, result, added)
    values (${row.id}, now(), now(), ${window.from}, ${window.to}, 'complete', 2) returning id`;
  if (!run) throw new Error('no run');
  for (const date of ['2026-01-05', '2026-01-11']) {
    const matchKey = stateDigest(['booking', date]);
    await sql`
      insert into bookings (id, account_id, booking_date, value_date, amount_minor, currency, entry_status, description, match_key,
        occurrence, text_digest, reference_digest, first_seen_run, last_seen_run, first_seen_at)
      values (${stateDigest(['booking-id', matchKey])}, ${row.id}, ${date}, ${date}, 9007199254740993, 'EUR', 'booked',
        'migrated booking', ${matchKey}, 1, ${stateDigest(['text', date])}, null, ${run.id}, ${run.id}, now())`;
  }
  await sql`
    insert into balance_snapshots (account_id, kind, amount_minor, currency, observed_at, sync_run_id)
    values (${row.id}, 'booked', 9007199254740993, 'EUR', '2026-01-31T12:00:00Z', ${run.id})`;
  await sql`
    insert into sync_state (account_id, window_from, window_to, through, updated_at)
    values (${row.id}, ${window.from}, ${window.to}, ${window.to}, now())`;
}

function kept(sql: SQL) {
  return Promise.all([
    sql`select * from bank_logins order by id`,
    sql`select * from accounts order by id`,
    sql`select * from bookings order by id`,
    sql`select * from balance_snapshots order by id`,
    sql`select * from sync_state order by account_id`,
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

describe.skipIf(!databaseAvailable)('the pending bookings migration', () => {
  test('keeps bookings, the checkpoint and a halted login unchanged and adds an empty pending_bookings table', async () => {
    await withDatabaseAtLoginMigration(async (url) => {
      const before = await withClient(url, async (sql) => {
        await seedLoginVersion(sql);
        expect(await sql`select to_regclass('public.pending_bookings') as name`).toEqual([{ name: null }]);
        return kept(sql);
      });
      await migrateFully(url);
      await withClient(url, async (sql) => {
        expect(await kept(sql)).toEqual(before);
        expect(await sql`select count(*)::int as n from pending_bookings`).toEqual([{ n: 0 }]);
        expect(await sql`select count(*)::int as n from drizzle.__drizzle_migrations`).toEqual([{ n: 3 }]);
        expect(
          await sql`select conname from pg_constraint where conrelid = 'public.pending_bookings'::regclass and contype <> 'n' order by conname`,
        ).toEqual([
          { conname: 'pending_bookings_account_id_accounts_id_fk' },
          { conname: 'pending_bookings_account_position_unique' },
          { conname: 'pending_bookings_date_check' },
          { conname: 'pending_bookings_pkey' },
          { conname: 'pending_bookings_position_check' },
          { conname: 'pending_bookings_sync_run_id_sync_runs_id_fk' },
        ]);
      });
      const db = openDatabase(url);
      try {
        const store = new PostgresAccountStore(db, await newKey(), account);
        expect(await store.withAccount(account.accountKey, null, async (tx) => tx.state)).toMatchObject({
          authHalted: true,
          session: null,
          committed: { window, through: window.to, balance: { amountMinor: '9007199254740993' } },
        });
      } finally {
        await closeDatabase(db);
      }
    });
  });
});
