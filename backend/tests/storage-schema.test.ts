import { describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { closeDatabase, type Database, openDatabase } from '../src/storage/database';
import { migrateDatabase } from '../src/storage/migrate';
import { accounts, balanceSnapshots, bankLogins, bookings, pendingBookings, syncRuns, syncState } from '../src/storage/schema';
import { databaseAvailable, withTestDatabase } from './fixtures/test-database';

const tables = ['accounts', 'balance_snapshots', 'bank_logins', 'bookings', 'pending_bookings', 'sync_runs', 'sync_state'];

async function withClient(url: string, run: (sql: SQL) => Promise<void>): Promise<void> {
  const sql = new SQL(url);
  try {
    await run(sql);
  } finally {
    await sql.close();
  }
}

async function columnType(sql: SQL, table: string, column: string): Promise<string | undefined> {
  const rows: { data_type: string }[] = await sql`
    select data_type from information_schema.columns
    where table_schema = 'public' and table_name = ${table} and column_name = ${column}`;
  return rows[0]?.data_type;
}

async function seedRun(sql: SQL): Promise<{ accountId: string; runId: string }> {
  const [login]: { id: string }[] = await sql`
    insert into bank_logins (login_key, bank_code, updated_at) values ('50010517', '50010517', now()) returning id`;
  if (!login) throw new Error('no login');
  const [account]: { id: string }[] = await sql`
    insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
    values ('test', '50010517', 'DE00000000000000000000', 'EUR', now(), ${login.id}) returning id`;
  if (!account) throw new Error('no account');
  const [run]: { id: string }[] = await sql`
    insert into sync_runs (account_id, started_at, window_from, window_to)
    values (${account.id}, now(), '2026-01-01', '2026-01-31') returning id`;
  if (!run) throw new Error('no run');
  return { accountId: account.id, runId: run.id };
}

function insertBooking(sql: SQL, ids: { accountId: string; runId: string }, id: string, status: string, occurrence = 0) {
  return sql`
    insert into bookings (id, account_id, booking_date, value_date, amount_minor, currency, entry_status, match_key, occurrence,
      text_digest, first_seen_run, last_seen_run, first_seen_at)
    values (${id}, ${ids.accountId}, '2026-01-02', '2026-01-02', 9007199254740993, 'EUR', ${status}, 'key', ${occurrence},
      'digest', ${ids.runId}, ${ids.runId}, now())`;
}

function insertPending(
  sql: SQL,
  ids: { accountId: string; runId: string },
  position: number,
  dates: { bookingDate: string | null; valueDate: string | null } = { bookingDate: '2026-01-30', valueDate: null },
) {
  return sql`
    insert into pending_bookings (account_id, sync_run_id, position, booking_date, value_date, amount_minor, currency)
    values (${ids.accountId}, ${ids.runId}, ${position}, ${dates.bookingDate}, ${dates.valueDate}, 9007199254740993, 'EUR')`;
}

test('the schema exports the seven tables', () => {
  expect([accounts, bankLogins, bookings, balanceSnapshots, pendingBookings, syncState, syncRuns].every(Boolean)).toBe(true);
});

test('openDatabase refuses a pool smaller than three connections', async () => {
  expect(() => openDatabase('postgres://postgres@localhost/unused?max=1')).toThrow(/at least three connections/);
  expect(() => openDatabase('postgres://postgres@localhost/unused?max=2')).toThrow(/at least three connections/);
  const db = openDatabase('postgres://postgres@localhost/unused?max=3');
  await closeDatabase(db);
});

const clientOf = (db: Database) => (db as Database & { $client: SQL }).$client;

test('openDatabase bounds each connection attempt only when asked to', async () => {
  const bounded = openDatabase('postgres://postgres@localhost/unused', { connectionTimeoutSeconds: 5 });
  const unbounded = openDatabase('postgres://postgres@localhost/unused');
  const plain = new SQL('postgres://postgres@localhost/unused');
  try {
    expect(clientOf(bounded).options.connectionTimeout).toBe(5000);
    expect(clientOf(unbounded).options.connectionTimeout).toBe(plain.options.connectionTimeout);
  } finally {
    await closeDatabase(bounded);
    await closeDatabase(unbounded);
    await plain.close();
  }
});

describe.skipIf(!databaseAvailable)('PostgreSQL schema', () => {
  test('migrating an empty database creates the seven tables, and a second migration is a no-op', async () => {
    await withTestDatabase(async (url) => {
      await withClient(url, async (sql) => {
        const listTables = async () =>
          (
            (await sql`select table_name from information_schema.tables
              where table_schema = 'public' order by table_name`) as { table_name: string }[]
          ).map((row) => row.table_name);
        const applied = async () => ((await sql`select count(*)::int as n from drizzle.__drizzle_migrations`) as { n: number }[])[0]?.n;
        expect(await listTables()).toEqual(tables);
        const before = await applied();
        expect(before).toBeGreaterThan(0);
        const db = openDatabase(url);
        try {
          await migrateDatabase(db);
        } finally {
          await closeDatabase(db);
        }
        expect(await listTables()).toEqual(tables);
        expect(await applied()).toBe(before);
      });
    });
  });

  test('bookings.amount_minor is bigint and keeps exact values', async () => {
    await withTestDatabase(async (url) => {
      await withClient(url, async (sql) => {
        expect(await columnType(sql, 'bookings', 'amount_minor')).toBe('bigint');
        const ids = await seedRun(sql);
        await insertBooking(sql, ids, 'b1', 'booked');
        const [row]: { amount: string }[] = await sql`select amount_minor::text as amount from bookings where id = 'b1'`;
        expect(row?.amount).toBe('9007199254740993');
      });
    });
  });

  test('bookings.entry_status rejects pending', async () => {
    await withTestDatabase(async (url) => {
      await withClient(url, async (sql) => {
        const ids = await seedRun(sql);
        await insertBooking(sql, ids, 'b1', 'booked');
        await expect(insertBooking(sql, ids, 'b2', 'pending', 1)).rejects.toThrow(/bookings_entry_status_check/);
      });
    });
  });

  test('(account_id, match_key, occurrence) is unique', async () => {
    await withTestDatabase(async (url) => {
      await withClient(url, async (sql) => {
        const ids = await seedRun(sql);
        await insertBooking(sql, ids, 'b1', 'booked', 0);
        await insertBooking(sql, ids, 'b2', 'booked', 1);
        await expect(insertBooking(sql, ids, 'b3', 'booked', 1)).rejects.toThrow(/bookings_account_match_occurrence_unique/);
      });
    });
  });

  test('balance_snapshots.kind rejects pending', async () => {
    await withTestDatabase(async (url) => {
      await withClient(url, async (sql) => {
        const ids = await seedRun(sql);
        const insertSnapshot = (kind: string) => sql`
          insert into balance_snapshots (account_id, kind, amount_minor, currency, observed_at, sync_run_id)
          values (${ids.accountId}, ${kind}, 1, 'EUR', now(), ${ids.runId})`;
        await insertSnapshot('booked');
        await expect(insertSnapshot('pending')).rejects.toThrow(/balance_snapshots_kind_check/);
      });
    });
  });

  test('pending_bookings.amount_minor is bigint and keeps exact values, and either date may be missing', async () => {
    await withTestDatabase(async (url) => {
      await withClient(url, async (sql) => {
        expect(await columnType(sql, 'pending_bookings', 'amount_minor')).toBe('bigint');
        expect(await columnType(sql, 'pending_bookings', 'booking_date')).toBe('date');
        expect(await columnType(sql, 'pending_bookings', 'value_date')).toBe('date');
        expect(await columnType(sql, 'pending_bookings', 'currency')).toBe('character');
        const ids = await seedRun(sql);
        await insertPending(sql, ids, 1, { bookingDate: '2026-01-30', valueDate: null });
        await insertPending(sql, ids, 2, { bookingDate: null, valueDate: '2026-02-02' });
        const rows: { amount: string }[] = await sql`select amount_minor::text as amount from pending_bookings order by position`;
        expect(rows).toEqual([{ amount: '9007199254740993' }, { amount: '9007199254740993' }]);
      });
    });
  });

  test('pending_bookings needs at least one date', async () => {
    await withTestDatabase(async (url) => {
      await withClient(url, async (sql) => {
        const ids = await seedRun(sql);
        await expect(insertPending(sql, ids, 1, { bookingDate: null, valueDate: null })).rejects.toThrow(/pending_bookings_date_check/);
      });
    });
  });

  test('pending_bookings positions start at one', async () => {
    await withTestDatabase(async (url) => {
      await withClient(url, async (sql) => {
        const ids = await seedRun(sql);
        await insertPending(sql, ids, 1);
        await expect(insertPending(sql, ids, 0)).rejects.toThrow(/pending_bookings_position_check/);
        await expect(insertPending(sql, ids, -1)).rejects.toThrow(/pending_bookings_position_check/);
      });
    });
  });

  test('(account_id, position) of pending_bookings is unique per account', async () => {
    await withTestDatabase(async (url) => {
      await withClient(url, async (sql) => {
        const ids = await seedRun(sql);
        await insertPending(sql, ids, 1);
        await expect(insertPending(sql, ids, 1)).rejects.toThrow(/pending_bookings_account_position_unique/);
        const [login]: { id: string }[] = await sql`select login_id as id from accounts`;
        const [other]: { id: string }[] = await sql`
          insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
          values ('other', '50010517', 'DE00000000000000000001', 'EUR', now(), ${login?.id}) returning id`;
        if (!other) throw new Error('no account');
        await insertPending(sql, { ...ids, accountId: other.id }, 1);
        expect(await sql`select count(*)::int as n from pending_bookings`).toEqual([{ n: 2 }]);
      });
    });
  });

  test('observation and run times are timestamptz', async () => {
    await withTestDatabase(async (url) => {
      await withClient(url, async (sql) => {
        expect(await columnType(sql, 'balance_snapshots', 'observed_at')).toBe('timestamp with time zone');
        expect(await columnType(sql, 'sync_runs', 'started_at')).toBe('timestamp with time zone');
      });
    });
  });

  test('each call gets a fresh database that is dropped afterwards', async () => {
    let first = '';
    await withTestDatabase(async (url) => {
      first = url;
      await withClient(url, async (sql) => {
        await seedRun(sql);
      });
    });
    await withTestDatabase(async (url) => {
      expect(url).not.toBe(first);
      await withClient(url, async (sql) => {
        const [row]: { n: number }[] = await sql`select count(*)::int as n from accounts`;
        expect(row?.n).toBe(0);
        const name = new URL(first).pathname.slice(1);
        const [left]: { n: number }[] = await sql`select count(*)::int as n from pg_database where datname = ${name}`;
        expect(name).toMatch(/^ft_test_[a-z0-9]+$/);
        expect(left?.n).toBe(0);
      });
    });
  });
});
