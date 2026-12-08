import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { stateDigest } from '../../src/banking/state-values';
import { migrateFully, withDatabaseAtMigration } from '../fixtures/migration-database';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable } from '../fixtures/test-database';

const loginKey = '50010517';
const authMigration = '0004_rich_red_ghost';
const listingMigration = '0005_silent_lyja';
const heldTables = [
  'users',
  'bank_logins',
  'accounts',
  'account_access',
  'depots',
  'depot_access',
  'sync_runs',
  'bookings',
  'balance_snapshots',
  'sync_state',
] as const;

async function seedOwnerDatabase(sql: SQL): Promise<string> {
  const [user]: { id: string }[] = await sql`
    insert into users (username, display_name, password_hash, is_admin, created_at, updated_at)
    values ('owner', 'Owner', null, true, now(), now()) returning id`;
  if (!user) throw new Error('no user');
  const [login]: { id: string }[] = await sql`
    insert into bank_logins (login_key, bank_code, auth_halted, updated_at, user_id)
    values (${loginKey}, ${loginKey}, false, now(), ${user.id}) returning id`;
  if (!login) throw new Error('no login');
  for (const [accountKey, iban] of [
    ['owner-checking', 'DE02500105170000000000'],
    ['owner-savings', 'DE89370400440532013000'],
  ] as const) {
    const [account]: { id: string }[] = await sql`
      insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
      values (${accountKey}, ${loginKey}, ${iban}, 'EUR', now(), ${login.id}) returning id`;
    if (!account) throw new Error('no account');
    await sql`insert into account_access (account_id, user_id, role) values (${account.id}, ${user.id}, 'owner')`;
    const [run]: { id: string }[] = await sql`
      insert into sync_runs (account_id, started_at, finished_at, window_from, window_to, result, added)
      values (${account.id}, now(), now(), '2026-01-01', '2026-01-31', 'complete', 1) returning id`;
    if (!run) throw new Error('no run');
    const matchKey = stateDigest(['booking', accountKey]);
    await sql`
      insert into bookings (id, account_id, booking_date, value_date, amount_minor, currency, entry_status, description, match_key,
        occurrence, text_digest, reference_digest, first_seen_run, last_seen_run, first_seen_at)
      values (${stateDigest(['booking-id', matchKey])}, ${account.id}, '2026-01-05', '2026-01-05', 9007199254740993, 'EUR', 'booked',
        'migrated booking', ${matchKey}, 1, ${stateDigest(['text'])}, null, ${run.id}, ${run.id}, now())`;
    await sql`
      insert into balance_snapshots (account_id, kind, amount_minor, currency, observed_at, sync_run_id)
      values (${account.id}, 'booked', 9007199254740993, 'EUR', '2026-01-31T12:00:00Z', ${run.id})`;
    await sql`
      insert into sync_state (account_id, window_from, window_to, through, updated_at)
      values (${account.id}, '2026-01-01', '2026-01-31', '2026-01-31', now())`;
  }
  const [depot]: { id: string }[] = await sql`
    insert into depots (depot_key, bank_code, depot_number, created_at, login_id)
    values ('owner-depot', ${loginKey}, '0000000045', now(), ${login.id}) returning id`;
  if (!depot) throw new Error('no depot');
  await sql`insert into depot_access (depot_id, user_id, role) values (${depot.id}, ${user.id}, 'owner')`;
  return login.id;
}

async function rowCounts(sql: SQL): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of heldTables) {
    const [row]: { n: number }[] = await sql.unsafe(`select count(*)::int as n from ${table}`);
    counts[table] = row?.n ?? -1;
  }
  return counts;
}

describe.skipIf(!databaseAvailable)('the bank login configuration migration', () => {
  test('labels the owner login ING, leaves every new column empty and keeps every held row', async () => {
    await withDatabaseAtMigration(authMigration, async (database) => {
      const before = await withClient(database, async (sql) => {
        await seedOwnerDatabase(sql);
        expect(await sql`select to_regclass('public.bank_login_listing') as name`).toEqual([{ name: null }]);
        return rowCounts(sql);
      });
      await migrateFully(database);
      await withClient(database, async (sql) => {
        expect(await rowCounts(sql)).toEqual(before);
        expect(await sql`select count(*)::int as n from drizzle.__drizzle_migrations`).toEqual([{ n: 13 }]);
        expect(
          await sql`select login_key, label, credentials_ciphertext, approval_needed_at, last_run_kind, last_run_started_at,
            last_run_finished_at, last_run_result, last_run_reason from bank_logins`,
        ).toEqual([
          {
            login_key: loginKey,
            label: 'ING',
            credentials_ciphertext: null,
            approval_needed_at: null,
            last_run_kind: null,
            last_run_started_at: null,
            last_run_finished_at: null,
            last_run_result: null,
            last_run_reason: null,
          },
        ]);
        expect(await sql`select account_key, display_name, kind from accounts order by account_key`).toEqual([
          { account_key: 'owner-checking', display_name: null, kind: null },
          { account_key: 'owner-savings', display_name: null, kind: null },
        ]);
        expect(await sql`select depot_key, display_name, last_run_at, last_result, last_reason from depots`).toEqual([
          { depot_key: 'owner-depot', display_name: null, last_run_at: null, last_result: null, last_reason: null },
        ]);
        expect(await sql`select count(*)::int as n from bank_login_listing`).toEqual([{ n: 0 }]);
        expect(await sql`select created_at is not null as created from bank_logins`).toEqual([{ created: true }]);
        expect(await sql`select indexname from pg_indexes where indexname = 'bank_logins_user_id_idx'`).toEqual([
          { indexname: 'bank_logins_user_id_idx' },
        ]);
      });
    });
  });

  test('starts the web sign-in timer at the creation time only for logins with stored credentials', async () => {
    await withDatabaseAtMigration(listingMigration, async (database) => {
      const added = new Date('2026-02-20T08:15:00.000Z');
      const stored = new Date('2026-03-01T09:30:00.000Z');
      const bare = new Date('2026-03-02T10:45:00.000Z');
      await withClient(database, async (sql) => {
        await sql`
          insert into bank_logins (login_key, bank_code, auth_halted, created_at, updated_at, credentials_ciphertext)
          values ('with-credentials', ${loginKey}, false, ${added}, ${stored}, ${new Uint8Array([7, 8, 9])})`;
        await sql`
          insert into bank_logins (login_key, bank_code, auth_halted, created_at, updated_at)
          values ('without-credentials', ${loginKey}, true, ${added}, ${bare})`;
        expect(
          await sql`select column_name from information_schema.columns
            where table_name = 'bank_logins' and column_name = 'web_sign_in_confirmed_at'`,
        ).toEqual([]);
      });
      await migrateFully(database);
      await withClient(database, async (sql) => {
        expect(await sql`select login_key, web_sign_in_confirmed_at, created_at, updated_at from bank_logins order by login_key`).toEqual([
          { login_key: 'with-credentials', web_sign_in_confirmed_at: added, created_at: added, updated_at: stored },
          { login_key: 'without-credentials', web_sign_in_confirmed_at: null, created_at: added, updated_at: bare },
        ]);
      });
    });
  });

  test('the new constraints refuse invalid listing entries, kinds and duplicate positions, and the listing follows its login on delete', async () => {
    await withDatabaseAtMigration(authMigration, async (database) => {
      const loginId = await withClient(database, seedOwnerDatabase);
      await migrateFully(database);
      await withClient(database, async (sql) => {
        const listEntry = (
          position: number,
          entryKind: string,
          iban: string | null,
          depotNumber: string | null,
          bankKind: string | null,
        ) => sql`
          insert into bank_login_listing (login_id, position, entry_kind, iban, depot_number, currency, bank_kind, supported, listed_at)
          values (${loginId}, ${position}, ${entryKind}, ${iban}, ${depotNumber}, 'EUR', ${bankKind}, true, now())`;
        await expect(listEntry(1, 'account', null, null, 'checking')).rejects.toThrow(/bank_login_listing_entry_check/);
        await expect(listEntry(1, 'account', 'DE02500105170000000000', '0000000045', 'checking')).rejects.toThrow(
          /bank_login_listing_entry_check/,
        );
        await expect(listEntry(1, 'depot', null, null, 'depot')).rejects.toThrow(/bank_login_listing_entry_check/);
        await expect(listEntry(0, 'account', 'DE02500105170000000000', null, 'checking')).rejects.toThrow(
          /bank_login_listing_position_check/,
        );
        await expect(listEntry(1, 'loan', 'DE02500105170000000000', null, null)).rejects.toThrow(/bank_login_listing_entry(_kind)?_check/);
        await expect(listEntry(1, 'account', 'DE02500105170000000000', null, 'loan')).rejects.toThrow(/bank_login_listing_bank_kind_check/);
        await listEntry(1, 'account', 'DE02500105170000000000', null, null);
        await listEntry(2, 'depot', null, '0000000045', 'depot');
        await expect(listEntry(2, 'account', 'DE89370400440532013000', null, 'savings')).rejects.toThrow(
          /bank_login_listing_login_id_position_pk/,
        );
        await expect(sql`update accounts set kind = 'loan'`).rejects.toThrow(/accounts_kind_check/);
        await expect(sql`update bank_logins set last_run_kind = 'recover'`).rejects.toThrow(/bank_logins_last_run_kind_check/);
        await sql`update accounts set kind = 'creditCard'`;
        await sql`update bank_logins set last_run_kind = 'listing'`;
        await sql`delete from depot_access`;
        await sql`delete from account_access`;
        await sql`delete from depots`;
        await sql`delete from balance_snapshots`;
        await sql`delete from bookings`;
        await sql`delete from sync_state`;
        await sql`delete from sync_runs`;
        await sql`delete from accounts`;
        expect(await sql`select count(*)::int as n from bank_login_listing`).toEqual([{ n: 2 }]);
        await sql`delete from bank_logins`;
        expect(await sql`select count(*)::int as n from bank_login_listing`).toEqual([{ n: 0 }]);
      });
    });
  });
});
