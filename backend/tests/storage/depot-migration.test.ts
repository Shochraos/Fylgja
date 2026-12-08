import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { stateDigest } from '../../src/banking/state-values';
import { migrateFully, withDatabaseAtMigration } from '../fixtures/migration-database';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable } from '../fixtures/test-database';

const loginKey = '50010517';
const window = { from: '2026-01-01', to: '2026-01-31' } as const;
const pendingMigration = '0002_youthful_vindicator';

async function seedPendingVersion(sql: SQL): Promise<void> {
  const [login]: { id: string }[] = await sql`
    insert into bank_logins (login_key, bank_code, auth_halted, updated_at)
    values (${loginKey}, ${loginKey}, true, now()) returning id`;
  if (!login) throw new Error('no login');
  const [account]: { id: string }[] = await sql`
    insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
    values ('migrated-account', ${loginKey}, 'DE02500105170000000000', 'EUR', now(), ${login.id}) returning id`;
  if (!account) throw new Error('no account');
  const [run]: { id: string }[] = await sql`
    insert into sync_runs (account_id, started_at, finished_at, window_from, window_to, result, added)
    values (${account.id}, now(), now(), ${window.from}, ${window.to}, 'complete', 1) returning id`;
  if (!run) throw new Error('no run');
  const matchKey = stateDigest(['booking', '2026-01-05']);
  await sql`
    insert into bookings (id, account_id, booking_date, value_date, amount_minor, currency, entry_status, description, match_key,
      occurrence, text_digest, reference_digest, first_seen_run, last_seen_run, first_seen_at)
    values (${stateDigest(['booking-id', matchKey])}, ${account.id}, '2026-01-05', '2026-01-05', 9007199254740993, 'EUR', 'booked',
      'migrated booking', ${matchKey}, 1, ${stateDigest(['text'])}, null, ${run.id}, ${run.id}, now())`;
  await sql`
    insert into balance_snapshots (account_id, kind, amount_minor, currency, observed_at, sync_run_id)
    values (${account.id}, 'booked', 9007199254740992, 'EUR', '2026-01-31T12:00:00Z', ${run.id})`;
  await sql`
    insert into sync_state (account_id, window_from, window_to, through, updated_at)
    values (${account.id}, ${window.from}, ${window.to}, ${window.to}, now())`;
  for (const position of [1, 2]) {
    await sql`
      insert into pending_bookings (account_id, sync_run_id, position, booking_date, value_date, amount_minor, currency, description)
      values (${account.id}, ${run.id}, ${position}, '2026-01-30', null, ${-1999 - position}, 'EUR', 'pending text')`;
  }
}

function kept(sql: SQL) {
  return Promise.all([
    sql`select id, login_key, bank_code, auth_halted, session_ciphertext, run_started_at, updated_at from bank_logins order by id`,
    sql`select id, account_key, bank_code, iban, currency, created_at, login_id from accounts order by id`,
    sql`select * from bookings order by id`,
    sql`select * from balance_snapshots order by id`,
    sql`select * from pending_bookings order by id`,
    sql`select * from sync_state order by account_id`,
    sql`select * from sync_runs order by id`,
  ]);
}

function constraints(sql: SQL, table: string) {
  return sql`select conname from pg_constraint where conrelid = ${`public.${table}`}::regclass and contype <> 'n' order by conname`;
}

describe.skipIf(!databaseAvailable)('the depot migration', () => {
  test('keeps bookings, pending rows and a halted login unchanged and adds three empty depot tables', async () => {
    await withDatabaseAtMigration(pendingMigration, async (database) => {
      const before = await withClient(database, async (sql) => {
        await seedPendingVersion(sql);
        expect(await sql`select to_regclass('public.depots') as name`).toEqual([{ name: null }]);
        return kept(sql);
      });
      await migrateFully(database);
      await withClient(database, async (sql) => {
        expect(await kept(sql)).toEqual(before);
        expect(await sql`select auth_halted from bank_logins`).toEqual([{ auth_halted: true }]);
        expect(
          await sql`select (select count(*)::int from depots) as depots, (select count(*)::int from depot_statements) as statements,
            (select count(*)::int from depot_holdings) as holdings`,
        ).toEqual([{ depots: 0, statements: 0, holdings: 0 }]);
        expect(await sql`select count(*)::int as n from drizzle.__drizzle_migrations`).toEqual([{ n: 13 }]);
        expect(await constraints(sql, 'depots')).toEqual([
          { conname: 'depots_depot_key_unique' },
          { conname: 'depots_login_id_bank_logins_id_fk' },
          { conname: 'depots_pkey' },
        ]);
        expect(await constraints(sql, 'depot_statements')).toEqual([
          { conname: 'depot_statements_count_check' },
          { conname: 'depot_statements_depot_id_depots_id_fk' },
          { conname: 'depot_statements_pkey' },
          { conname: 'depot_statements_total_check' },
        ]);
        expect(await constraints(sql, 'depot_holdings')).toEqual([
          { conname: 'depot_holdings_acquisition_check' },
          { conname: 'depot_holdings_identity_check' },
          { conname: 'depot_holdings_pkey' },
          { conname: 'depot_holdings_position_check' },
          { conname: 'depot_holdings_price_check' },
          { conname: 'depot_holdings_quantity_kind_check' },
          { conname: 'depot_holdings_statement_id_depot_statements_id_fk' },
          { conname: 'depot_holdings_statement_position_unique' },
          { conname: 'depot_holdings_value_check' },
        ]);
      });
    });
  });
});
