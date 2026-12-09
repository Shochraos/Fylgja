import { describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { migrateDatabase } from '../../src/storage/migrate';
import {
  accountAccess,
  accounts,
  balanceSnapshots,
  bankLoginListing,
  bankLogins,
  bookingCategories,
  bookings,
  categories,
  closingBalances,
  depotAccess,
  depotHoldings,
  depotStatements,
  depots,
  manualAccountAccess,
  manualAccounts,
  manualBanks,
  manualEntries,
  oidcFlows,
  pendingBookings,
  sessions,
  syncRuns,
  syncState,
  userIdentities,
  userPhotos,
  userPreferences,
  users,
  userViewOptions,
} from '../../src/storage/schema';
import { sqlOptions } from '../../src/storage/sql-options';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';
import { unusedDatabase } from '../fixtures/unused-database';

const tables = [
  'account_access',
  'accounts',
  'balance_snapshots',
  'bank_login_listing',
  'bank_logins',
  'booking_categories',
  'bookings',
  'categories',
  'closing_balances',
  'depot_access',
  'depot_holdings',
  'depot_statements',
  'depots',
  'manual_account_access',
  'manual_accounts',
  'manual_banks',
  'manual_entries',
  'oidc_flows',
  'pending_bookings',
  'sessions',
  'sync_runs',
  'sync_state',
  'user_identities',
  'user_photos',
  'user_preferences',
  'user_view_options',
  'users',
];

async function withClient(database: DatabaseSettings, run: (sql: SQL) => Promise<void>): Promise<void> {
  const sql = new SQL(sqlOptions(database));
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

async function seedStatement(sql: SQL): Promise<string> {
  const [login]: { id: string }[] = await sql`
    insert into bank_logins (login_key, bank_code, updated_at) values ('50010517', '50010517', now()) returning id`;
  if (!login) throw new Error('no login');
  const [depot]: { id: string }[] = await sql`
    insert into depots (depot_key, bank_code, depot_number, created_at, login_id)
    values ('depot', '50010517', '0000000045', now(), ${login.id}) returning id`;
  if (!depot) throw new Error('no depot');
  const [statement]: { id: string }[] = await sql`
    insert into depot_statements (depot_id, statement_date, observed_at, holding_count)
    values (${depot.id}, '2026-01-31', now(), 0) returning id`;
  if (!statement) throw new Error('no statement');
  return statement.id;
}

interface HoldingColumns {
  readonly position?: number;
  readonly isin?: string | null;
  readonly wkn?: string | null;
  readonly quantityKind?: string;
  readonly price?: string | null;
  readonly priceKind?: string | null;
  readonly priceCurrency?: string | null;
  readonly valueMinor?: string | null;
  readonly valueCurrency?: string | null;
  readonly acquisitionPrice?: string | null;
  readonly acquisitionCurrency?: string | null;
}

function insertHolding(sql: SQL, statementId: string, columns: HoldingColumns = {}) {
  const row = {
    position: 1,
    isin: 'DE0005190003',
    wkn: null,
    quantityKind: 'units',
    price: null,
    priceKind: null,
    priceCurrency: null,
    valueMinor: null,
    valueCurrency: null,
    acquisitionPrice: null,
    acquisitionCurrency: null,
    ...columns,
  };
  return sql`
    insert into depot_holdings (statement_id, position, isin, wkn, quantity, quantity_kind, price, price_kind, price_currency,
      value_minor, value_currency, acquisition_price, acquisition_currency)
    values (${statementId}, ${row.position}, ${row.isin}, ${row.wkn}, '1', ${row.quantityKind}, ${row.price}::numeric, ${row.priceKind},
      ${row.priceCurrency}, ${row.valueMinor}::bigint, ${row.valueCurrency}, ${row.acquisitionPrice}::numeric, ${row.acquisitionCurrency})`;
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

test('the schema exports the twenty-seven tables', () => {
  expect(
    [
      accounts,
      bankLogins,
      bankLoginListing,
      bookings,
      balanceSnapshots,
      pendingBookings,
      closingBalances,
      syncState,
      syncRuns,
      depots,
      depotStatements,
      depotHoldings,
      users,
      userIdentities,
      sessions,
      oidcFlows,
      accountAccess,
      depotAccess,
      categories,
      bookingCategories,
      manualBanks,
      manualAccounts,
      manualAccountAccess,
      manualEntries,
      userPreferences,
      userViewOptions,
      userPhotos,
    ].every(Boolean),
  ).toBe(true);
});

const clientOf = (db: Database) => (db as Database & { $client: SQL }).$client;

test('openDatabase bounds each connection attempt only when asked to', async () => {
  const bounded = openDatabase(unusedDatabase, { connectionTimeoutSeconds: 5 });
  const unbounded = openDatabase(unusedDatabase);
  const plain = new SQL(sqlOptions(unusedDatabase));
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
  test('migrating an empty database creates the twenty-seven tables, and a second migration is a no-op', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        const listTables = async () =>
          (
            (await sql`select table_name from information_schema.tables
              where table_schema = 'public' order by table_name`) as { table_name: string }[]
          ).map((row) => row.table_name);
        const applied = async () => ((await sql`select count(*)::int as n from drizzle.__drizzle_migrations`) as { n: number }[])[0]?.n;
        expect(await listTables()).toEqual(tables);
        const before = await applied();
        expect(before).toBeGreaterThan(0);
        const db = openDatabase(database);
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
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        expect(await columnType(sql, 'bookings', 'amount_minor')).toBe('bigint');
        const ids = await seedRun(sql);
        await insertBooking(sql, ids, 'b1', 'booked');
        const [row]: { amount: string }[] = await sql`select amount_minor::text as amount from bookings where id = 'b1'`;
        expect(row?.amount).toBe('9007199254740993');
      });
    });
  });

  test('bookings.entry_status rejects pending', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        const ids = await seedRun(sql);
        await insertBooking(sql, ids, 'b1', 'booked');
        await expect(insertBooking(sql, ids, 'b2', 'pending', 1)).rejects.toThrow(/bookings_entry_status_check/);
      });
    });
  });

  test('(account_id, match_key, occurrence) is unique', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        const ids = await seedRun(sql);
        await insertBooking(sql, ids, 'b1', 'booked', 0);
        await insertBooking(sql, ids, 'b2', 'booked', 1);
        await expect(insertBooking(sql, ids, 'b3', 'booked', 1)).rejects.toThrow(/bookings_account_match_occurrence_unique/);
      });
    });
  });

  test('balance_snapshots.kind rejects pending', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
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
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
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
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        const ids = await seedRun(sql);
        await expect(insertPending(sql, ids, 1, { bookingDate: null, valueDate: null })).rejects.toThrow(/pending_bookings_date_check/);
      });
    });
  });

  test('pending_bookings positions start at one', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        const ids = await seedRun(sql);
        await insertPending(sql, ids, 1);
        await expect(insertPending(sql, ids, 0)).rejects.toThrow(/pending_bookings_position_check/);
        await expect(insertPending(sql, ids, -1)).rejects.toThrow(/pending_bookings_position_check/);
      });
    });
  });

  test('(account_id, position) of pending_bookings is unique per account', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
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

  test('depot quantities and prices are unconstrained numeric and keep their scale', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        for (const column of ['quantity', 'price', 'acquisition_price'])
          expect(await columnType(sql, 'depot_holdings', column)).toBe('numeric');
        expect(await columnType(sql, 'depot_holdings', 'value_minor')).toBe('bigint');
        expect(await columnType(sql, 'depot_statements', 'total_minor')).toBe('bigint');
        expect(await columnType(sql, 'depot_statements', 'observed_at')).toBe('timestamp with time zone');
        expect(await columnType(sql, 'depot_statements', 'statement_date')).toBe('date');
        const statementId = await seedStatement(sql);
        await insertHolding(sql, statementId, { price: '123456789012345.1234567891', priceKind: 'percent' });
        expect(await sql`select price::text as price from depot_holdings`).toEqual([{ price: '123456789012345.1234567891' }]);
      });
    });
  });

  test('depot_statements needs both total columns or neither and a non-negative holding count', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        await seedStatement(sql);
        const [depot]: { id: string }[] = await sql`select id from depots`;
        const insert = (total: string | null, currency: string | null, count = 0) => sql`
          insert into depot_statements (depot_id, statement_date, observed_at, total_minor, total_currency, holding_count)
          values (${depot?.id}, '2026-01-31', now(), ${total}::bigint, ${currency}, ${count})`;
        await insert('9007199254740993', 'EUR');
        await expect(insert('1', null)).rejects.toThrow(/depot_statements_total_check/);
        await expect(insert(null, 'EUR')).rejects.toThrow(/depot_statements_total_check/);
        await expect(insert(null, null, -1)).rejects.toThrow(/depot_statements_count_check/);
      });
    });
  });

  test('depot_holdings checks identity, position, quantity kind, price, value and acquisition price by name', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        const id = await seedStatement(sql);
        let position = 1;
        const ok = (columns: HoldingColumns) => insertHolding(sql, id, { ...columns, position: position++ });
        const refused = (columns: HoldingColumns, constraint: string) =>
          expect(insertHolding(sql, id, { position: 1000, ...columns })).rejects.toThrow(new RegExp(constraint));
        await ok({ isin: null, wkn: '519000' });
        await ok({ quantityKind: 'nominal', price: '98.5', priceKind: 'percent' });
        await ok({ price: '-89.5', priceKind: 'amount', priceCurrency: 'USD', valueMinor: '-1', valueCurrency: 'EUR' });
        await ok({ acquisitionPrice: '81.25', acquisitionCurrency: 'CHF' });
        await refused({ isin: null, wkn: null }, 'depot_holdings_identity_check');
        await refused({ position: 0 }, 'depot_holdings_position_check');
        await refused({ quantityKind: 'pieces' }, 'depot_holdings_quantity_kind_check');
        await refused({ price: '1', priceKind: null }, 'depot_holdings_price_check');
        await refused({ price: null, priceKind: 'percent' }, 'depot_holdings_price_check');
        await refused({ price: '1', priceKind: 'percent', priceCurrency: 'EUR' }, 'depot_holdings_price_check');
        await refused({ price: '1', priceKind: 'amount' }, 'depot_holdings_price_check');
        await refused({ price: '1', priceKind: 'yield' }, 'depot_holdings_price_check');
        await refused({ priceCurrency: 'EUR' }, 'depot_holdings_price_check');
        await refused({ valueMinor: '1' }, 'depot_holdings_value_check');
        await refused({ valueCurrency: 'EUR' }, 'depot_holdings_value_check');
        await refused({ acquisitionPrice: '1' }, 'depot_holdings_acquisition_check');
        await refused({ acquisitionCurrency: 'EUR' }, 'depot_holdings_acquisition_check');
        await expect(insertHolding(sql, id, { position: 1 })).rejects.toThrow(/depot_holdings_statement_position_unique/);
        expect(await sql`select count(*)::int as n from depot_holdings`).toEqual([{ n: 4 }]);
      });
    });
  });

  test('closing_balances keeps exact signed amounts on a date, one row per run', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        expect(await columnType(sql, 'closing_balances', 'amount_minor')).toBe('bigint');
        expect(await columnType(sql, 'closing_balances', 'day')).toBe('date');
        expect(await columnType(sql, 'closing_balances', 'currency')).toBe('character');
        expect(await columnType(sql, 'closing_balances', 'sync_run_id')).toBe('bigint');
        expect(
          await sql`select indexdef from pg_indexes where tablename = 'closing_balances' and indexname = 'closing_balances_account_day_idx'`,
        ).toEqual([{ indexdef: expect.stringContaining('(account_id, day)') }]);
        const ids = await seedRun(sql);
        const insertClosing = (amount: string) => sql`
          insert into closing_balances (account_id, sync_run_id, day, amount_minor, currency)
          values (${ids.accountId}, ${ids.runId}, '2026-01-31', ${amount}::bigint, 'EUR')`;
        await insertClosing('-9007199254740993');
        await expect(insertClosing('1')).rejects.toThrow(/closing_balances_sync_run_id_unique/);
        expect(await sql`select amount_minor::text as amount from closing_balances`).toEqual([{ amount: '-9007199254740993' }]);
      });
    });
  });

  test('observation and run times are timestamptz', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        expect(await columnType(sql, 'balance_snapshots', 'observed_at')).toBe('timestamp with time zone');
        expect(await columnType(sql, 'sync_runs', 'started_at')).toBe('timestamp with time zone');
      });
    });
  });

  test('each call gets a fresh database that is dropped afterwards', async () => {
    let first = '';
    await withTestDatabase(async (database) => {
      first = database.name;
      await withClient(database, async (sql) => {
        await seedRun(sql);
      });
    });
    await withTestDatabase(async (database) => {
      expect(database.name).not.toBe(first);
      await withClient(database, async (sql) => {
        const [row]: { n: number }[] = await sql`select count(*)::int as n from accounts`;
        expect(row?.n).toBe(0);
        const name = first;
        const [left]: { n: number }[] = await sql`select count(*)::int as n from pg_database where datname = ${name}`;
        expect(name).toMatch(/^ft_test_[a-z0-9]+$/);
        expect(left?.n).toBe(0);
      });
    });
  });
});
