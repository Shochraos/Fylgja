import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { stateDigest } from '../../src/banking/state-values';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { PostgresAccountStore } from '../../src/storage/postgres-account-store';
import { migrateFully, withDatabaseAtMigration } from '../fixtures/migration-database';
import { newKey, withClient } from '../fixtures/postgres-store';
import { databaseAvailable } from '../fixtures/test-database';

const loginKey = '50010517';
const account = { accountKey: 'migrated-account', bankCode: loginKey, iban: 'DE02500105170000000000', currency: 'EUR' };
const second = { accountKey: 'migrated-second', bankCode: loginKey, iban: 'DE89370400440532013000', currency: 'EUR' };
const window = { from: '2026-01-01', to: '2026-01-31' } as const;
const loginMigration = '0001_white_namorita';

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
  const [other]: { id: string }[] = await sql`
    insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
    values (${second.accountKey}, ${second.bankCode}, ${second.iban}, ${second.currency}, now(), ${login.id}) returning id`;
  if (!other) throw new Error('no account');
  await sql`
    insert into sync_runs (account_id, started_at, window_from, window_to)
    values (${other.id}, now(), ${window.from}, ${window.to})`;
}

function kept(sql: SQL) {
  return Promise.all([
    sql`select id, login_key, bank_code, auth_halted, session_ciphertext, run_started_at, updated_at from bank_logins order by id`,
    sql`select id, account_key, bank_code, iban, currency, created_at, login_id from accounts order by id`,
    sql`select * from bookings order by id`,
    sql`select * from balance_snapshots order by id`,
    sql`select * from sync_state order by account_id`,
    sql`select * from sync_runs order by id`,
  ]);
}

describe.skipIf(!databaseAvailable)('the pending bookings migration', () => {
  test('keeps bookings, the checkpoint, a halted login and an unfinished run unchanged and adds an empty pending_bookings table', async () => {
    await withDatabaseAtMigration(loginMigration, async (database) => {
      const before = await withClient(database, async (sql) => {
        await seedLoginVersion(sql);
        expect(await sql`select to_regclass('public.pending_bookings') as name`).toEqual([{ name: null }]);
        return kept(sql);
      });
      await migrateFully(database);
      await withClient(database, async (sql) => {
        expect(await kept(sql)).toEqual(before);
        expect(await sql`select count(*)::int as n from pending_bookings`).toEqual([{ n: 0 }]);
        expect(await sql`select count(*)::int as n from drizzle.__drizzle_migrations`).toEqual([{ n: 13 }]);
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
      const db = openDatabase(database);
      try {
        const store = new PostgresAccountStore(db, await newKey(), [account, second]);
        const interrupted = { kind: 'recoveryRequired', reason: 'interruptedRun' } as const;
        expect(await store.withAccount(second.accountKey, window, async () => 'ran')).toEqual(interrupted);
        expect(await store.withAccount(account.accountKey, null, async () => 'ran')).toEqual(interrupted);
        expect(await store.recoverInterruptedRun(loginKey, { acknowledgeUnknownOutcome: true })).toEqual({ kind: 'recovered' });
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
